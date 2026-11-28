module Api
  class EntriesController < BaseController
    PAGE = 30

    before_action :set_entry, only: %i[show update archive unarchive reprocess runs]

    # The timeline: every entry in order of the date it is about.
    def index
      scope = params[:archived].present? ? Entry.archived : Entry.visible
      scope = scope.where(occurred_on: Date.iso8601(params[:on])) if params[:on].present?
      if params[:cursor].present?
        date, id = params[:cursor].split("_")
        scope = scope.where("(occurred_on, id) < (?, ?)", Date.iso8601(date), id.to_i)
      end

      limit = params.fetch(:limit, PAGE).to_i.clamp(1, 100)
      entries = scope.timeline.includes(assets: { file_attachment: :blob, audio_track_attachment: :blob }).limit(limit + 1).to_a
      more = entries.size > limit
      entries = entries.first(limit)
      last = entries.last

      render json: {
        entries: Present.entry_summaries(entries),
        next_cursor: (more && last ? "#{last.occurred_on.iso8601}_#{last.id}" : nil)
      }
    end

    def show
      render json: { entry: Present.entry(@entry) }
    end

    # Saved before processed: the entry and its raw inputs are committed here,
    # and only then is the background work queued.
    def create
      existing = params[:client_uid].presence && Entry.find_by(client_uid: params[:client_uid])
      return render(json: { entry: Present.entry(existing) }) if existing

      inputs = input_params
      return render_error("missing", "An entry needs at least one input.", status: :bad_request) if inputs.empty?

      entry = Entry.transaction do
        builders = inputs.map { |input| EntryInput.new(input) }
        entry = Entry.create!(
          kind: Entry::KINDS.include?(params[:kind]) ? params[:kind] : builders.first.entry_kind,
          origin: Entry::ORIGINS.include?(params[:origin]) ? params[:origin] : "live",
          occurred_on: parse_date(params[:occurred_on]) || Date.current,
          occurred_at: parse_time(params[:occurred_at]),
          client_uid: params[:client_uid].presence
        )
        builders.each_with_index { |builder, index| builder.attach_to(entry, position: index, role: "original") }
        entry.refresh_preview_from_text!
        entry
      end

      entry.enqueue_processing(trigger: "upload")
      render json: { entry: Present.entry(entry) }, status: :created
    rescue ActiveRecord::RecordNotUnique
      render json: { entry: Present.entry(Entry.find_by!(client_uid: params[:client_uid])) }
    end

    # The entry date is separate from the upload date and can be put right.
    def update
      date = parse_date(params.require(:occurred_on))
      return render_error("invalid", "That is not a date.", status: :unprocessable_entity) unless date

      @entry.update!(occurred_on: date)
      render json: { entry: Present.entry(@entry) }
    end

    def archive
      @entry.archive!
      render json: { entry: Present.entry(@entry) }
    end

    def unarchive
      @entry.unarchive!
      render json: { entry: Present.entry(@entry) }
    end

    # Retry what failed, or force passes to run again (optionally with an older
    # or newer rulebook version) to compare results.
    def reprocess
      force = Array(params[:passes]).map(&:to_s) & Pipeline::PASSES
      versions = params[:versions].respond_to?(:to_unsafe_h) ? params[:versions].to_unsafe_h.slice(*Pipeline::PASSES).transform_values(&:to_i) : {}
      versions.each { |pass, version| Rulebook.fetch(pass, version) }

      @entry.update!(status: "processing", status_detail: nil)
      ProcessEntryJob.perform_later(@entry.id, trigger: force.any? ? "rerun" : "upload", force: force, versions: versions)
      render json: { entry: Present.entry(@entry) }, status: :accepted
    end

    # Every pass that has run on this entry, with its full input and output.
    def runs
      render json: { runs: @entry.pipeline_runs.recent_first.map { |run| Present.pipeline_run(run) } }
    end

    private

    def set_entry
      @entry = Entry.find(params[:id])
    end

    def input_params
      Array(params[:inputs]).map { |input| input.permit(:kind, :text, :signed_id, :client_uid, :duration_ms, :captured_at) }
    end

    def parse_date(value)
      Date.iso8601(value.to_s)
    rescue Date::Error
      nil
    end

    def parse_time(value)
      Time.iso8601(value.to_s)
    rescue ArgumentError
      nil
    end
  end
end
