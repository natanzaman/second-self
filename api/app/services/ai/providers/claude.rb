module Ai
  module Providers
    # Claude through the official Anthropic SDK: reads handwriting and returns
    # structured JSON. Claude has no speech-to-text or embedding endpoint, so
    # those capabilities come from another provider.
    class Claude
      FALLBACK_BETA = "server-side-fallback-2026-07-01".freeze

      attr_reader :model

      def initialize(model:)
        @model = model
        @client = ::Anthropic::Client.new   # reads ANTHROPIC_API_KEY
      end

      def provider = "claude"

      def read_handwriting(path, instructions:, content_type: "image/jpeg")
        message = request(
          instructions: instructions,
          schema: Schemas::READING,
          content: [
            { type: "image", source: { type: "base64", media_type: content_type, data: Base64.strict_encode64(File.binread(path)) } },
            { type: "text", text: "Transcribe this page." }
          ]
        )
        data = parse(message)
        Reading.new(text: data.fetch("text"), uncertain: data.fetch("uncertain", []), **accounting(message))
      end

      def json(instructions:, input:, schema:)
        message = request(instructions: instructions, schema: schema, content: input)
        Completion.new(data: parse(message), **accounting(message))
      end

      private

      # A refused request retries on a substitute model server-side rather than
      # leaving a journal entry unprocessed.
      def request(instructions:, schema:, content:)
        @client.beta.messages.create(
          model: model,
          max_tokens: 16_000,
          system_: instructions,
          messages: [ { role: "user", content: content } ],
          output_config: { format: { type: "json_schema", schema: schema } },
          fallbacks: :default,
          betas: [ FALLBACK_BETA ]
        )
      rescue ::Anthropic::Errors::RateLimitError, ::Anthropic::Errors::InternalServerError,
             ::Anthropic::Errors::APIConnectionError => e
        raise TransientError, "Claude is unavailable right now (#{e.class.name.demodulize})"
      rescue ::Anthropic::Errors::APIStatusError => e
        raise Error, "Claude rejected the request (#{e.status}): #{e.message.to_s.truncate(300)}"
      end

      def parse(message)
        raise Refused, "Claude declined to process this entry" if message.stop_reason == :refusal
        raise Error, "Claude ran out of room before finishing" if message.stop_reason == :max_tokens

        text = message.content.select { |block| block.type == :text }.map(&:text).join
        JSON.parse(text)
      rescue JSON::ParserError
        raise Error, "Claude returned something that is not valid JSON"
      end

      def accounting(message)
        usage = { "input_tokens" => message.usage.input_tokens, "output_tokens" => message.usage.output_tokens }
        served = message.model.to_s
        { provider: provider, model: served, usage: usage, cost_usd: Ai.cost(served, **usage.symbolize_keys) }
      end
    end
  end
end
