# The one internal interface to hosted models. The pipeline asks for a
# capability; which provider and model answers is configuration, so a model can
# be swapped per pass without touching the pipeline.
#
#   Ai.for(:speech_to_text).transcribe(path)
#   Ai.for(:vision).read_handwriting(path, instructions: ...)
#   Ai.for(:llm).json(instructions: ..., input: ..., schema: ...)
#   Ai.for(:embedding).embed(texts)
#
# Configure with AI_SPEECH_TO_TEXT, AI_VISION, AI_LLM and AI_EMBEDDING, each as
# "provider:model" (for example "claude:claude-opus-5-5" or "openai:whisper-1").
# With none set, sensible defaults follow from whichever API keys are present.
module Ai
  class Error < StandardError; end
  class NotConfigured < Error; end      # no provider for this capability
  class TransientError < Error; end     # rate limit, timeout, 5xx: worth retrying
  class Refused < Error; end            # the model declined the request

  CAPABILITIES = %i[speech_to_text vision llm embedding].freeze

  Transcription = Data.define(:text, :segments, :language, :duration_ms, :provider, :model, :usage, :cost_usd, :raw)
  Reading = Data.define(:text, :uncertain, :provider, :model, :usage, :cost_usd)
  Completion = Data.define(:data, :provider, :model, :usage, :cost_usd)
  Embeddings = Data.define(:vectors, :provider, :model, :usage, :cost_usd)

  ENV_KEYS = {
    speech_to_text: "AI_SPEECH_TO_TEXT", vision: "AI_VISION", llm: "AI_LLM", embedding: "AI_EMBEDDING"
  }.freeze

  PROVIDERS = { "claude" => "Ai::Providers::Claude", "openai" => "Ai::Providers::Openai" }.freeze

  class << self
    # Tests (and benchmarks) can swap in their own adapters.
    def overrides
      @overrides ||= {}
    end

    def with(adapters)
      previous = overrides.dup
      overrides.merge!(adapters)
      yield
    ensure
      @overrides = previous
    end

    def for(capability)
      return overrides[capability] if overrides.key?(capability)

      provider, model = setting(capability)
      raise NotConfigured, not_configured_message(capability) unless provider

      PROVIDERS.fetch(provider) { raise NotConfigured, "Unknown AI provider #{provider.inspect}" }
               .constantize.new(model: model)
    end

    def available?(capability)
      overrides.key?(capability) ? !overrides[capability].nil? : setting(capability).first.present?
    end

    # What the settings screen shows: which model answers for each capability.
    def configuration
      CAPABILITIES.to_h do |capability|
        if overrides.key?(capability)
          adapter = overrides[capability]
          [ capability, adapter && { provider: adapter.provider, model: adapter.model } ]
        else
          provider, model = setting(capability)
          [ capability, provider && { provider: provider, model: model } ]
        end
      end
    end

    def cost(model, **quantities)
      prices = price_table[model.to_s] or return nil

      quantities.sum do |unit, amount|
        rate = prices[unit.to_s] or return nil
        rate * amount.to_f
      end.round(6)
    end

    private

    def setting(capability)
      explicit = ENV[ENV_KEYS.fetch(capability)].presence
      return [ nil, nil ] if explicit == "none"
      return explicit.split(":", 2) if explicit

      default_for(capability) || [ nil, nil ]
    end

    def default_for(capability)
      return nil if Rails.env.test?

      claude = ENV["ANTHROPIC_API_KEY"].present?
      openai = ENV["OPENAI_API_KEY"].present?
      case capability
      when :speech_to_text then [ "openai", "whisper-1" ] if openai
      when :embedding then [ "openai", "text-embedding-3-small" ] if openai
      when :vision, :llm
        if claude then [ "claude", "claude-opus-5-5" ]
        elsif openai then [ "openai", "gpt-5.5" ]
        end
      end
    end

    def not_configured_message(capability)
      what = { speech_to_text: "speech-to-text", vision: "handwriting", llm: "language", embedding: "embedding" }
      "No #{what.fetch(capability)} model is configured. Set #{ENV_KEYS.fetch(capability)} or add an API key."
    end

    def price_table
      @price_table ||= YAML.safe_load_file(Rails.root.join("config/ai_prices.yml")) || {}
    end
  end
end
