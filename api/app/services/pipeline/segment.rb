module Pipeline
  # Pass 2. Splits one transcript into moments. A language model decides where
  # the subject changes; a rule-based splitter is the fallback, so an entry is
  # always segmented even with no model configured.
  class Segment < Pass
    Span = Struct.new(:first, :last, :label)

    def call(transcript)
      entry = transcript.entry
      sentences = Sentences.split(transcript.text)
      input = { "transcript_id" => transcript.id, "transcript_version" => transcript.version,
                "source" => transcript.source, "text" => transcript.text, "sentences" => sentences.size }

      record(pass: "segment", entry: entry, asset: transcript.asset, input: input) do |run, rulebook|
        spans, details = plan(sentences, transcript, rulebook)
        moments = build(spans, sentences, transcript)

        Moment.transaction do
          Moment.supersede!(Moment.where(asset_id: transcript.asset_id))
          moments.each_with_index do |attributes, position|
            Moment.create!(attributes.merge(entry: entry, asset: transcript.asset, transcript: transcript,
                                            pipeline_run: run, position: position))
          end
        end

        Pass::Outcome.new(
          output: { "method" => details[:method], "fallback_reason" => details[:fallback_reason],
                    "moments" => moments.map { |m| m.slice(:start_char, :end_char, :start_ms, :end_ms, :label) } }.compact,
          provider: details[:provider], model: details[:model], usage: details[:usage] || {},
          cost_usd: details[:cost_usd]
        )
      end
    end

    private

    def plan(sentences, transcript, rulebook)
      return [ [], { method: "empty" } ] if sentences.empty?

      if transcript.text.length < rulebook.param("min_chars_to_split", 240) || sentences.size == 1
        return [ [ Span.new(0, sentences.size - 1, nil) ], { method: "single" } ]
      end
      return [ by_rules(sentences, transcript, rulebook), { method: "rules" } ] unless Ai.available?(:llm)

      by_model(sentences, rulebook)
    rescue Ai::TransientError
      raise
    rescue Ai::Error => e
      # A model failure never blocks an entry: fall back to the rules and say so.
      [ by_rules(sentences, transcript, rulebook), { method: "rules", fallback_reason: e.message } ]
    end

    def by_model(sentences, rulebook)
      llm = Ai.for(:llm)
      window = rulebook.param("window_sentences", 160)
      spans = []
      usage = Hash.new(0)
      costs = []
      result = nil

      sentences.each_slice(window).with_index do |slice, slice_index|
        base = slice_index * window
        numbered = slice.each_with_index.map { |sentence, i| "#{i + 1}. #{sentence.text}" }.join("\n")
        result = llm.json(instructions: rulebook.instructions, input: numbered, schema: Ai::Schemas::MOMENTS)
        spans.concat(validate(result.data["moments"], slice.size).map { |s| Span.new(s.first + base, s.last + base, s.label) })
        result.usage.each { |key, value| usage[key] += value.to_i }
        costs << result.cost_usd
      end

      [ spans, { method: "model", provider: result.provider, model: result.model, usage: usage,
                 cost_usd: (costs.sum if costs.all?) } ]
    end

    # The model's grouping must cover every sentence exactly once, in order.
    def validate(moments, count)
      expected = 1
      spans = Array(moments).map do |moment|
        first, last = moment["first_sentence"].to_i, moment["last_sentence"].to_i
        raise Ai::Error, "The model's moments skipped or repeated sentences" unless first == expected && last >= first

        expected = last + 1
        Span.new(first - 1, last - 1, moment["label"].to_s.squish.truncate(120).presence)
      end
      raise Ai::Error, "The model's moments did not cover the whole entry" unless expected == count + 1

      spans
    end

    def by_rules(sentences, transcript, rulebook)
      pause_ms = rulebook.param("pause_ms", 2500)
      max_sentences = rulebook.param("max_sentences", 6)
      max_chars = rulebook.param("max_chars", 700)
      spans = []
      first = 0

      sentences.each_with_index do |sentence, index|
        next if index.zero?

        previous = sentences[index - 1]
        size = index - first
        chars = previous.end_char - sentences[first].start_char
        if sentence.paragraph_start || size >= max_sentences || chars >= max_chars || pause?(transcript, previous, sentence, pause_ms)
          spans << Span.new(first, index - 1, nil)
          first = index
        end
      end
      spans << Span.new(first, sentences.size - 1, nil)
    end

    def pause?(transcript, previous, sentence, pause_ms)
      _, ended = transcript.time_range_for(previous.start_char, previous.end_char)
      started, = transcript.time_range_for(sentence.start_char, sentence.end_char)
      ended && started && (started - ended) >= pause_ms
    end

    def build(spans, sentences, transcript)
      spans.map do |span|
        start_char = sentences[span.first].start_char
        end_char = sentences[span.last].end_char
        start_ms, end_ms = transcript.time_range_for(start_char, end_char)
        { start_char: start_char, end_char: end_char, start_ms: start_ms, end_ms: end_ms,
          text: transcript.text[start_char...end_char], label: span.label }
      end
    end
  end
end
