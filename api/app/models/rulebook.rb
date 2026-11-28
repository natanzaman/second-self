# The versioned instructions for one pipeline pass. A version, once written, never
# changes: to change a rule, add a new version file and bump the number.
#
# The files in config/rulebooks are the source; `Rulebook.sync!` mirrors them into
# the database so every pipeline run can point at the exact rules it used.
class Rulebook < ApplicationRecord
  DIRECTORY = Rails.root.join("config/rulebooks")

  class Changed < StandardError; end

  validates :pass, :version, :instructions, :checksum, presence: true

  def self.current(pass)
    find_by(pass: pass, active: true) || sync!.then { find_by!(pass: pass, active: true) }
  end

  def self.fetch(pass, version = nil)
    version ? find_by!(pass: pass, version: version) : current(pass)
  end

  def self.sync!(directory: DIRECTORY)
    transaction do
      Dir.glob(directory.join("*", "v*.yml")).sort.each do |path|
        pass = File.basename(File.dirname(path))
        version = File.basename(path, ".yml").delete_prefix("v").to_i
        data = YAML.safe_load_file(path) || {}
        checksum = Digest::SHA256.hexdigest(File.read(path))

        record = find_or_initialize_by(pass: pass, version: version)
        if record.persisted? && record.checksum != checksum
          raise Changed, "#{pass} v#{version} was edited after it was used. Add v#{version + 1} instead."
        end
        record.update!(
          instructions: data.fetch("instructions").to_s.strip,
          params: data["params"] || {}, notes: data["notes"],
          checksum: checksum, created_at: record.created_at || Time.current
        )
      end

      distinct.pluck(:pass).each do |pass|
        latest = where(pass: pass).maximum(:version)
        where(pass: pass).where.not(version: latest).update_all(active: false)
        where(pass: pass, version: latest).update_all(active: true)
      end
    end
  end

  def label
    "#{pass}@#{version}"
  end

  def param(key, default = nil)
    params.fetch(key.to_s, default)
  end
end
