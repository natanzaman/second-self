module Pipeline
  # Pass 1. Turns one raw input into a transcript version. The raw input is only
  # ever read; the result is appended as a new machine transcript.
  class Normalize < Pass
    def call(asset)
      asset.update!(status: "processing", status_detail: nil)
      run = record(pass: "normalize", entry: asset.entry, asset: asset, input: describe(asset)) do |run, rulebook|
        send(:"normalize_#{asset.kind}", asset, run, rulebook)
      end
      asset.update!(status: "transcribed", status_detail: nil)
      run
    rescue Ai::TransientError
      asset.update!(status: "stored")
      raise
    rescue Ai::Error, Media::Error, ActiveStorage::FileNotFoundError => e
      asset.update!(status: "failed", status_detail: e.message)
      raise
    end

    private

    def describe(asset)
      input = { "asset_id" => asset.id, "kind" => asset.kind }
      if asset.file.attached?
        blob = asset.file.blob
        input.merge!("filename" => blob.filename.to_s, "content_type" => blob.content_type,
                     "byte_size" => blob.byte_size, "checksum" => blob.checksum)
      else
        input["characters"] = asset.body.to_s.length
      end
      input
    end

    def normalize_text(asset, run, _rulebook)
      text = clean(asset.body)
      Transcript.append!(asset: asset, source: "typed", text: text, pipeline_run: run, reviewed: true)
      Pass::Outcome.new(output: { "text" => text })
    end

    # A browser recording is often a stream with no duration or seek index.
    # A small, seekable copy is kept beside the original for playback on any
    # device, and the transcription is made from it.
    def normalize_audio(asset, run, rulebook)
      ensure_audio_track(asset)
      asset.audio_track.open { |file| transcribe(asset, file.path, run, rulebook) }
    end

    # Video in the first version is audio with a picture attached: the audio
    # track is extracted once, kept beside the video, and transcribed.
    def normalize_video(asset, run, rulebook)
      ensure_audio_track(asset)
      asset.audio_track.open { |file| transcribe(asset, file.path, run, rulebook) }
    end

    def ensure_audio_track(asset)
      return if asset.audio_track.attached?

      asset.file.open do |original|
        Media.with_audio_track(original.path) do |audio_path|
          asset.audio_track.attach(io: File.open(audio_path), filename: "audio-#{asset.id}.m4a", content_type: "audio/mp4")
        end
      end
    end

    def normalize_image(asset, run, rulebook)
      vision = Ai.for(:vision)
      reading = asset.file.open do |file|
        Media.with_model_image(file.path) do |jpeg|
          vision.read_handwriting(jpeg, instructions: rulebook.instructions, content_type: "image/jpeg")
        end
      end
      text = clean(reading.text)
      raise Ai::Error, "No handwriting or text was found on this page" if text.blank?

      uncertain = locate_uncertain(text, reading.uncertain)
      Transcript.append!(asset: asset, source: "machine", text: text, uncertain: uncertain, pipeline_run: run)
      Pass::Outcome.new(
        output: { "text" => text, "uncertain" => uncertain, "reported_uncertain" => reading.uncertain },
        provider: reading.provider, model: reading.model, usage: reading.usage, cost_usd: reading.cost_usd
      )
    end

    def transcribe(asset, path, run, rulebook)
      speech = Ai.for(:speech_to_text)
      measured = Media.duration_ms(path)
      asset.update_column(:duration_ms, measured) if measured

      pieces = []
      Media.with_speech_chunks(path, chunk_seconds: rulebook.param("speech_chunk_seconds", Media::CHUNK_SECONDS)) do |chunks|
        chunks.each do |chunk|
          pieces << [ chunk[:offset_ms], speech.transcribe(chunk[:path], content_type: "audio/mpeg") ]
        end
      end

      text, segments, uncertain = assemble(pieces, rulebook)
      raise Ai::Error, "No speech was found in this recording" if text.blank?

      Transcript.append!(asset: asset, source: "machine", text: text, segments: segments, uncertain: uncertain,
                         language: pieces.first&.last&.language, pipeline_run: run)
      results = pieces.map(&:last)
      costs = results.map(&:cost_usd)
      Pass::Outcome.new(
        output: { "text" => text, "segments" => segments, "uncertain" => uncertain,
                  "chunks" => pieces.map { |offset, result| { "offset_ms" => offset, "response" => result.raw } } },
        provider: results.first.provider, model: results.first.model,
        usage: { "audio_seconds" => results.sum { |r| r.usage["audio_seconds"].to_f }.round(2) },
        cost_usd: costs.all? ? costs.sum : nil
      )
    end

    # Joins the chunk transcripts into one text. Timing is kept every few words
    # (from the model's word times), so a moment that starts mid-sentence still
    # knows where it starts in the recording. Segments the model was unsure
    # about are flagged whole.
    def assemble(pieces, rulebook)
      min_confidence = rulebook.param("speech_min_confidence", 0.5)
      max_no_speech = rulebook.param("speech_max_no_speech", 0.6)
      timing_words = rulebook.param("timing_words", 8)
      text = +""
      spans = []
      uncertain = []

      pieces.each do |offset_ms, result|
        result.segments.each do |segment|
          words = clean(segment["text"])
          next if words.blank?

          text << " " unless text.empty?
          start_char = text.length
          text << words
          timed_spans(words, segment, timing_words).each do |span|
            span["start_char"] += start_char
            span["end_char"] += start_char
            if span["start_ms"]
              span["start_ms"] += offset_ms
              span["end_ms"] += offset_ms
            end
            span["confidence"] = segment["confidence"] if segment["confidence"]
            spans << span
          end

          low = segment["confidence"] && segment["confidence"] < min_confidence
          silent = segment["no_speech_prob"] && segment["no_speech_prob"] > max_no_speech
          next unless low || silent

          uncertain << { "start_char" => start_char, "end_char" => text.length, "text" => words,
                         "confidence" => segment["confidence"], "reason" => silent ? "may not be speech" : "hard to hear" }.compact
        end
      end
      [ text, spans, uncertain ]
    end

    # One span per few words when word times are known, otherwise one span for
    # the whole segment. The model's word list has no punctuation and can differ
    # slightly from the text, so words are matched by position.
    def timed_spans(text, segment, timing_words)
      whole = { "start_char" => 0, "end_char" => text.length }
      whole.merge!("start_ms" => segment["start_ms"], "end_ms" => segment["end_ms"]) if segment["start_ms"]
      tokens = TextAlignment.tokens(text)
      times = Array(segment["words"])
      return [ whole ] if times.empty? || tokens.size <= timing_words

      time_for = ->(index) { times[tokens.size == times.size ? index : (index * times.size / tokens.size)] }
      tokens.each_slice(timing_words).with_index.map do |group, slice|
        first = slice * timing_words
        { "start_char" => group.first.start, "end_char" => group.last.stop,
          "start_ms" => time_for.(first)["start_ms"], "end_ms" => time_for.(first + group.size - 1)["end_ms"] }
      end
    end

    # Finds each flagged reading in the page text, in order, so the same word
    # flagged twice marks two different places.
    def locate_uncertain(text, reported)
      cursors = Hash.new(0)
      Array(reported).filter_map do |item|
        reading = item["text"].to_s.strip
        next if reading.blank?

        index = text.index(reading, cursors[reading]) || text.downcase.index(reading.downcase, cursors[reading])
        next unless index

        cursors[reading] = index + reading.length
        { "start_char" => index, "end_char" => index + reading.length, "text" => text[index, reading.length],
          "reason" => item["reason"].to_s.presence || "hard to read" }
      end.sort_by { |span| span["start_char"] }
    end

    def clean(text)
      text.to_s.unicode_normalize(:nfc).gsub("\r\n", "\n").gsub(/[ \t]+\n/, "\n").gsub(/\n{3,}/, "\n\n").strip
    end
  end
end
