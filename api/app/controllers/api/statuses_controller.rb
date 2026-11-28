module Api
  # What the settings screen needs: which models answer for each capability,
  # where media is stored, and how much is in the journal.
  class StatusesController < BaseController
    def show
      render json: {
        models: Ai.configuration,
        storage: Rails.configuration.active_storage.service.to_s,
        rulebooks: Rulebook.where(active: true).order(:pass).map { |r| { pass: r.pass, version: r.version, notes: r.notes } },
        counts: {
          entries: Entry.visible.count, archived: Entry.archived.count, moments: Moment.active.count,
          waiting: Entry.where(status: %w[saved processing]).count, failed: Entry.visible.where(status: "failed").count
        },
        spend_usd: PipelineRun.sum(:cost_usd).to_f.round(4)
      }
    end
  end
end
