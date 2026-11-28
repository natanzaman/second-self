# A short passage about one thing, with its position in the transcript and its
# timestamp in the recording. Everything derived later points at moments.
class Moment < ApplicationRecord
  belongs_to :entry
  belongs_to :asset
  belongs_to :transcript
  belongs_to :pipeline_run, optional: true
  has_many :evidence, class_name: "Evidence", dependent: :restrict_with_exception

  has_neighbors :embedding

  scope :active, -> { where(active: true) }

  # Derived data is rebuilt, never erased: old moments step aside for new ones.
  def self.supersede!(scope)
    scope.where(active: true).update_all(active: false, superseded_at: Time.current)
  end
end
