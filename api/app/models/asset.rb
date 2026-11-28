# A raw input to an entry. Raw is sacred: the file and the typed body are stored
# once and never rewritten. Everything read out of them lives in transcripts.
class Asset < ApplicationRecord
  KINDS = %w[text audio image video].freeze
  ROLES = %w[original addition].freeze
  STATUSES = %w[stored processing transcribed failed].freeze

  belongs_to :entry
  has_many :transcripts, dependent: :restrict_with_exception
  has_many :moments, dependent: :restrict_with_exception
  has_one_attached :file
  has_one_attached :audio_track   # extracted from a video, kept beside it

  validates :kind, inclusion: { in: KINDS }
  validates :role, inclusion: { in: ROLES }
  validates :status, inclusion: { in: STATUSES }
  validates :body, presence: true, if: :text?
  validate :file_present_for_media, on: :create
  validate :raw_is_immutable, on: :update

  KINDS.each do |kind|
    define_method(:"#{kind}?") { self.kind == kind }
  end

  def self.kind_for_content_type(content_type)
    case content_type.to_s
    when %r{\Aaudio/} then "audio"
    when %r{\Avideo/} then "video"
    when %r{\Aimage/} then "image"
    when %r{\Atext/} then "text"
    end
  end

  def current_transcript
    transcripts.find_by(current: true)
  end

  def media?
    !text?
  end

  private

  def file_present_for_media
    errors.add(:file, "is required") if media? && !file.attached?
  end

  def raw_is_immutable
    errors.add(:body, "cannot change once saved") if body_changed?
    errors.add(:kind, "cannot change once saved") if kind_changed?
  end
end
