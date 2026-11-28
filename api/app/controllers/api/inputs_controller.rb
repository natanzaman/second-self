module Api
  # The raw inputs of an entry: adding more to a session afterwards, playing the
  # original file, and correcting what was read out of it.
  class InputsController < BaseController
    before_action :set_asset, except: :create

    # Any session can take extra notes afterwards for context.
    def create
      entry = Entry.find(params[:entry_id])
      existing = params[:client_uid].presence && Asset.find_by(client_uid: params[:client_uid])
      return render(json: { entry: Present.entry(existing.entry) }) if existing

      input = EntryInput.new(params.permit(:kind, :text, :signed_id, :client_uid, :duration_ms, :captured_at))
      Entry.transaction do
        entry.lock!
        input.attach_to(entry, position: (entry.assets.maximum(:position) || -1) + 1, role: "addition")
      end
      entry.update!(status: "processing", status_detail: nil)
      entry.enqueue_processing(trigger: "addition")
      render json: { entry: Present.entry(entry) }, status: :created
    end

    # A short-lived private link to the original file.
    def media
      attachment = params[:track] == "audio" && @asset.audio_track.attached? ? @asset.audio_track : @asset.file
      raise ActiveRecord::RecordNotFound unless attachment.attached?

      response.headers["Cache-Control"] = "private, no-store"
      redirect_to attachment.url(expires_in: 5.minutes, disposition: params[:download] ? :attachment : :inline),
                  allow_other_host: true
    end

    # Every version of the transcript, oldest first: the machine original and each correction.
    def transcripts
      render json: { transcripts: @asset.transcripts.order(:version).map { |t| Present.transcript(t) } }
    end

    # Your correction becomes a new version and the entry is read again from it.
    def correct
      current = @asset.current_transcript
      return render_error("not_ready", "There is no transcript to correct yet.", status: :conflict) unless current

      updated = current.correct!(params.require(:text))
      if updated != current
        @asset.entry.update!(status: "processing", status_detail: nil)
        @asset.entry.enqueue_processing(trigger: "correction")
      end
      render json: { entry: Present.entry(@asset.entry) }
    rescue ArgumentError => e
      render_error "invalid", e.message, status: :unprocessable_entity
    end

    # The flagged words are right as they stand.
    def confirm
      @asset.current_transcript&.confirm_uncertain!
      render json: { entry: Present.entry(@asset.entry) }
    end

    private

    def set_asset
      @asset = Asset.find(params[:id])
    end
  end
end
