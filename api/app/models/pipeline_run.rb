# One pass over one entry (or one of its inputs), with everything needed to see
# exactly what the model was given and what it returned.
class PipelineRun < ApplicationRecord
  STATUSES = %w[running succeeded failed skipped].freeze
  TRIGGERS = %w[upload addition correction rerun].freeze

  belongs_to :entry
  belongs_to :asset, optional: true
  belongs_to :rulebook, optional: true

  validates :status, inclusion: { in: STATUSES }
  validates :trigger, inclusion: { in: TRIGGERS }

  scope :recent_first, -> { order(created_at: :desc, id: :desc) }
end
