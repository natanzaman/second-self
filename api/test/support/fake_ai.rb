# Deterministic stand-ins for hosted models.
module FakeAi
  class Speech
    attr_reader :calls

    def initialize(segments:)
      @segments = segments
      @calls = 0
    end

    def provider = "fake"
    def model = "fake-speech"

    def transcribe(_path, **)
      @calls += 1
      Ai::Transcription.new(
        text: @segments.map { |s| s["text"] }.join(" "), segments: @segments, language: "en", duration_ms: 4000,
        provider: provider, model: model, usage: { "audio_seconds" => 4.0 }, cost_usd: 0.0004, raw: { "ok" => true }
      )
    end
  end

  class Vision
    def initialize(text:, uncertain: [])
      @text = text
      @uncertain = uncertain
    end

    def provider = "fake"
    def model = "fake-vision"

    def read_handwriting(_path, **)
      Ai::Reading.new(text: @text, uncertain: @uncertain, provider: provider, model: model,
                      usage: { "input_tokens" => 10, "output_tokens" => 5 }, cost_usd: 0.001)
    end
  end

  class Llm
    attr_reader :inputs

    def initialize(&responder)
      @responder = responder
      @inputs = []
    end

    def provider = "fake"
    def model = "fake-llm"

    def json(instructions:, input:, schema:)
      @inputs << input
      Ai::Completion.new(data: @responder.call(input), provider: provider, model: model,
                         usage: { "input_tokens" => 20, "output_tokens" => 8 }, cost_usd: 0.002)
    end
  end

  # Embeds text as a tiny bag-of-letters vector: stable and good enough to rank.
  class Embedding
    def provider = "fake"
    def model = "fake-embedding"

    def embed(texts)
      vectors = texts.map do |text|
        counts = Array.new(26, 0.0)
        text.downcase.each_char { |c| counts[c.ord - 97] += 1 if c.between?("a", "z") }
        counts
      end
      Ai::Embeddings.new(vectors: vectors, provider: provider, model: model,
                         usage: { "input_tokens" => texts.size }, cost_usd: 0.0)
    end
  end

  class Unavailable
    def provider = "fake"
    def model = "fake-down"

    %i[transcribe read_handwriting json embed].each do |name|
      define_method(name) { |*, **| raise Ai::TransientError, "Model is unavailable right now" }
    end
  end
end
