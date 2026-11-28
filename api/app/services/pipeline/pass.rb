module Pipeline
  # Shared bookkeeping: every pass records a pipeline run with what it was given,
  # what it produced, which model answered, what it cost and which rules applied.
  class Pass
    Outcome = Data.define(:output, :provider, :model, :usage, :cost_usd, :status) do
      def initialize(output:, provider: nil, model: nil, usage: {}, cost_usd: nil, status: "succeeded")
        super
      end
    end

    attr_reader :trigger, :versions

    def initialize(trigger: "upload", versions: {})
      @trigger = trigger
      @versions = versions.to_h.stringify_keys
    end

    private

    def rulebook_for(pass)
      Rulebook.fetch(pass, versions[pass])
    end

    def record(pass:, entry:, input:, asset: nil)
      rulebook = rulebook_for(pass)
      run = PipelineRun.create!(
        entry: entry, asset: asset, rulebook: rulebook, pass: pass, rule_version: rulebook.label,
        trigger: trigger, status: "running", input: input, started_at: Time.current
      )
      outcome = yield(run, rulebook)
      finish(run, status: outcome.status, output: outcome.output, provider: outcome.provider,
                  model: outcome.model, usage: outcome.usage, cost_usd: outcome.cost_usd)
      run
    rescue StandardError => e
      finish(run, status: "failed", error: "#{e.class.name}: #{e.message}") if run&.persisted?
      raise
    end

    def finish(run, **attributes)
      finished = Time.current
      run.update!(finished_at: finished, duration_ms: ((finished - run.started_at) * 1000).round, **attributes)
    end
  end
end
