module Api
  # First run: create the one account and switch on its second factor. Once an
  # account is confirmed this controller refuses everything.
  class SetupsController < BaseController
    skip_before_action :require_login
    before_action :require_no_owner
    rate_limit to: 10, within: 5.minutes, store: THROTTLE,
               with: -> { render_error "slow_down", "Too many attempts. Wait a few minutes.", status: :too_many_requests }

    def create
      expected = ENV["SETUP_TOKEN"].to_s
      if Rails.env.production? && expected.blank?
        return render_error "setup_locked", "Set SETUP_TOKEN on the server to create the account.", status: :forbidden
      end
      if expected.present? && !ActiveSupport::SecurityUtils.secure_compare(expected, params[:setup_token].to_s)
        return render_error "setup_token", "That setup token is not right.", status: :forbidden
      end

      user = User.transaction do
        User.where(otp_confirmed_at: nil).destroy_all
        User.create!(email: params.require(:email), password: params.require(:password))
      end
      user.start_second_factor!
      session[:setup_user_id] = user.id

      render json: {
        secret: user.otp_secret.scan(/.{1,4}/).join(" "),
        otp_uri: user.provisioning_uri,
        qr_svg: RQRCode::QRCode.new(user.provisioning_uri).as_svg(module_size: 4, standalone: true, use_path: true)
      }, status: :created
    end

    def confirm
      user = User.find_by(id: session[:setup_user_id], otp_confirmed_at: nil)
      return render_error "setup_expired", "Start setup again.", status: :unprocessable_entity unless user
      unless user.verify_otp(params[:otp])
        return render_error "invalid_code", "That code is not right. Check the time on your phone and try the next one.",
                            status: :unprocessable_entity
      end

      codes = user.generate_recovery_codes!
      user.update!(otp_confirmed_at: Time.current)
      sign_in(user)
      render json: { recovery_codes: codes, csrf_token: form_authenticity_token }
    end

    private

    def require_no_owner
      render_error "already_set_up", "This journal already has its owner.", status: :forbidden if User.owner
    end
  end
end
