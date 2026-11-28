require "test_helper"

class RulebookTest < ActiveSupport::TestCase
  test "syncing loads each pass and activates its newest version" do
    assert_equal %w[connect normalize segment], Rulebook.where(active: true).order(:pass).pluck(:pass)
    assert_equal "segment@1", Rulebook.current("segment").label
  end

  test "a new version file takes over and the old one stays on record" do
    with_rulebooks do |dir|
      File.write(dir.join("segment/v2.yml"), { "instructions" => "Split differently.", "params" => { "max_sentences" => 3 } }.to_yaml)
      Rulebook.sync!(directory: dir)

      assert_equal 2, Rulebook.current("segment").version
      assert_equal 3, Rulebook.current("segment").param("max_sentences")
      assert_not Rulebook.fetch("segment", 1).active
    end
  end

  test "editing a version that already exists is refused" do
    with_rulebooks do |dir|
      File.write(dir.join("segment/v1.yml"), { "instructions" => "Quietly changed." }.to_yaml)
      error = assert_raises(Rulebook::Changed) { Rulebook.sync!(directory: dir) }
      assert_match "Add v2 instead", error.message
    end
  end

  private

  def with_rulebooks
    Dir.mktmpdir do |tmp|
      FileUtils.cp_r(Rulebook::DIRECTORY.to_s + "/.", tmp)
      yield Pathname.new(tmp)
    end
  end
end
