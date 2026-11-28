# Serves the built web app's shell for every screen route.
class WebController < ActionController::API
  # Scripts and styles only ever come from this origin. Images, media and uploads
  # may also go to the storage bucket, whose host varies, so those allow https.
  CONTENT_SECURITY_POLICY = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' blob: data: https:",
    "media-src 'self' blob: https:",
    "connect-src 'self' https:",
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'"
  ].join("; ").freeze

  def show
    shell = Rails.public_path.join("index.html")
    if shell.exist?
      response.headers["Cache-Control"] = "no-cache"
      response.headers["Content-Security-Policy"] = CONTENT_SECURITY_POLICY
      response.headers["Referrer-Policy"] = "no-referrer"
      response.headers["Permissions-Policy"] = "camera=(self), microphone=(self), geolocation=()"
      send_file shell, type: "text/html", disposition: "inline"
    else
      render plain: "The web app has not been built. Run bin/build, or use the Vite dev server on :5173.", status: :not_found
    end
  end
end
