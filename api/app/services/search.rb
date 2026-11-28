# Search over moments. Matching words always works; when an embedding model is
# configured, moments that mean something similar are found too, and the two
# rankings are blended.
class Search
  Result = Data.define(:moment, :highlight, :matched)

  OPEN = "\u0001".freeze
  CLOSE = "\u0002".freeze
  LIMIT = 40
  RRF_K = 60

  def initialize(query, from: nil, to: nil, kind: nil, limit: LIMIT)
    @query = query.to_s.squish
    @from = from
    @to = to
    @kind = kind
    @limit = limit
  end

  def results
    return [] if @query.blank?

    words = by_words
    meaning = by_meaning
    scores = Hash.new(0.0)
    words.each_with_index { |row, rank| scores[row.id] += 1.0 / (RRF_K + rank) }
    meaning.each_with_index { |row, rank| scores[row.id] += 1.0 / (RRF_K + rank) }

    highlights = words.to_h { |row| [ row.id, row.attributes["headline"] ] }
    moments = (words + meaning).uniq(&:id).index_by(&:id)
    scores.sort_by { |_, score| -score }.first(@limit).map do |id, _|
      Result.new(moment: moments[id], highlight: fragments(highlights[id] || moments[id].text),
                 matched: highlights.key?(id) ? "words" : "meaning")
    end
  end

  private

  def scope
    scope = Moment.active.joins(:entry).where(entries: { archived_at: nil }).includes(:entry)
    scope = scope.where(entries: { occurred_on: @from.. }) if @from
    scope = scope.where(entries: { occurred_on: ..@to }) if @to
    scope = scope.where(entries: { kind: @kind }) if @kind.present?
    scope
  end

  def by_words
    query = Moment.sanitize_sql([ "websearch_to_tsquery('english', ?)", @query ])
    options = "StartSel=#{OPEN}, StopSel=#{CLOSE}, MaxFragments=2, MinWords=8, MaxWords=32, FragmentDelimiter= … "
    scope.where("moments.tsv @@ #{query}")
         .select("moments.*", "ts_rank_cd(moments.tsv, #{query}) AS rank",
                 Moment.sanitize_sql([ "ts_headline('english', moments.text, #{query}, ?) AS headline", options ]))
         .order("rank DESC, entries.occurred_on DESC").limit(@limit).to_a
  end

  def by_meaning
    model = Ai.configuration[:embedding]&.fetch(:model) or return []
    return [] unless scope.where(embedding_model: model).exists?

    vector = Ai.for(:embedding).embed([ @query ]).vectors.first
    scope.where(embedding_model: model).nearest_neighbors(:embedding, vector, distance: "cosine")
         .limit(@limit / 2).to_a.select { |moment| moment.neighbor_distance < 0.75 }
  rescue Ai::Error => e
    Rails.logger.warn("semantic search unavailable: #{e.message}")
    []
  end

  # [{ text:, hit: }] so the client never has to trust HTML from the server.
  def fragments(headline)
    headline.split(/(#{OPEN}.*?#{CLOSE})/m).reject(&:empty?).map do |piece|
      hit = piece.start_with?(OPEN)
      { text: hit ? piece.delete(OPEN + CLOSE) : piece, hit: hit }
    end
  end
end
