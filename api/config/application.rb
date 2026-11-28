require_relative "boot"

require "rails"
require "active_model/railtie"
require "active_job/railtie"
require "active_record/railtie"
require "active_storage/engine"
require "action_controller/railtie"
require "action_view/railtie"
require "rails/test_unit/railtie"

Bundler.require(*Rails.groups)

module Api
  class Application < Rails::Application
    config.load_defaults 8.1
    config.autoload_lib(ignore: %w[assets tasks])

    # JSON API first: every client (the web app today, a native app later) goes
    # through /api. The web app authenticates with an encrypted, httpOnly cookie.
    config.api_only = true
    config.session_store :cookie_store,
      key: "_second_self_session",
      same_site: :strict,
      httponly: true,
      # FORCE_SSL=false is only for trying a production build on localhost.
      secure: Rails.env.production? && ENV["FORCE_SSL"] != "false",
      expire_after: 30.days
    config.middleware.use ActionDispatch::Cookies
    config.middleware.use config.session_store, config.session_options

    config.active_job.queue_adapter = :solid_queue

    # Media is private: links are signed and expire quickly. Active Storage's own
    # routes are not drawn, because its upload and blob endpoints need no sign-in.
    # Only the token-signed disk endpoints are exposed (see config/routes.rb), and
    # uploads start at the authenticated /api/uploads.
    config.active_storage.draw_routes = false
    config.active_storage.service_urls_expire_in = 5.minutes
    config.active_storage.variant_processor = :disabled
    config.active_storage.analyzers = []
    config.active_storage.previewers = []

    config.generators do |g|
      g.test_framework :test_unit, fixture: false
    end
  end
end
