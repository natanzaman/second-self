# The text of one input. Versions only ever accumulate: the machine original is
# kept, and each correction is a new version that becomes current.
class Transcript < ApplicationRecord
  SOURCES = %w[typed machine user].freeze

  belongs_to :entry
  belongs_to :asset
  belongs_to :pipeline_run, optional: true
  has_many :moments, dependent: :restrict_with_exception

  validates :source, inclusion: { in: SOURCES }
  validates :version, presence: true
  validate :content_is_immutable, on: :update

  scope :current, -> { where(current: true) }

  # Adds a version for this asset and makes it the current one.
  def self.append!(asset:, source:, text:, segments: [], uncertain: [], language: nil, pipeline_run: nil, reviewed: false)
    transaction do
      asset.lock!
      version = (asset.transcripts.maximum(:version) || 0) + 1
      asset.transcripts.where(current: true).update_all(current: false)
      create!(
        entry: asset.entry, asset: asset, version: version, source: source, text: text,
        segments: segments, uncertain: uncertain, language: language, pipeline_run: pipeline_run,
        uncertain_reviewed_at: (Time.current if reviewed), current: true, created_at: Time.current
      )
    end
  end

  # Your correction. Saving means you have looked at the flagged words, so the new
  # version carries none. Recording timestamps are carried across the edit.
  def correct!(new_text)
    new_text = new_text.to_s.gsub("\r\n", "\n").strip
    raise ArgumentError, "A transcript cannot be empty" if new_text.blank?
    return self if new_text == text

    self.class.append!(
      asset: asset, source: "user", text: new_text,
      segments: TextAlignment.remap_segments(text, new_text, segments),
      language: language, reviewed: true
    )
  end

  def uncertain_pending?
    uncertain.any? && uncertain_reviewed_at.nil?
  end

  def confirm_uncertain!
    update_column(:uncertain_reviewed_at, Time.current) if uncertain_pending?
  end

  # The recording time for a character offset, from the surrounding segments.
  def time_range_for(start_char, end_char)
    covering = segments.select { |s| s["start_ms"] && s["end_char"] > start_char && s["start_char"] < end_char }
    return [ nil, nil ] if covering.empty?

    [ covering.first["start_ms"], covering.last["end_ms"] ]
  end

  private

  def content_is_immutable
    %w[text source version asset_id].each do |attribute|
      errors.add(attribute, "cannot change once saved") if will_save_change_to_attribute?(attribute)
    end
  end
end
