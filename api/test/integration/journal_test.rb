require "test_helper"

class JournalTest < ActionDispatch::IntegrationTest
  setup { sign_in_as(create_owner) }

  test "a typed entry is saved first, then processed in the background" do
    assert_enqueued_with(job: ProcessEntryJob) do
      post "/api/entries", params: { occurred_on: "2026-11-24", client_uid: "abc-1",
                                     inputs: [ { text: "Tuesday was a long day. I want to sleep earlier." } ] }, as: :json
    end
    assert_response :created
    entry = json["entry"]
    assert_equal [ "text", "live", "saved", "2026-11-24" ], entry.values_at("kind", "origin", "status", "occurred_on")
    assert_equal "Tuesday was a long day. I want to sleep earlier.", entry["preview"], "readable before processing"
    assert_nil entry["inputs"].first["transcript"]

    perform_enqueued_jobs
    get "/api/entries/#{entry["id"]}"
    entry = json["entry"]
    assert_equal "ready", entry["status"]
    assert_equal "Tuesday was a long day. I want to sleep earlier.", entry["inputs"].first["transcript"]["text"]
    assert_equal 1, entry["inputs"].first["moments"].size
  end

  test "the outbox can retry a save without creating a duplicate" do
    2.times do
      post "/api/entries", params: { client_uid: "same-uid", inputs: [ { text: "Only once." } ] }, as: :json
      assert_response :success
    end
    assert_equal 1, Entry.count
  end

  test "an entry with no input is refused" do
    post "/api/entries", params: { inputs: [] }, as: :json
    assert_response :bad_request
    post "/api/entries", params: { inputs: [ { text: "  " } ] }, as: :json
    assert_response :unprocessable_entity
    assert_equal 0, Entry.count
  end

  test "a recording is uploaded straight to storage and attached to a new entry" do
    signed_id = direct_upload(MediaFiles.tone, "audio/mp4;codecs=mp4a")
    post "/api/entries", params: { origin: "imported", occurred_on: "2026-11-20",
                                   inputs: [ { kind: "audio", signed_id: signed_id, duration_ms: 2000 } ] }, as: :json
    assert_response :created
    input = json["entry"]["inputs"].first
    assert_equal [ "voice", "imported" ], json["entry"].values_at("kind", "origin")
    assert_equal [ "audio", "audio/mp4", 2000 ], input.values_at("kind", "content_type", "duration_ms")

    get input["media_url"]
    assert_response :redirect
    assert_match %r{/rails/active_storage/disk/}, response.location
    get URI(response.location).request_uri
    assert_response :success
    assert_equal File.binread(MediaFiles.tone), response.body, "the original comes back byte for byte"
  end

  test "only audio, video and images can be uploaded" do
    post "/api/uploads", params: { blob: { filename: "x.exe", byte_size: 10, checksum: "abc", content_type: "application/octet-stream" } }, as: :json
    assert_response :unprocessable_entity
    post "/api/entries", params: { inputs: [ { kind: "audio", signed_id: "forged" } ] }, as: :json
    assert_response :unprocessable_entity
  end

  test "the entry date can be put right without touching the upload date" do
    entry = text_entry("A page from last Tuesday.", occurred_on: Date.new(2026, 11, 28))
    patch "/api/entries/#{entry.id}", params: { occurred_on: "2026-11-24" }, as: :json
    assert_response :success
    assert_equal "2026-11-24", json["entry"]["occurred_on"]
    assert_equal entry.created_at.to_date, Time.iso8601(json["entry"]["uploaded_at"]).to_date

    patch "/api/entries/#{entry.id}", params: { occurred_on: "not a date" }, as: :json
    assert_response :unprocessable_entity
  end

  test "the timeline is ordered by entry date and pages with a cursor" do
    [ "2026-11-01", "2026-11-03", "2026-11-02" ].each { |date| process(text_entry("Entry for #{date}.", occurred_on: Date.iso8601(date))) }

    get "/api/entries", params: { limit: 2 }
    assert_equal %w[2026-11-03 2026-11-02], json["entries"].map { |e| e["occurred_on"] }
    assert_equal 1, json["entries"].first["moment_count"]
    get "/api/entries", params: { limit: 2, cursor: json["next_cursor"] }
    assert_equal %w[2026-11-01], json["entries"].map { |e| e["occurred_on"] }
    assert_nil json["next_cursor"]
  end

  test "a session takes extra notes afterwards" do
    entry = process(text_entry("What I said on the walk."))
    post "/api/entries/#{entry.id}/inputs", params: { text: "Later: I was talking about the move.", client_uid: "note-1" }, as: :json
    assert_response :created
    assert_equal %w[original addition], json["entry"]["inputs"].map { |i| i["role"] }
    assert_equal "processing", json["entry"]["status"]

    post "/api/entries/#{entry.id}/inputs", params: { text: "Later: I was talking about the move.", client_uid: "note-1" }, as: :json
    assert_equal 2, entry.assets.count, "a retried note is not added twice"

    perform_enqueued_jobs
    get "/api/entries/#{entry.id}"
    assert_equal [ "What I said on the walk.", "Later: I was talking about the move." ],
                 json["entry"]["inputs"].flat_map { |i| i["moments"].map { |m| m["text"] } }
  end

  test "correcting a transcript keeps the original, flags nothing, and re-reads the entry" do
    vision = FakeAi::Vision.new(text: "Met Aviv at the peer.", uncertain: [ { "text" => "peer", "reason" => "smudged" } ])
    entry = media_entry("image", MediaFiles.page, "image/png", entry_kind: "photo")
    Ai.with(vision: vision) { process(entry) }
    input = entry.assets.first

    get "/api/entries/#{entry.id}"
    assert_equal 1, json["entry"]["uncertain_count"]
    assert_equal "peer", json["entry"]["inputs"].first["transcript"]["uncertain"].first["text"]

    patch "/api/inputs/#{input.id}/transcript", params: { text: "Met Aviv at the pier." }, as: :json
    assert_response :success
    assert_equal 0, json["entry"]["uncertain_count"]
    perform_enqueued_jobs

    get "/api/inputs/#{input.id}/transcripts"
    assert_equal [ [ 1, "machine", "Met Aviv at the peer." ], [ 2, "user", "Met Aviv at the pier." ] ],
                 json["transcripts"].map { |t| t.values_at("version", "source", "text") }
    get "/api/entries/#{entry.id}"
    assert_equal [ "Met Aviv at the pier." ], json["entry"]["inputs"].first["moments"].map { |m| m["text"] }
    assert_equal "correction", entry.pipeline_runs.order(:id).last.trigger
  end

  test "flagged words can be confirmed without editing" do
    vision = FakeAi::Vision.new(text: "Met Aviv.", uncertain: [ { "text" => "Aviv", "reason" => "smudged" } ])
    entry = media_entry("image", MediaFiles.page, "image/png", entry_kind: "photo")
    Ai.with(vision: vision) { process(entry) }

    post "/api/inputs/#{entry.assets.first.id}/transcript/confirm"
    assert_response :success
    assert_equal 0, json["entry"]["uncertain_count"]
    assert_equal 1, entry.transcripts.count
  end

  test "archiving hides an entry from the timeline and search, and it can come back" do
    entry = process(text_entry("Something about lighthouses."))
    post "/api/entries/#{entry.id}/archive"
    assert_response :success

    get "/api/entries"
    assert_empty json["entries"]
    get "/api/search", params: { q: "lighthouses" }
    assert_empty json["results"]
    get "/api/entries", params: { archived: 1 }
    assert_equal [ entry.id ], json["entries"].map { |e| e["id"] }
    assert Entry.exists?(entry.id), "nothing is deleted"

    post "/api/entries/#{entry.id}/unarchive"
    get "/api/search", params: { q: "lighthouses" }
    assert_equal 1, json["results"].size
  end

  test "search finds moments by word, with stemming, a date range and highlights" do
    process(text_entry("I went sailing with Dana. The harbour was calm.", occurred_on: Date.new(2026, 11, 10)))
    process(text_entry("Dana wants to sail to Greece next year.", occurred_on: Date.new(2026, 11, 20)))
    process(text_entry("Spent the day on the tax return.", occurred_on: Date.new(2026, 11, 21)))

    get "/api/search", params: { q: "sailing" }
    assert_equal 2, json["results"].size
    assert json["results"].all? { |r| r["highlight"].any? { |piece| piece["hit"] } }
    assert_equal %w[sailing], json["results"].find { |r| r["entry"]["occurred_on"] == "2026-11-10" }["highlight"].select { |p| p["hit"] }.map { |p| p["text"] }

    get "/api/search", params: { q: "sailing", from: "2026-11-15" }
    assert_equal [ "2026-11-20" ], json["results"].map { |r| r["entry"]["occurred_on"] }
    get "/api/search", params: { q: "\"tax return\" -sailing" }
    assert_equal 1, json["results"].size
    get "/api/search", params: { q: "  " }
    assert_empty json["results"]
    get "/api/search", params: { q: "'); DROP TABLE moments; --" }
    assert_response :success
  end

  test "search also finds moments by meaning when an embedding model is configured" do
    Ai.with(embedding: FakeAi::Embedding.new) do
      process(text_entry("zzzz zzzz zzzz buzzing"))
      process(text_entry("quiet evening with a book"))
      get "/api/search", params: { q: "zzz" }
    end
    assert_equal [ "meaning" ], json["results"].map { |r| r["matched"] }.uniq
    assert_match "buzzing", json["results"].first["text"]
  end

  test "every pass on an entry can be opened with its input and output" do
    entry = process(text_entry("One thing. Another thing."))
    get "/api/entries/#{entry.id}/runs"
    runs = json["runs"]
    assert_equal %w[connect segment normalize], runs.map { |r| r["pass"] }
    segment = runs.second
    assert_equal "One thing. Another thing.", segment["input"]["text"]
    assert_equal "segment@1", segment["rule_version"]
    assert segment["output"]["moments"].present?
  end

  test "a failed entry can be retried, and passes can be forced to run again" do
    entry = process(text_entry("Run me again please."))
    post "/api/entries/#{entry.id}/reprocess", params: { passes: %w[segment bogus] }, as: :json
    assert_response :accepted
    assert_equal "processing", json["entry"]["status"]
    perform_enqueued_jobs

    assert_equal 2, entry.pipeline_runs.where(pass: "segment").count
    assert_equal "rerun", entry.pipeline_runs.where(pass: "segment").order(:id).last.trigger
    assert_equal "ready", entry.reload.status

    post "/api/entries/#{entry.id}/reprocess", params: { versions: { segment: 99 } }, as: :json
    assert_response :not_found
  end

  test "the export holds every original file, every transcript version and the records" do
    signed_id = direct_upload(MediaFiles.tone, "audio/mp4")
    speech = FakeAi::Speech.new(segments: [ { "text" => "Spoken words.", "start_ms" => 0, "end_ms" => 900, "confidence" => 0.9 } ])
    post "/api/entries", params: { occurred_on: "2026-11-20", inputs: [ { kind: "audio", signed_id: signed_id } ] }, as: :json
    Ai.with(speech_to_text: speech) { perform_enqueued_jobs }
    voice = Entry.last
    voice.assets.first.current_transcript.correct!("Spoken words, corrected.")
    text = process(text_entry("Typed words.", occurred_on: Date.new(2026, 11, 21)))

    get "/api/export"
    assert_response :success
    assert_match(/second-self-export-.*\.zip/, response.headers["Content-Disposition"])

    files = unzip(response.body)
    assert_equal File.binread(MediaFiles.tone), files["entries/2026-11-20-entry-#{voice.id}/01-audio.m4a"]
    assert_equal "Spoken words, corrected.", files["entries/2026-11-20-entry-#{voice.id}/transcript.txt"]
    assert_equal "Typed words.", files["entries/2026-11-21-entry-#{text.id}/01-text.txt"]

    journal = JSON.parse(files["journal.json"])
    exported = journal["entries"].find { |e| e["id"] == voice.id }
    assert_equal [ "Spoken words.", "Spoken words, corrected." ], exported["inputs"].first["transcripts"].map { |t| t["text"] }
    assert exported["pipeline_runs"].any? { |run| run["pass"] == "normalize" }
    assert_equal 3, journal["rulebooks"].size
  end

  test "status reports the models in use and what is in the journal" do
    process(text_entry("One."))
    Ai.with(speech_to_text: FakeAi::Speech.new(segments: [])) { get "/api/status" }
    assert_equal({ "provider" => "fake", "model" => "fake-speech" }, json["models"]["speech_to_text"])
    assert_nil json["models"]["vision"]
    assert_equal [ 1, 1, 0 ], json["counts"].values_at("entries", "moments", "failed")
    assert_equal %w[connect normalize segment], json["rulebooks"].map { |r| r["pass"] }
  end

  private

  def unzip(data)
    Dir.mktmpdir do |dir|
      archive = File.join(dir, "export.zip")
      File.binwrite(archive, data)
      system("unzip", "-q", archive, "-d", File.join(dir, "out"), exception: true)
      Dir.glob(File.join(dir, "out", "**", "*")).select { |f| File.file?(f) }
         .to_h { |f| [ f.delete_prefix(File.join(dir, "out") + "/"), File.binread(f) ] }
    end
  end
end
