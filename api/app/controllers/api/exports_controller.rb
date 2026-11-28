module Api
  # One click, everything you have ever put in: each original file, every
  # version of every transcript, and the derived records, as a zip that is
  # streamed rather than built in memory.
  class ExportsController < BaseController
    include ZipKit::RailsStreaming

    def show
      stamp = Time.current.strftime("%Y-%m-%d")
      zip_kit_stream(filename: "second-self-export-#{stamp}.zip") do |zip|
        manifest = []

        Entry.order(:occurred_on, :id).includes(assets: { file_attachment: :blob }).find_each do |entry|
          folder = "entries/#{entry.occurred_on.iso8601}-entry-#{entry.id}"
          text = entry.current_text
          zip.write_file("#{folder}/transcript.txt") { |sink| sink << text } if text.present?

          entry.assets.each do |asset|
            name = "#{format('%02d', asset.position + 1)}-#{asset.kind}"
            if asset.text?
              zip.write_file("#{folder}/#{name}.txt") { |sink| sink << asset.body }
            elsif asset.file.attached?
              extension = asset.file.blob.filename.extension_with_delimiter.presence || ".bin"
              zip.write_stored_file("#{folder}/#{name}#{extension}") do |sink|
                asset.file.blob.download { |chunk| sink << chunk }
              end
            end
          end
          manifest << export_entry(entry, folder)
        end

        zip.write_file("journal.json") do |sink|
          sink << JSON.pretty_generate(
            exported_at: Time.current.iso8601, entries: manifest,
            rulebooks: Rulebook.order(:pass, :version).map { |r| r.slice(:pass, :version, :instructions, :params, :notes, :active) }
          )
        end
      end
    end

    private

    def export_entry(entry, folder)
      Present.entry_base(entry).merge(
        folder: folder,
        inputs: entry.assets.map do |asset|
          Present.input_summary(asset).except(:media_url).merge(
            transcripts: asset.transcripts.order(:version).map { |t| Present.transcript(t).merge(segments: t.segments, uncertain: t.uncertain) }
          )
        end,
        moments: entry.moments.order(:asset_id, :active, :position).map { |m| Present.moment(m).merge(active: m.active, input_id: m.asset_id) },
        pipeline_runs: entry.pipeline_runs.order(:id).map { |run| Present.pipeline_run(run) }
      )
    end
  end
end
