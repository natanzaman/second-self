require "test_helper"

class PipelineTest < ActiveSupport::TestCase
  LONG = "Went sailing with Dana this morning. The wind was strong and I loved it. I really want to learn to sail " \
         "properly.\n\nAfter lunch I worked on the journal app. I should email the landlord about the heating " \
         "tomorrow. It keeps cutting out at night and I am tired of it. Mornings are clearly my best working hours."

  test "a typed entry is normalised, segmented by rules and marked ready with no models configured" do
    entry = process(text_entry(LONG))

    assert_equal "ready", entry.status
    transcript = entry.assets.first.current_transcript
    assert_equal "typed", transcript.source
    moments = entry.active_moments.to_a
    assert_equal 2, moments.size, "one moment per paragraph"
    moments.each { |m| assert_equal m.text, transcript.text[m.start_char...m.end_char] }
    assert_equal moments.sum { |m| m.text.length } + 2, transcript.text.length, "moments cover the whole text"

    runs = entry.pipeline_runs.order(:id)
    assert_equal %w[normalize segment connect], runs.map(&:pass)
    assert_equal %w[succeeded succeeded skipped], runs.map(&:status)
    assert_equal "segment@1", runs.second.rule_version
    assert_equal LONG, runs.second.input["text"], "the full input is saved"
    assert_equal "rules", runs.second.output["method"]
    assert_equal entry.preview, LONG.squish.truncate(320, separator: " ")
  end

  test "a language model decides the moments and labels them" do
    llm = FakeAi::Llm.new do |_input|
      { "moments" => [
        { "first_sentence" => 1, "last_sentence" => 3, "label" => "sailing with Dana" },
        { "first_sentence" => 4, "last_sentence" => 4, "label" => "working on the app" },
        { "first_sentence" => 5, "last_sentence" => 7, "label" => "heating and the landlord" }
      ] }
    end

    entry = Ai.with(llm: llm, embedding: FakeAi::Embedding.new) { process(text_entry(LONG)) }

    assert_match(/\A1\. Went sailing with Dana this morning\.\n2\. /, llm.inputs.first)
    moments = entry.active_moments.to_a
    assert_equal [ "sailing with Dana", "working on the app", "heating and the landlord" ], moments.map(&:label)
    assert_equal "After lunch I worked on the journal app.", moments.second.text
    assert moments.all? { |m| m.embedding.size == 26 && m.embedding_model == "fake-embedding" }

    segment = entry.pipeline_runs.find_by(pass: "segment")
    assert_equal [ "model", "fake-llm", 0.002 ], [ segment.output["method"], segment.model, segment.cost_usd.to_f ]
    assert_equal "succeeded", entry.pipeline_runs.find_by(pass: "connect").status
  end

  test "a model that skips sentences is not trusted: the rules take over and the reason is recorded" do
    llm = FakeAi::Llm.new { { "moments" => [ { "first_sentence" => 1, "last_sentence" => 2, "label" => "partial" } ] } }
    entry = Ai.with(llm: llm) { process(text_entry(LONG)) }

    segment = entry.pipeline_runs.find_by(pass: "segment")
    assert_equal "rules", segment.output["method"]
    assert_match "did not cover the whole entry", segment.output["fallback_reason"]
    assert_equal 2, entry.active_moments.count
  end

  test "audio is transcribed with timestamps and unsure segments are flagged" do
    speech = FakeAi::Speech.new(segments: [
      { "text" => "I called my sister today.", "start_ms" => 0, "end_ms" => 1800, "confidence" => 0.92 },
      { "text" => "She is moving to Lisbin.", "start_ms" => 1900, "end_ms" => 3400, "confidence" => 0.31 },
      { "text" => "Different subject now, the garden needs work.", "start_ms" => 9000, "end_ms" => 12_000, "confidence" => 0.9,
        "no_speech_prob" => 0.1 }
    ])
    entry = media_entry("audio", MediaFiles.tone, "audio/mp4", entry_kind: "voice")
    Ai.with(speech_to_text: speech) { process(entry) }

    asset = entry.assets.first
    transcript = asset.current_transcript
    assert_equal "ready", entry.status
    assert_equal "transcribed", asset.status
    assert_in_delta 2000, asset.duration_ms, 200
    assert_equal "I called my sister today. She is moving to Lisbin. Different subject now, the garden needs work.", transcript.text
    assert_equal [ { "start_char" => 26, "end_char" => 50, "confidence" => 0.31, "text" => "She is moving to Lisbin.", "reason" => "hard to hear" } ],
                 transcript.uncertain
    assert_equal 1, entry.uncertain_count

    run = entry.pipeline_runs.find_by(pass: "normalize")
    assert_equal [ "fake-speech", "audio/mp4" ], [ run.model, run.input["content_type"] ]
    assert asset.audio_track.attached?, "a seekable copy is kept for playback"
    assert_equal File.binread(MediaFiles.tone), asset.file.download, "the original is untouched"
    assert_equal 1, run.output["chunks"].size
  end

  test "a pause in the recording starts a new moment, and moments carry recording times" do
    speech = FakeAi::Speech.new(segments: [
      { "text" => "I called my sister today and it went on for a long while because there was a lot to say.", "start_ms" => 0, "end_ms" => 4000, "confidence" => 0.9 },
      { "text" => "She is moving to Lisbon in the spring, which I did not expect at all, and I am happy for her.", "start_ms" => 4100, "end_ms" => 8000, "confidence" => 0.9 },
      { "text" => "Different subject now, the garden needs work before the frost and I keep putting it off.", "start_ms" => 12_000, "end_ms" => 16_000, "confidence" => 0.9 }
    ])
    entry = media_entry("audio", MediaFiles.tone, "audio/mp4", entry_kind: "voice")
    Ai.with(speech_to_text: speech) { process(entry) }

    moments = entry.active_moments.to_a
    assert_equal 2, moments.size
    assert_equal [ 0, 8000 ], [ moments.first.start_ms, moments.first.end_ms ]
    assert_equal [ 12_000, 16_000 ], [ moments.second.start_ms, moments.second.end_ms ]
  end

  test "word times let a moment that starts mid-segment know where it starts in the recording" do
    sentence_one = "I walked along the river this morning and thought for a long while about whether to take the job in Lisbon or stay where I am for another year"
    sentence_two = "On a completely different subject the garden needs work before the frost arrives and I really should stop putting it off every single weekend"
    text = "#{sentence_one}. #{sentence_two}."
    words = text.delete(".").split.each_with_index.map { |word, i| { "text" => word, "start_ms" => i * 400, "end_ms" => i * 400 + 350 } }
    speech = FakeAi::Speech.new(segments: [ { "text" => text, "start_ms" => 0, "end_ms" => words.last["end_ms"], "confidence" => 0.9, "words" => words } ])
    llm = FakeAi::Llm.new { { "moments" => [ { "first_sentence" => 1, "last_sentence" => 1, "label" => "the Lisbon job" }, { "first_sentence" => 2, "last_sentence" => 2, "label" => "the garden" } ] } }

    entry = media_entry("audio", MediaFiles.tone, "audio/mp4", entry_kind: "voice")
    Ai.with(speech_to_text: speech, llm: llm) { process(entry) }

    transcript = entry.assets.first.current_transcript
    assert_operator transcript.segments.size, :>, 5, "timing is kept every few words, not once per segment"
    transcript.segments.each { |span| assert_operator span["end_char"], :>, span["start_char"] }

    first, second = entry.active_moments.to_a
    assert_equal 0, first.start_ms
    # The second sentence starts at word 29; its span starts within eight words of that.
    assert_in_delta 29 * 400, second.start_ms, 8 * 400
    assert_operator second.start_ms, :>, 20 * 400
    assert_equal words.last["end_ms"], second.end_ms
  end

  test "a long recording is cut into chunks and their times are offset" do
    with_rule("normalize", "speech_chunk_seconds" => 1) do
      speech = FakeAi::Speech.new(segments: [ { "text" => "Chunk words.", "start_ms" => 100, "end_ms" => 900, "confidence" => 0.9 } ])
      entry = media_entry("audio", MediaFiles.tone(seconds: 3), "audio/mp4", entry_kind: "voice")
      Ai.with(speech_to_text: speech) { process(entry) }

      segments = entry.assets.first.current_transcript.segments
      assert_operator speech.calls, :>=, 3
      assert_equal 100, segments.first["start_ms"]
      assert_operator segments.second["start_ms"], :>, 1000
      assert_operator segments.third["start_ms"], :>, segments.second["start_ms"]
    end
  end

  test "video keeps its extracted audio beside the original and is transcribed from it" do
    speech = FakeAi::Speech.new(segments: [ { "text" => "Talking to the camera.", "start_ms" => 0, "end_ms" => 1500, "confidence" => 0.9 } ])
    entry = media_entry("video", MediaFiles.video, "video/mp4", entry_kind: "video")
    Ai.with(speech_to_text: speech) { process(entry) }

    asset = entry.assets.first
    assert asset.audio_track.attached?
    assert_equal "audio/mp4", asset.audio_track.content_type
    assert_equal "video/mp4", asset.file.content_type, "the original is untouched"
    assert_equal "Talking to the camera.", asset.current_transcript.text
  end

  test "a video with no audio fails clearly and is still safely stored" do
    entry = media_entry("video", MediaFiles.silent_video, "video/mp4", entry_kind: "video")
    Ai.with(speech_to_text: FakeAi::Speech.new(segments: [])) { process(entry) }

    assert_equal "failed", entry.status
    assert_match "no audio track", entry.status_detail
    assert entry.assets.first.file.attached?
    assert_equal "failed", entry.pipeline_runs.find_by(pass: "normalize").status
  end

  test "a photographed page is read and each unsure word is located in the text" do
    vision = FakeAi::Vision.new(
      text: "Tuesday. Met Aviv for coffee near the old port.\nAviv seemed tired.",
      uncertain: [ { "text" => "Aviv", "reason" => "smudged" }, { "text" => "Aviv", "reason" => "smudged" },
                   { "text" => "not on the page", "reason" => "x" } ]
    )
    entry = media_entry("image", MediaFiles.page, "image/png", entry_kind: "photo")
    Ai.with(vision: vision) { process(entry) }

    transcript = entry.assets.first.current_transcript
    assert_equal "machine", transcript.source
    assert_equal [ [ 13, 17 ], [ 48, 52 ] ], transcript.uncertain.map { |u| [ u["start_char"], u["end_char"] ] }
    assert transcript.uncertain.all? { |u| transcript.text[u["start_char"]...u["end_char"]] == "Aviv" }
    assert_equal 0.001, entry.pipeline_runs.find_by(pass: "normalize").cost_usd.to_f
  end

  test "with no speech model the entry is kept, marked failed, and succeeds on retry once one exists" do
    entry = media_entry("audio", MediaFiles.tone, "audio/mp4", entry_kind: "voice")
    process(entry)

    assert_equal "failed", entry.status
    assert_match "No speech-to-text model is configured", entry.status_detail
    assert_equal "failed", entry.assets.first.status

    speech = FakeAi::Speech.new(segments: [ { "text" => "Now it works.", "start_ms" => 0, "end_ms" => 900, "confidence" => 0.9 } ])
    Ai.with(speech_to_text: speech) { process(entry) }
    assert_equal "ready", entry.status
    assert_nil entry.status_detail
    assert_equal "Now it works.", entry.current_text
  end

  test "a provider outage is retried by the job and never loses the entry" do
    entry = media_entry("audio", MediaFiles.tone, "audio/mp4", entry_kind: "voice")

    Ai.with(speech_to_text: FakeAi::Unavailable.new) do
      assert_raises(Ai::TransientError) { Pipeline::Runner.new(entry).call }
      assert_equal "stored", entry.assets.first.reload.status

      assert_enqueued_with(job: ProcessEntryJob) { ProcessEntryJob.perform_now(entry.id) }
    end
    assert_equal "processing", entry.reload.status
    assert entry.assets.first.file.attached?
  end

  test "running again does no repeat work" do
    entry = process(text_entry(LONG))
    assert_no_difference -> { Moment.count } do
      assert_difference -> { entry.pipeline_runs.where(pass: %w[normalize segment]).count }, 0 do
        process(entry)
      end
    end
  end

  test "an added note is processed without redoing the original, and moments stay in input order" do
    entry = process(text_entry("The first thing I wrote."))
    first_run = entry.pipeline_runs.find_by(pass: "normalize")
    entry.assets.create!(kind: "text", role: "addition", position: 1, body: "Context I added the next day.")
    process(entry, trigger: "addition")

    assert_equal [ "The first thing I wrote.", "Context I added the next day." ], entry.active_moments.map(&:text)
    assert_equal "The first thing I wrote.\n\nContext I added the next day.", entry.current_text
    assert_equal 2, entry.pipeline_runs.where(pass: "normalize").count
    assert_equal first_run, entry.pipeline_runs.where(pass: "normalize").order(:id).first
    assert_equal "addition", entry.pipeline_runs.order(:id).last.trigger
  end

  test "a correction re-segments from the new text and keeps the old moments on record" do
    entry = process(text_entry(LONG))
    old_ids = entry.active_moments.pluck(:id)
    entry.assets.first.current_transcript.correct!(LONG.sub("Dana", "Dalia"))
    process(entry, trigger: "correction")

    assert_includes entry.active_moments.first.text, "Dalia"
    assert_equal old_ids.size, Moment.where(id: old_ids, active: false).where.not(superseded_at: nil).count
    assert_equal LONG, entry.assets.first.body, "the raw input never changes"
  end

  test "a forced re-run under a new rulebook version can be compared with the old run" do
    entry = process(text_entry(LONG))
    Rulebook.create!(pass: "segment", version: 2, instructions: "v2", params: { "max_sentences" => 1, "min_chars_to_split" => 10 },
                     checksum: "x", created_at: Time.current)
    process(entry, trigger: "rerun", force: %w[segment], versions: { "segment" => 2 })

    runs = entry.pipeline_runs.where(pass: "segment").order(:id)
    assert_equal %w[segment@1 segment@2], runs.map(&:rule_version)
    assert_equal 2, runs.first.output["moments"].size
    assert_equal 7, runs.last.output["moments"].size
    assert_equal 7, entry.active_moments.count
    assert_equal "rerun", runs.last.trigger
  end

  test "a forced normalise never buries your correction under a new machine reading" do
    vision = FakeAi::Vision.new(text: "Machine reading of the page.")
    entry = media_entry("image", MediaFiles.page, "image/png", entry_kind: "photo")
    Ai.with(vision: vision) do
      process(entry)
      entry.assets.first.current_transcript.correct!("My corrected reading of the page.")
      process(entry, trigger: "rerun", force: %w[normalize])
    end

    assert_equal "My corrected reading of the page.", entry.current_text
    assert_equal 2, entry.transcripts.count
  end

  private

  def with_rule(pass, params)
    rulebook = Rulebook.current(pass)
    original = rulebook.params
    rulebook.update!(params: original.merge(params))
    yield
  ensure
    rulebook.update!(params: original)
  end
end
