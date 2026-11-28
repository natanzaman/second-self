# One journal entry. Every entry is a session: started live in the app or imported
# from a file, and able to take more inputs afterwards.
class Entry < ApplicationRecord
  KINDS = %w[text voice photo video].freeze
  ORIGINS = %w[live imported].freeze
  STATUSES = %w[saved processing ready failed].freeze
  PREVIEW_LENGTH = 320

  has_many :assets, -> { order(:position, :id) }, dependent: :restrict_with_exception
  has_many :transcripts, dependent: :restrict_with_exception
  has_many :moments, dependent: :restrict_with_exception
  has_many :pipeline_runs, dependent: :restrict_with_exception

  validates :kind, inclusion: { in: KINDS }
  validates :origin, inclusion: { in: ORIGINS }
  validates :status, inclusion: { in: STATUSES }
  validates :occurred_on, presence: true

  scope :visible, -> { where(archived_at: nil) }
  scope :archived, -> { where.not(archived_at: nil) }
  scope :timeline, -> { order(occurred_on: :desc, id: :desc) }

  def archived?
    archived_at.present?
  end

  # Nothing is deleted, only archived.
  def archive!
    update!(archived_at: Time.current) unless archived?
  end

  def unarchive!
    update!(archived_at: nil)
  end

  def active_moments
    moments.where(active: true).joins(:asset).order("assets.position, assets.id, moments.position")
  end

  def current_transcripts
    transcripts.where(current: true).joins(:asset).order("assets.position, assets.id")
  end

  def current_text
    current_transcripts.pluck(:text).join("\n\n")
  end

  def uncertain_count
    current_transcripts.where(uncertain_reviewed_at: nil).sum("jsonb_array_length(uncertain)")
  end

  def refresh_preview!
    update_column(:preview, current_text.squish.truncate(PREVIEW_LENGTH, separator: " ").presence)
  end

  # Typed text is readable the instant it is saved, before any processing.
  def refresh_preview_from_text!
    typed = assets.select(&:text?).map(&:body).join(" ")
    update_column(:preview, typed.squish.truncate(PREVIEW_LENGTH, separator: " ").presence)
  end

  def enqueue_processing(trigger: "upload")
    ProcessEntryJob.perform_later(id, trigger: trigger)
  end
end
