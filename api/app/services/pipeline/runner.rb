module Pipeline
  # Runs the passes for one entry, in order. Safe to run again at any time: it
  # only does the work that is missing, unless a pass is forced for a re-run.
  #
  #   Pipeline::Runner.new(entry).call
  #   Pipeline::Runner.new(entry, trigger: "rerun", force: %w[segment], versions: { "segment" => 2 }).call
  class Runner
    def initialize(entry, trigger: "upload", force: [], versions: {})
      @entry = entry
      @trigger = trigger
      @force = Array(force).map(&:to_s)
      @options = { trigger: trigger, versions: versions }
    end

    def call
      @entry.update!(status: "processing", status_detail: nil)
      failures = []

      @entry.assets.each do |asset|
        next unless normalize?(asset)

        Normalize.new(**@options).call(asset)
      rescue Ai::TransientError
        raise
      rescue Ai::Error, Media::Error, ActiveStorage::FileNotFoundError => e
        failures << e.message
      end

      @entry.assets.reload.each do |asset|
        transcript = asset.current_transcript or next

        Segment.new(**@options).call(transcript) if segment?(transcript)
      end

      begin
        Connect.new(**@options).call(@entry)
      rescue Ai::TransientError
        raise
      rescue Ai::Error => e
        # Embeddings only sharpen search. Their failure does not fail the entry.
        Rails.logger.warn("connect pass failed for entry #{@entry.id}: #{e.message}")
      end

      @entry.refresh_preview!
      @entry.update!(status: failures.any? ? "failed" : "ready", status_detail: failures.first,
                     processed_at: Time.current)
      @entry
    end

    private

    # A forced re-run never buries your own correction under a new machine reading.
    def normalize?(asset)
      current = asset.current_transcript
      return true if current.nil?

      @force.include?("normalize") && current.source != "user"
    end

    def segment?(transcript)
      return true if @force.include?("segment") || @force.include?("normalize")

      label = Rulebook.fetch("segment", @options[:versions].to_h.stringify_keys["segment"]).label
      !transcript.moments.active.joins(:pipeline_run).exists?(pipeline_runs: { rule_version: label })
    end
  end
end
