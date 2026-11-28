threads_count = ENV.fetch("RAILS_MAX_THREADS", 3)
threads threads_count, threads_count
port ENV.fetch("PORT", 3000)
plugin :tmp_restart

# The job queue runs inside the web process unless JOBS_IN_PUMA=false, in which
# case run `bin/jobs` separately. One process is the simplest thing to host.
plugin :solid_queue unless ENV["JOBS_IN_PUMA"] == "false"

pidfile ENV["PIDFILE"] if ENV["PIDFILE"]
