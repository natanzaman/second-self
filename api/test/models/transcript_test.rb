require "test_helper"

class TranscriptTest < ActiveSupport::TestCase
  setup do
    @entry = text_entry("placeholder")
    @asset = @entry.assets.first
    @machine = Transcript.append!(
      asset: @asset, source: "machine", text: "I met Dana at the peer. We talked about sailing.",
      segments: [
        { "start_char" => 0, "end_char" => 23, "start_ms" => 0, "end_ms" => 2000 },
        { "start_char" => 24, "end_char" => 48, "start_ms" => 2600, "end_ms" => 5000 }
      ],
      uncertain: [ { "start_char" => 18, "end_char" => 22, "text" => "peer", "reason" => "hard to hear" } ]
    )
  end

  test "a correction is a new version and the original is kept unchanged" do
    corrected = @machine.correct!("I met Dana at the pier. We talked about sailing.")

    assert_equal 2, corrected.version
    assert_equal "user", corrected.source
    assert corrected.current
    assert_not @machine.reload.current
    assert_equal "I met Dana at the peer. We talked about sailing.", @machine.text
    assert_equal corrected, @asset.current_transcript
  end

  test "a saved transcript cannot be rewritten in place" do
    @machine.text = "Something else entirely"
    assert_not @machine.save
    assert_includes @machine.errors[:text], "cannot change once saved"
  end

  test "saving a correction clears the flagged words" do
    assert @machine.uncertain_pending?
    corrected = @machine.correct!("I met Dana at the pier. We talked about sailing.")
    assert_not corrected.uncertain_pending?
  end

  test "flagged words can be confirmed as they stand" do
    @machine.confirm_uncertain!
    assert_not @machine.reload.uncertain_pending?
    assert_equal 1, @machine.uncertain.size, "the flags stay on record"
  end

  test "recording timestamps survive a correction that changes length" do
    corrected = @machine.correct!("Yesterday I met my friend Dana at the pier. We talked about sailing.")

    first, second = corrected.segments
    assert_equal "I met my friend Dana at the pier.", corrected.text[first["start_char"]...first["end_char"]]
    assert_equal 0, first["start_ms"]
    assert_equal "We talked about sailing.", corrected.text[second["start_char"]...second["end_char"]]
    assert_equal [ 2600, 5000 ], corrected.time_range_for(second["start_char"], second["end_char"])
  end

  test "an unchanged correction does not create a version" do
    assert_no_difference -> { Transcript.count } do
      assert_equal @machine, @machine.correct!(@machine.text)
    end
  end

  test "an empty correction is refused" do
    assert_raises(ArgumentError) { @machine.correct!("   ") }
  end
end
