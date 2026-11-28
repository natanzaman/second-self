module Pipeline
  # Splits text into sentences with their character offsets. Moments are always
  # whole runs of sentences, so their offsets into the transcript are exact.
  module Sentences
    Sentence = Struct.new(:text, :start_char, :end_char, :paragraph_start)

    BOUNDARY = /(?<=[.!?…。！？])["'”’)\]]*\s+|\n+/
    CLAUSE = /(?<=[,;:])\s+|\s+[–—-]\s+/

    # Speech-to-text does not always punctuate. A "sentence" longer than this is
    # cut at clause breaks so a moment never has to swallow a whole ramble.
    MAX_CHARS = 140

    module_function

    def split(text, max_chars: MAX_CHARS)
      detect(text).flat_map { |sentence| sentence.text.length > max_chars ? clauses(sentence, max_chars) : [ sentence ] }
    end

    def detect(text)
      sentences = []
      position = 0
      paragraph_start = true

      scanner = ->(stop, separator) do
        piece = text[position...stop]
        leading = piece.length - piece.lstrip.length
        stripped = piece.strip
        unless stripped.empty?
          start = position + leading
          sentences << Sentence.new(stripped, start, start + stripped.length, paragraph_start)
          paragraph_start = false
        end
        paragraph_start = true if separator&.count("\n").to_i >= 2
      end

      text.scan(BOUNDARY) do
        match = $~
        scanner.call(match.begin(0) + trailing_punctuation(match[0]), match[0])
        position = match.end(0)
      end
      scanner.call(text.length, nil)
      sentences
    end

    # Cuts one long sentence at clause breaks into pieces of roughly max_chars.
    def clauses(sentence, max_chars)
      breaks = []
      sentence.text.scan(CLAUSE) { breaks << [ $~.begin(0), $~.end(0) ] }
      pieces = []
      start = 0
      breaks.each_with_index do |(stop, resume), index|
        next_stop = breaks[index + 1]&.first || sentence.text.length
        next if next_stop - start <= max_chars

        pieces << [ start, stop ] if stop > start
        start = resume
      end
      pieces << [ start, sentence.text.length ]

      pieces.each_with_index.map do |(from, to), index|
        Sentence.new(sentence.text[from...to], sentence.start_char + from, sentence.start_char + to,
                     index.zero? && sentence.paragraph_start)
      end
    end

    # Closing quotes and brackets matched by the boundary belong to the sentence.
    def trailing_punctuation(separator)
      separator[/\A["'”’)\]]*/].length
    end
  end
end
