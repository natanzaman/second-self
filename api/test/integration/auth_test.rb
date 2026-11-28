require "test_helper"

class AuthTest < ActionDispatch::IntegrationTest
  test "first run: create the account, confirm the second factor, receive recovery codes" do
    get "/api/session"
    assert_equal "setup_required", json["state"]

    post "/api/setup", params: { email: "me@example.com", password: ApiHelpers::PASSWORD }, as: :json
    assert_response :created
    assert_match "otpauth://totp/", json["otp_uri"]
    assert_match "<svg", json["qr_svg"]
    secret = json["secret"].delete(" ")

    get "/api/entries"
    assert_response :unauthorized, "an unconfirmed account cannot read anything"

    post "/api/setup/confirm", params: { otp: "000000" }, as: :json
    assert_response :unprocessable_entity

    post "/api/setup/confirm", params: { otp: ROTP::TOTP.new(secret).now }, as: :json
    assert_response :success
    assert_equal 8, json["recovery_codes"].size

    get "/api/session"
    assert_equal [ "signed_in", "me@example.com" ], [ json["state"], json.dig("user", "email") ]
    get "/api/entries"
    assert_response :success
  end

  test "setup is closed once the journal has its owner" do
    create_owner
    post "/api/setup", params: { email: "intruder@example.com", password: ApiHelpers::PASSWORD }, as: :json
    assert_response :forbidden
    assert_equal 1, User.count
  end

  test "an abandoned setup can be started again" do
    post "/api/setup", params: { email: "first@example.com", password: ApiHelpers::PASSWORD }, as: :json
    post "/api/setup", params: { email: "second@example.com", password: ApiHelpers::PASSWORD }, as: :json
    assert_response :created
    assert_equal [ "second@example.com" ], User.pluck(:email)
  end

  test "a weak password is refused at setup" do
    post "/api/setup", params: { email: "me@example.com", password: "short" }, as: :json
    assert_response :unprocessable_entity
    assert_match "too short", json["message"]
  end

  test "signing in needs the password and the code" do
    user = create_owner

    post "/api/session", params: { email: user.email, password: "wrong password here" }, as: :json
    assert_equal "invalid_credentials", json["error"]

    post "/api/session", params: { email: user.email, password: ApiHelpers::PASSWORD }, as: :json
    assert_response :unauthorized
    assert_equal "otp_required", json["error"]
    get "/api/entries"
    assert_response :unauthorized, "the password alone opens nothing"

    post "/api/session", params: { email: user.email, password: ApiHelpers::PASSWORD, otp: "123456" }, as: :json
    assert_equal "invalid_credentials", json["error"]

    sign_in_as(user)
    get "/api/entries"
    assert_response :success

    delete "/api/session"
    get "/api/entries"
    assert_response :unauthorized
  end

  test "a recovery code signs in once" do
    user = create_owner
    code = user.generate_recovery_codes!.first

    post "/api/session", params: { email: user.email, password: ApiHelpers::PASSWORD, recovery_code: code }, as: :json
    assert_response :success
    delete "/api/session"
    post "/api/session", params: { email: user.email, password: ApiHelpers::PASSWORD, recovery_code: code }, as: :json
    assert_response :unauthorized
  end

  test "repeated sign-in attempts are slowed down" do
    user = create_owner
    8.times { post "/api/session", params: { email: user.email, password: "nope nope nope" }, as: :json }
    assert_response :unauthorized
    post "/api/session", params: { email: user.email, password: ApiHelpers::PASSWORD, otp: ROTP::TOTP.new(user.otp_secret).now }, as: :json
    assert_response :too_many_requests, "even the right credentials wait once the limit is hit"
  end

  test "every screen of the journal is behind the sign-in" do
    create_owner
    entry = text_entry("private")
    [ "/api/entries", "/api/entries/#{entry.id}", "/api/entries/#{entry.id}/runs", "/api/search?q=private",
      "/api/export", "/api/status", "/api/inputs/#{entry.assets.first.id}/transcripts" ].each do |path|
      get path
      assert_response :unauthorized, path
    end
    post "/api/entries", params: { inputs: [ { text: "x" } ] }, as: :json
    assert_response :unauthorized
  end

  test "storage has no unauthenticated way in" do
    create_owner
    post "/rails/active_storage/direct_uploads", params: { blob: { filename: "x.png", byte_size: 4, checksum: "abc", content_type: "image/png" } }, as: :json
    assert_response :not_found
    post "/api/uploads", params: { blob: { filename: "x.png", byte_size: 4, checksum: "abc", content_type: "image/png" } }, as: :json
    assert_response :unauthorized
    put "/rails/active_storage/disk/not-a-real-token", params: "data"
    assert_response :not_found
    get "/rails/active_storage/blobs/redirect/anything/x.png"
    assert_response :not_found
  end

  test "a request that changes something needs the CSRF token" do
    user = create_owner
    with_forgery_protection do
      get "/api/session"
      token = json["csrf_token"]
      credentials = { email: user.email, password: ApiHelpers::PASSWORD, otp: ROTP::TOTP.new(user.otp_secret).now }

      post "/api/session", params: credentials, as: :json
      assert_response :forbidden
      assert_equal "csrf", json["error"]

      post "/api/session", params: credentials, headers: { "X-CSRF-Token" => token }, as: :json
      assert_response :success
      fresh = json["csrf_token"]
      assert_not_equal token, fresh, "signing in starts a new session"
      post "/api/entries", params: { inputs: [ { text: "x" } ] }, as: :json
      assert_response :forbidden
      post "/api/entries", params: { inputs: [ { text: "x" } ] }, headers: { "X-CSRF-Token" => fresh }, as: :json
      assert_response :created
    end
  end

  private

  def with_forgery_protection
    Api::BaseController.allow_forgery_protection = true
    yield
  ensure
    Api::BaseController.allow_forgery_protection = false
  end

end
