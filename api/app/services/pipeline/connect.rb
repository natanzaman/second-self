module Pipeline
  # Pass 5, phase 1 scope: store an embedding for each moment so similar moments
  # can be found. With no embedding model configured the pass is skipped and
  # search falls back to matching words.
  class Connect < Pass
    def call(entry)
      pending = entry.moments.active.order(:id)
      model = Ai.configuration[:embedding]&.fetch(:model)
      pending = pending.where("embedding IS NULL OR embedding_model IS DISTINCT FROM ?", model) if model
      return nil if pending.none? && model
      # With no embedding model, say so once per entry rather than on every run.
      return nil if model.nil? && !Ai.available?(:embedding) && entry.pipeline_runs.exists?(pass: "connect", status: "skipped")

      record(pass: "connect", entry: entry, input: { "moment_ids" => pending.pluck(:id) }) do |_run, rulebook|
        next Pass::Outcome.new(output: { "reason" => "No embedding model is configured" }, status: "skipped") unless Ai.available?(:embedding)

        embed(pending.to_a, rulebook)
      end
    end

    private

    def embed(moments, rulebook)
      embedder = Ai.for(:embedding)
      usage = Hash.new(0)
      costs = []
      dimensions = nil
      model = nil

      moments.each_slice(rulebook.param("batch_size", 96)) do |batch|
        result = embedder.embed(batch.map(&:text))
        model = result.model
        batch.zip(result.vectors) do |moment, vector|
          dimensions = vector.size
          moment.update_columns(embedding: vector, embedding_model: result.model, updated_at: Time.current)
        end
        result.usage.each { |key, value| usage[key] += value.to_i }
        costs << result.cost_usd
      end

      Pass::Outcome.new(
        output: { "embedded" => moments.size, "dimensions" => dimensions },
        provider: embedder.provider, model: model, usage: usage, cost_usd: (costs.sum if costs.all?)
      )
    end
  end
end
