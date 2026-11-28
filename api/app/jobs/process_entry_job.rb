# Processes one entry in the background. The entry is already safely stored when
# this runs, so a failure here never loses anything: it is retried, and if it
# still fails the entry is marked so you can retry it yourself.
class ProcessEntryJob < ApplicationJob
  queue_as :default

  retry_on Ai::TransientError, wait: :polynomially_longer, attempts: 6 do |job, error|
    Entry.find_by(id: job.arguments.first)&.update(status: "failed", status_detail: error.message)
  end
  discard_on ActiveRecord::RecordNotFound

  def perform(entry_id, trigger: "upload", force: [], versions: {})
    entry = Entry.find(entry_id)
    Pipeline::Runner.new(entry, trigger: trigger, force: force, versions: versions).call
  rescue Ai::TransientError
    raise
  rescue StandardError => e
    entry&.update(status: "failed", status_detail: "Processing stopped unexpectedly. Try again.")
    Rails.error.report(e, handled: true, context: { entry_id: entry_id })
    raise
  end
end
