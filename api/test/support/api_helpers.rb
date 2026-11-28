module ApiHelpers
  PASSWORD = "correct horse battery staple".freeze

  def create_owner
    user = User.create!(email: "owner@example.com", password: PASSWORD)
    user.start_second_factor!
    user.update!(otp_confirmed_at: Time.current)
    user
  end

  def sign_in_as(user)
    post "/api/session", params: { email: user.email, password: PASSWORD, otp: ROTP::TOTP.new(user.otp_secret).now }, as: :json
    assert_response :success
  end

  def json
    JSON.parse(response.body)
  end

  # Uploads a file the way the web app does: ask where to put it, then PUT the bytes.
  def direct_upload(path, content_type)
    data = File.binread(path)
    post "/api/uploads", params: { blob: { filename: File.basename(path), byte_size: data.bytesize,
                                           checksum: Digest::MD5.base64digest(data), content_type: content_type } }, as: :json
    assert_response :created
    upload = json
    put URI(upload["direct_upload"]["url"]).request_uri, params: data, headers: upload["direct_upload"]["headers"]
    assert_response :no_content
    upload["signed_id"]
  end
end

ActiveSupport.on_load(:action_dispatch_integration_test) { include ApiHelpers }
