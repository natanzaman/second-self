# Plain hashes for the JSON API.
module Present
  module_function

  def entry_summaries(entries)
    ids = entries.map(&:id)
    moment_counts = Moment.active.where(entry_id: ids).group(:entry_id).count
    uncertain = Transcript.current.where(entry_id: ids, uncertain_reviewed_at: nil)
                          .group(:entry_id).sum("jsonb_array_length(uncertain)")
    labels = Moment.active.where(entry_id: ids).where.not(label: nil).order(:asset_id, :position)
                   .pluck(:entry_id, :label).group_by(&:first).transform_values { |rows| rows.map(&:last) }

    entries.map do |entry|
      entry_base(entry).merge(
        moment_count: moment_counts[entry.id].to_i,
        uncertain_count: uncertain[entry.id].to_i,
        labels: labels.fetch(entry.id, []).first(6),
        inputs: entry.assets.map { |asset| input_summary(asset) }
      )
    end
  end

  def entry(entry)
    assets = entry.assets.includes(file_attachment: :blob, audio_track_attachment: :blob).to_a
    transcripts = entry.transcripts.where(current: true).index_by(&:asset_id)
    versions = entry.transcripts.group(:asset_id).count
    moments = entry.moments.active.order(:position).group_by(&:asset_id)

    entry_base(entry).merge(
      uncertain_count: transcripts.values.sum { |t| t.uncertain_pending? ? t.uncertain.size : 0 },
      moment_count: moments.values.sum(&:size),
      inputs: assets.map do |asset|
        input_summary(asset).merge(
          transcript: transcripts[asset.id] && transcript(transcripts[asset.id], versions: versions[asset.id]),
          moments: moments.fetch(asset.id, []).map { |m| moment(m) }
        )
      end
    )
  end

  def entry_base(entry)
    {
      id: entry.id, kind: entry.kind, origin: entry.origin,
      occurred_on: entry.occurred_on, occurred_at: entry.occurred_at, uploaded_at: entry.created_at,
      status: entry.status, status_detail: entry.status_detail, preview: entry.preview,
      archived: entry.archived?, processed_at: entry.processed_at
    }
  end

  def input_summary(asset)
    summary = {
      id: asset.id, kind: asset.kind, role: asset.role, position: asset.position,
      status: asset.status, status_detail: asset.status_detail, duration_ms: asset.duration_ms,
      captured_at: asset.captured_at, added_at: asset.created_at
    }
    if asset.file.attached?
      blob = asset.file.blob
      summary.merge!(media_url: "/api/inputs/#{asset.id}/media", filename: blob.filename.to_s,
                     content_type: blob.content_type, byte_size: blob.byte_size)
      summary[:playback_url] = "/api/inputs/#{asset.id}/media?track=audio" if asset.audio? && asset.audio_track.attached?
    end
    summary
  end

  def transcript(transcript, versions: nil)
    {
      id: transcript.id, version: transcript.version, source: transcript.source, text: transcript.text,
      uncertain: transcript.uncertain_pending? ? transcript.uncertain : [],
      language: transcript.language, timed: transcript.segments.any? { |s| s["start_ms"] },
      created_at: transcript.created_at, current: transcript.current, versions: versions
    }.compact
  end

  def moment(moment)
    moment.slice(:id, :position, :start_char, :end_char, :start_ms, :end_ms, :text, :label).symbolize_keys
  end

  def pipeline_run(run)
    run.slice(:id, :pass, :rule_version, :trigger, :status, :provider, :model, :input, :output, :usage,
              :error, :started_at, :finished_at, :duration_ms).symbolize_keys
       .merge(asset_id: run.asset_id, cost_usd: run.cost_usd&.to_f)
  end
end
