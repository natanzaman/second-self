# Carries recording timestamps from one version of a transcript to the next.
# When you correct a misheard word, the segments keep pointing at the right
# stretch of audio.
module TextAlignment
  module_function

  Token = Struct.new(:word, :start, :stop)

  def tokens(text)
    result = []
    text.to_s.scan(/\S+/) { result << Token.new($~[0], $~.begin(0), $~.end(0)) }
    result
  end

  def remap_segments(old_text, new_text, segments)
    return [] if segments.blank?

    old_tokens = tokens(old_text)
    new_tokens = tokens(new_text)
    return [] if old_tokens.empty? || new_tokens.empty?

    map = word_map(old_tokens.map(&:word), new_tokens.map(&:word))
    cursor = 0
    floor = 0

    segments.filter_map do |segment|
      cursor += 1 while cursor < old_tokens.size && old_tokens[cursor].stop <= segment["start_char"]
      mapped = []
      index = cursor
      while index < old_tokens.size && old_tokens[index].start < segment["end_char"]
        mapped << map[index] if map[index]
        index += 1
      end
      next if mapped.empty?

      start_char = [ new_tokens[mapped.min].start, floor ].max
      end_char = new_tokens[mapped.max].stop
      next if end_char <= start_char

      floor = end_char
      segment.merge("start_char" => start_char, "end_char" => end_char)
    end
  end

  # Maps each old word index to its new index, or nil when the word was removed.
  # The unchanged head and tail are matched directly so only the edited middle
  # needs a real diff, which keeps hour-long transcripts fast.
  def word_map(old_words, new_words)
    map = Array.new(old_words.size)

    head = 0
    limit = [ old_words.size, new_words.size ].min
    head += 1 while head < limit && old_words[head] == new_words[head]
    head.times { |i| map[i] = i }

    tail = 0
    tail += 1 while tail < limit - head && old_words[-1 - tail] == new_words[-1 - tail]
    tail.times { |i| map[old_words.size - 1 - i] = new_words.size - 1 - i }

    old_middle = old_words[head...(old_words.size - tail)]
    new_middle = new_words[head...(new_words.size - tail)]
    Diff::LCS.sdiff(old_middle, new_middle).each do |change|
      next unless change.action == "=" || change.action == "!"

      map[head + change.old_position] = head + change.new_position
    end
    map
  end
end
