# Turns one submitted input (typed text, or a finished upload) into an asset.
class EntryInput
  ENTRY_KINDS = { "text" => "text", "audio" => "voice", "image" => "photo", "video" => "video" }.freeze

  def initialize(params)
    @params = params
    @blob = ActiveStorage::Blob.find_signed!(params[:signed_id]) if params[:signed_id].present?
  end

  def kind
    @kind ||= if @blob
      requested = @params[:kind].to_s
      %w[audio video image].include?(requested) ? requested : Asset.kind_for_content_type(@blob.content_type)
    else
      "text"
    end
  end

  def entry_kind
    ENTRY_KINDS.fetch(kind)
  end

  def attach_to(entry, position:, role:)
    asset = entry.assets.new(
      kind: kind, role: role, position: position, client_uid: @params[:client_uid].presence,
      body: (@params[:text].to_s.gsub("\r\n", "\n") unless @blob),
      duration_ms: @params[:duration_ms].presence&.to_i,
      captured_at: (Time.iso8601(@params[:captured_at]) rescue nil)
    )
    asset.file.attach(@blob) if @blob
    asset.save!
    asset
  end
end
