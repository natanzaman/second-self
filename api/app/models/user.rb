# The one person this journal belongs to.
class User < ApplicationRecord
  ISSUER = "Second Self"
  RECOVERY_CODE_COUNT = 8

  has_secure_password
  encrypts :otp_secret

  normalizes :email, with: ->(email) { email.strip.downcase }
  validates :email, presence: true, format: { with: URI::MailTo::EMAIL_REGEXP }
  validates :password, length: { minimum: 12 }, allow_nil: true

  def self.owner
    where.not(otp_confirmed_at: nil).order(:id).first
  end

  def self.find_by_email(email)
    find_by("lower(email) = ?", email.to_s.strip.downcase)
  end

  def second_factor_confirmed?
    otp_confirmed_at.present?
  end

  def start_second_factor!
    update!(otp_secret: ROTP::Base32.random, otp_confirmed_at: nil, otp_last_used_step: nil)
  end

  def provisioning_uri
    totp.provisioning_uri(email)
  end

  # Accepts the current code or the one either side of it, and never the same
  # time step twice, so a code read over a shoulder cannot be replayed.
  def verify_otp(code)
    code = code.to_s.gsub(/\s/, "")
    return false unless otp_secret.present? && code.match?(/\A\d{6}\z/)

    last = otp_last_used_step ? otp_last_used_step * totp.interval : nil
    verified_at = totp.verify(code, drift_behind: 30, drift_ahead: 30, after: last)
    return false unless verified_at

    update!(otp_last_used_step: verified_at / totp.interval)
    true
  end

  # Returns the plain codes once; only their digests are stored.
  def generate_recovery_codes!
    codes = Array.new(RECOVERY_CODE_COUNT) { SecureRandom.alphanumeric(10).downcase.scan(/.{5}/).join("-") }
    update!(recovery_code_digests: codes.map { |code| BCrypt::Password.create(code).to_s })
    codes
  end

  def consume_recovery_code(code)
    code = code.to_s.strip.downcase
    return false if code.blank?

    match = recovery_code_digests.find { |digest| BCrypt::Password.new(digest) == code }
    return false unless match

    update!(recovery_code_digests: recovery_code_digests - [ match ])
    true
  end

  private

  def totp
    ROTP::TOTP.new(otp_secret, issuer: ISSUER)
  end
end
