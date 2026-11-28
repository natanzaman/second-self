module Api
  # Everything the client does goes through this API. The web app signs in with
  # a cookie session; every request that changes something carries a CSRF token.
  class BaseController < ActionController::API
    include ActionController::Cookies
    include ActionController::RequestForgeryProtection
    include ActiveStorage::SetCurrent

    # Counters for sign-in throttling. One web process serves one user.
    THROTTLE = ActiveSupport::Cache::MemoryStore.new

    # API controllers do not pick this setting up from the environment config.
    self.allow_forgery_protection = !Rails.env.test?
    protect_from_forgery with: :exception
    before_action :require_login

    rescue_from ActiveRecord::RecordNotFound do
      render_error "not_found", "That does not exist.", status: :not_found
    end
    rescue_from ActiveRecord::RecordInvalid do |error|
      render_error "invalid", error.record.errors.full_messages.to_sentence, status: :unprocessable_entity
    end
    rescue_from ActionController::ParameterMissing do |error|
      render_error "missing", "Missing #{error.param}.", status: :bad_request
    end
    rescue_from ActionController::InvalidAuthenticityToken do
      render_error "csrf", "Your session has gone stale. Reload and try again.", status: :forbidden
    end
    rescue_from ActiveSupport::MessageVerifier::InvalidSignature do
      render_error "invalid", "That upload is not recognised.", status: :unprocessable_entity
    end

    private

    def current_user
      return @current_user if defined?(@current_user)

      @current_user = session[:user_id] && User.find_by(id: session[:user_id])
    end

    def require_login
      render_error "signed_out", "Sign in to continue.", status: :unauthorized unless current_user&.second_factor_confirmed?
    end

    def sign_in(user)
      reset_session
      session[:user_id] = user.id
      @current_user = user
    end

    def render_error(code, message, status:)
      render json: { error: code, message: message }, status: status
    end
  end
end
