module Api
  class SessionsController < BaseController
    skip_before_action :require_login
    rate_limit to: 8, within: 5.minutes, only: :create, store: THROTTLE,
               with: -> { render_error "slow_down", "Too many attempts. Wait a few minutes.", status: :too_many_requests }

    # Tells the client where it stands and hands it the CSRF token.
    def show
      render json: session_state
    end

    # Password and second factor together. The reply is the same whichever part
    # was wrong, except that a correct password with no code asks for the code.
    def create
      user = User.find_by_email(params[:email])
      unless user&.second_factor_confirmed? && user.authenticate(params[:password].to_s)
        return render_error "invalid_credentials", "That email, password or code is not right.", status: :unauthorized
      end

      code = params[:otp].to_s
      recovery = params[:recovery_code].to_s
      if code.blank? && recovery.blank?
        return render_error "otp_required", "Enter the code from your authenticator app.", status: :unauthorized
      end
      unless (code.present? && user.verify_otp(code)) || (recovery.present? && user.consume_recovery_code(recovery))
        return render_error "invalid_credentials", "That email, password or code is not right.", status: :unauthorized
      end

      sign_in(user)
      render json: session_state
    end

    def destroy
      reset_session
      @current_user = nil
      render json: session_state
    end

    private

    def session_state
      owner = User.owner
      signed_in = current_user&.second_factor_confirmed? || false
      {
        state: owner.nil? ? "setup_required" : (signed_in ? "signed_in" : "signed_out"),
        setup_token_required: owner.nil? && ENV["SETUP_TOKEN"].present?,
        user: signed_in ? { email: current_user.email, recovery_codes_left: current_user.recovery_code_digests.size } : nil,
        csrf_token: form_authenticity_token
      }
    end
  end
end
