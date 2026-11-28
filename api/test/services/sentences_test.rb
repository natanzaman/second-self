require "test_helper"

class SentencesTest < ActiveSupport::TestCase
  test "offsets point back at the exact text" do
    text = "I slept badly. Why? No idea!\n\nNew paragraph here.  And \"a quote.\" Then the end"
    sentences = Pipeline::Sentences.split(text)

    assert_equal [ "I slept badly.", "Why?", "No idea!", "New paragraph here.", "And \"a quote.\"", "Then the end" ],
                 sentences.map(&:text)
    sentences.each { |s| assert_equal s.text, text[s.start_char...s.end_char] }
    assert_equal [ true, false, false, true, false, false ], sentences.map(&:paragraph_start)
  end

  test "single line breaks separate sentences without starting a paragraph" do
    sentences = Pipeline::Sentences.split("first line\nsecond line")
    assert_equal [ "first line", "second line" ], sentences.map(&:text)
    assert_equal [ true, false ], sentences.map(&:paragraph_start)
  end

  test "a long unpunctuated run of speech is cut at clause breaks" do
    text = "this morning I walked along the river and thought about the move, I am still not sure about Lisbon, " \
           "I should call my sister tonight and ask what she thinks, on a different subject I keep meaning to start " \
           "running again, maybe tomorrow morning before work, the journal app is coming along and I recorded this with it"
    sentences = Pipeline::Sentences.split(text)

    assert_operator sentences.size, :>=, 2
    assert sentences.all? { |s| s.text.length <= Pipeline::Sentences::MAX_CHARS }
    sentences.each { |s| assert_equal s.text, text[s.start_char...s.end_char] }
    assert_equal text.delete(" "), sentences.map(&:text).join.delete(" "), "no words are lost"
    assert_equal [ true ] + [ false ] * (sentences.size - 1), sentences.map(&:paragraph_start)
  end

  test "empty text has no sentences" do
    assert_empty Pipeline::Sentences.split("  \n ")
  end
end
