module Api
  class SearchesController < BaseController
    def show
      search = Search.new(params[:q], from: date(:from), to: date(:to), kind: params[:kind].presence)
      render json: {
        query: params[:q].to_s.squish,
        results: search.results.map do |result|
          moment = result.moment
          Present.moment(moment).merge(
            highlight: result.highlight, matched: result.matched, input_id: moment.asset_id,
            entry: Present.entry_base(moment.entry).slice(:id, :kind, :occurred_on, :occurred_at)
          )
        end
      }
    end

    private

    def date(key)
      Date.iso8601(params[key].to_s)
    rescue Date::Error
      nil
    end
  end
end
