require "test_helper"

class UserTest < ActiveSupport::TestCase
  setup do
    @user = User.create!(email: " Owner@Example.com ", password: "correct horse battery")
    @user.start_second_factor!
  end

  test "email is normalised and found case-insensitively" do
    assert_equal "owner@example.com", @user.email
    assert_equal @user, User.find_by_email("OWNER@example.com")
  end

  test "a short password is refused" do
    assert_not User.new(email: "a@example.com", password: "short").valid?
  end

  test "the current code verifies once and cannot be replayed" do
    code = ROTP::TOTP.new(@user.otp_secret).now
    assert @user.verify_otp(code)
    assert_not @user.verify_otp(code), "a used code must not work twice"
  end

  test "a wrong or malformed code is refused" do
    assert_not @user.verify_otp("000000")
    assert_not @user.verify_otp("abc")
    assert_not @user.verify_otp(nil)
  end

  test "the secret is encrypted at rest" do
    stored = User.connection.select_value("SELECT otp_secret FROM users WHERE id = #{@user.id}")
    assert_not_includes stored, @user.otp_secret
  end

  test "a recovery code works exactly once" do
    codes = @user.generate_recovery_codes!
    assert_equal 8, codes.size
    assert @user.consume_recovery_code(codes.first.upcase)
    assert_not @user.consume_recovery_code(codes.first)
    assert_equal 7, @user.reload.recovery_code_digests.size
  end
end
