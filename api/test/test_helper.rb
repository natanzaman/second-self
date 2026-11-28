ENV["RAILS_ENV"] ||= "test"
require_relative "../config/environment"
require "rails/test_help"
Dir[Rails.root.join("test/support/*.rb")].each { |file| require file }

module ActiveSupport
  class TestCase
    parallelize(workers: 1)
    include ActiveJob::TestHelper

    setup do
      Rulebook.sync!
      Api::BaseController::THROTTLE.clear
    end
    teardown { FileUtils.rm_rf(Rails.root.join("tmp/storage")) }

    def text_entry(body, occurred_on: Date.new(2026, 11, 27))
      entry = Entry.create!(kind: "text", origin: "live", occurred_on: occurred_on)
      entry.assets.create!(kind: "text", body: body)
      entry
    end

    def media_entry(kind, path, content_type, entry_kind:)
      entry = Entry.create!(kind: entry_kind, origin: "live", occurred_on: Date.new(2026, 11, 27))
      asset = entry.assets.new(kind: kind)
      asset.file.attach(io: File.open(path), filename: File.basename(path), content_type: content_type)
      asset.save!
      entry
    end

    def process(entry, **options)
      Pipeline::Runner.new(entry, **options).call
      entry.reload
    end
  end
end
