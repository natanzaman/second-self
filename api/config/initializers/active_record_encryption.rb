# Keys for encrypted columns (the TOTP secret). In production they come from the
# environment; in development and test they are derived from the app's secret.
Rails.application.config.to_prepare do
  generator = Rails.application.key_generator
  derive = ->(label) { generator.generate_key("second-self/ar-encryption/#{label}", 32).unpack1("H*") }

  ActiveRecord::Encryption.configure(
    primary_key: ENV.fetch("AR_ENCRYPTION_PRIMARY_KEY") { derive.("primary") },
    deterministic_key: ENV.fetch("AR_ENCRYPTION_DETERMINISTIC_KEY") { derive.("deterministic") },
    key_derivation_salt: ENV.fetch("AR_ENCRYPTION_KEY_DERIVATION_SALT") { derive.("salt") }
  )
end
