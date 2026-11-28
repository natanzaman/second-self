module Ai
  module Providers
    # OpenAI over plain HTTP: speech-to-text and embeddings, and optionally
    # handwriting and structured JSON when no Claude key is present.
    class Openai
      BASE_URL = "https://api.openai.com/v1".freeze
      EMBEDDING_BATCH = 96

      attr_reader :model

      def initialize(model:)
        @model = model
        @api_key = ENV["OPENAI_API_KEY"].presence or raise NotConfigured, "OPENAI_API_KEY is not set"
      end

      def provider = "openai"

      # Returns text plus timed segments. whisper-1 reports a time for every
      # word and a confidence per segment; other transcription models return
      # text only.
      def transcribe(path, language: nil, content_type: "audio/mpeg")
        timed = model.start_with?("whisper")
        payload = {
          file: Faraday::Multipart::FilePart.new(path, content_type),
          model: model,
          response_format: timed ? "verbose_json" : "json"
        }
        payload[:timestamp_granularities] = %w[word segment] if timed
        payload[:language] = language if language.present?

        body = post("audio/transcriptions", payload, multipart: true)
        words = Array(body["words"]).map do |word|
          { "text" => word["word"].to_s.strip, "start_ms" => (word["start"].to_f * 1000).round,
            "end_ms" => (word["end"].to_f * 1000).round }
        end
        segments = Array(body["segments"]).map do |segment|
          from = (segment["start"].to_f * 1000).round
          to = (segment["end"].to_f * 1000).round
          {
            "words" => words.select { |word| word["start_ms"] >= from - 20 && word["start_ms"] < to },
            "text" => segment["text"].to_s.strip,
            "start_ms" => (segment["start"].to_f * 1000).round,
            "end_ms" => (segment["end"].to_f * 1000).round,
            "confidence" => segment["avg_logprob"] && Math.exp(segment["avg_logprob"]).round(3),
            "no_speech_prob" => segment["no_speech_prob"]&.round(3)
          }
        end
        segments = [ { "text" => body["text"].to_s.strip } ] if segments.empty? && body["text"].present?
        duration_ms = body["duration"] && (body["duration"].to_f * 1000).round

        Transcription.new(
          text: body["text"].to_s.strip, segments: segments, language: body["language"],
          duration_ms: duration_ms, provider: provider, model: model,
          usage: { "audio_seconds" => body["duration"].to_f.round(2) },
          cost_usd: Ai.cost(model, audio_seconds: body["duration"].to_f),
          raw: body.except("text", "words")
        )
      end

      def read_handwriting(path, instructions:, content_type: "image/jpeg")
        data_url = "data:#{content_type};base64,#{Base64.strict_encode64(File.binread(path))}"
        body = chat(instructions, [
          { type: "image_url", image_url: { url: data_url, detail: "high" } },
          { type: "text", text: "Transcribe this page." }
        ], schema: Schemas::READING, name: "page_reading")
        data = parse(body)
        Reading.new(text: data.fetch("text"), uncertain: data.fetch("uncertain", []), **accounting(body))
      end

      def json(instructions:, input:, schema:)
        body = chat(instructions, input, schema: schema, name: "result")
        Completion.new(data: parse(body), **accounting(body))
      end

      def embed(texts)
        vectors = []
        tokens = 0
        texts.each_slice(EMBEDDING_BATCH) do |batch|
          body = post("embeddings", { model: model, input: batch })
          vectors.concat(body.fetch("data").sort_by { |row| row["index"] }.map { |row| row["embedding"] })
          tokens += body.dig("usage", "total_tokens").to_i
        end
        Embeddings.new(vectors: vectors, provider: provider, model: model,
                       usage: { "input_tokens" => tokens }, cost_usd: Ai.cost(model, input_tokens: tokens))
      end

      private

      def chat(instructions, content, schema:, name:)
        post("chat/completions", {
          model: model,
          messages: [ { role: "system", content: instructions }, { role: "user", content: content } ],
          response_format: { type: "json_schema", json_schema: { name: name, strict: true, schema: schema } }
        })
      end

      def parse(body)
        choice = body.dig("choices", 0) || {}
        raise Refused, "The model declined to process this entry" if choice.dig("message", "refusal").present?
        raise Error, "The model ran out of room before finishing" if choice["finish_reason"] == "length"

        JSON.parse(choice.dig("message", "content").to_s)
      rescue JSON::ParserError
        raise Error, "The model returned something that is not valid JSON"
      end

      def accounting(body)
        usage = {
          "input_tokens" => body.dig("usage", "prompt_tokens").to_i,
          "output_tokens" => body.dig("usage", "completion_tokens").to_i
        }
        served = body["model"] || model
        { provider: provider, model: served, usage: usage, cost_usd: Ai.cost(model, **usage.symbolize_keys) }
      end

      def post(path, payload, multipart: false)
        response = connection(multipart).post(path, multipart ? payload : payload.to_json)
        return JSON.parse(response.body) if response.success?

        message = (JSON.parse(response.body).dig("error", "message") rescue nil) || response.body.to_s
        if response.status == 429 || response.status >= 500
          raise TransientError, "OpenAI is unavailable right now (#{response.status})"
        end
        raise Error, "OpenAI rejected the request (#{response.status}): #{message.truncate(300)}"
      rescue Faraday::TimeoutError, Faraday::ConnectionFailed, Faraday::SSLError => e
        raise TransientError, "Could not reach OpenAI (#{e.class.name.demodulize})"
      end

      def connection(multipart)
        Faraday.new(url: BASE_URL, request: { timeout: 600, open_timeout: 20 }) do |f|
          f.request :multipart if multipart
          f.headers["Authorization"] = "Bearer #{@api_key}"
          f.headers["Content-Type"] = "application/json" unless multipart
        end
      end
    end
  end
end
