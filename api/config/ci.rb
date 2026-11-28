# Run using bin/ci

CI.run do
  step "Setup", "bin/setup --skip-server"
  step "Tests: API", "bin/rails test"
  step "Web: typecheck and build", "npm --prefix ../web ci && npm --prefix ../web run build"
end
