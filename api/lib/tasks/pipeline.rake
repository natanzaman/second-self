namespace :rulebooks do
  desc "Mirror config/rulebooks into the database and activate the newest version of each pass"
  task sync: :environment do
    Rulebook.sync!
    Rulebook.where(active: true).order(:pass).each { |r| puts "#{r.label} active" }
  end
end

namespace :pipeline do
  desc "Re-run passes over a range of entries. PASSES=segment,connect FROM=2026-11-01 TO=2026-11-30 SEGMENT_VERSION=2"
  task rerun: :environment do
    passes = ENV.fetch("PASSES", "segment,connect").split(",") & Pipeline::PASSES
    versions = Pipeline::PASSES.to_h { |pass| [ pass, ENV["#{pass.upcase}_VERSION"]&.to_i ] }.compact
    scope = Entry.all
    scope = scope.where(occurred_on: Date.iso8601(ENV["FROM"])..) if ENV["FROM"]
    scope = scope.where(occurred_on: ..Date.iso8601(ENV["TO"])) if ENV["TO"]

    scope.find_each do |entry|
      ProcessEntryJob.perform_later(entry.id, trigger: "rerun", force: passes, versions: versions)
    end
    puts "Queued #{scope.count} entries for #{passes.join(', ')}"
  end
end

# Rulebooks follow the code: every deploy and every fresh database picks them up.
Rake::Task["db:prepare"].enhance { Rake::Task["rulebooks:sync"].invoke } if Rake::Task.task_defined?("db:prepare")
