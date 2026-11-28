# Journal content never goes to the logs, alongside the usual secrets.
Rails.application.config.filter_parameters += [
  :passw, :email, :secret, :token, :_key, :crypt, :salt, :certificate, :otp, :ssn, :cvv, :cvc,
  :text, :body, :q, :recovery
]
