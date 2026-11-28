# This file is auto-generated from the current state of the database. Instead
# of editing this file, please use the migrations feature of Active Record to
# incrementally modify your database, and then regenerate this schema definition.
#
# This file is the source Rails uses to define your schema when running `bin/rails
# db:schema:load`. When creating a new database, `bin/rails db:schema:load` tends to
# be faster and is potentially less error prone than running all of your
# migrations from scratch. Old migrations may fail to apply correctly if those
# migrations use external dependencies or application code.
#
# It's strongly recommended that you check this file into your version control system.

ActiveRecord::Schema[8.1].define(version: 2026_11_28_072733) do
  # These are extensions that must be enabled in order to support this database
  enable_extension "pg_catalog.plpgsql"
  enable_extension "vector"

  create_table "active_storage_attachments", force: :cascade do |t|
    t.string "name", null: false
    t.string "record_type", null: false
    t.bigint "record_id", null: false
    t.bigint "blob_id", null: false
    t.datetime "created_at", null: false
    t.index ["blob_id"], name: "index_active_storage_attachments_on_blob_id"
    t.index ["record_type", "record_id", "name", "blob_id"], name: "index_active_storage_attachments_uniqueness", unique: true
  end

  create_table "active_storage_blobs", force: :cascade do |t|
    t.string "key", null: false
    t.string "filename", null: false
    t.string "content_type"
    t.text "metadata"
    t.string "service_name", null: false
    t.bigint "byte_size", null: false
    t.string "checksum"
    t.datetime "created_at", null: false
    t.index ["key"], name: "index_active_storage_blobs_on_key", unique: true
  end

  create_table "active_storage_variant_records", force: :cascade do |t|
    t.bigint "blob_id", null: false
    t.string "variation_digest", null: false
    t.index ["blob_id", "variation_digest"], name: "index_active_storage_variant_records_uniqueness", unique: true
  end

  create_table "assets", force: :cascade do |t|
    t.bigint "entry_id", null: false
    t.string "kind", null: false
    t.string "role", default: "original", null: false
    t.integer "position", default: 0, null: false
    t.text "body"
    t.integer "duration_ms"
    t.datetime "captured_at"
    t.string "status", default: "stored", null: false
    t.text "status_detail"
    t.string "client_uid"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["client_uid"], name: "index_assets_on_client_uid", unique: true
    t.index ["entry_id", "position"], name: "index_assets_on_entry_id_and_position"
    t.index ["entry_id"], name: "index_assets_on_entry_id"
  end

  create_table "core_memories", force: :cascade do |t|
    t.text "statement", null: false
    t.string "kind", null: false
    t.integer "level", default: 1, null: false
    t.text "level_reason"
    t.string "rule_version"
    t.string "life_cycle", default: "candidate", null: false
    t.string "verdict"
    t.date "first_seen_on"
    t.date "last_seen_on"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
  end

  create_table "entries", force: :cascade do |t|
    t.string "kind", null: false
    t.string "origin", default: "live", null: false
    t.date "occurred_on", null: false
    t.datetime "occurred_at"
    t.string "status", default: "saved", null: false
    t.text "status_detail"
    t.text "preview"
    t.string "client_uid"
    t.datetime "processed_at"
    t.datetime "archived_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["archived_at"], name: "index_entries_on_archived_at"
    t.index ["client_uid"], name: "index_entries_on_client_uid", unique: true
    t.index ["occurred_on", "id"], name: "index_entries_on_occurred_on_and_id", order: :desc
  end

  create_table "evidence", force: :cascade do |t|
    t.bigint "core_memory_id", null: false
    t.bigint "moment_id", null: false
    t.string "stance", default: "supports", null: false
    t.text "quote", null: false
    t.text "note"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["core_memory_id"], name: "index_evidence_on_core_memory_id"
    t.index ["moment_id"], name: "index_evidence_on_moment_id"
  end

  create_table "moments", force: :cascade do |t|
    t.bigint "entry_id", null: false
    t.bigint "asset_id", null: false
    t.bigint "transcript_id", null: false
    t.bigint "pipeline_run_id"
    t.integer "position", null: false
    t.integer "start_char", null: false
    t.integer "end_char", null: false
    t.integer "start_ms"
    t.integer "end_ms"
    t.text "text", null: false
    t.string "label"
    t.vector "embedding"
    t.string "embedding_model"
    t.boolean "active", default: true, null: false
    t.datetime "superseded_at"
    t.virtual "tsv", type: :tsvector, as: "to_tsvector('english'::regconfig, COALESCE(text, ''::text))", stored: true
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["asset_id"], name: "index_moments_on_asset_id"
    t.index ["embedding_model"], name: "index_moments_on_embedding_model"
    t.index ["entry_id", "active", "position"], name: "index_moments_on_entry_id_and_active_and_position"
    t.index ["entry_id"], name: "index_moments_on_entry_id"
    t.index ["pipeline_run_id"], name: "index_moments_on_pipeline_run_id"
    t.index ["transcript_id"], name: "index_moments_on_transcript_id"
    t.index ["tsv"], name: "index_moments_on_tsv", using: :gin
  end

  create_table "pipeline_runs", force: :cascade do |t|
    t.bigint "entry_id", null: false
    t.bigint "asset_id"
    t.bigint "rulebook_id"
    t.string "pass", null: false
    t.string "rule_version", null: false
    t.string "trigger", default: "upload", null: false
    t.string "status", default: "running", null: false
    t.string "provider"
    t.string "model"
    t.jsonb "input", default: {}, null: false
    t.jsonb "output", default: {}, null: false
    t.jsonb "usage", default: {}, null: false
    t.decimal "cost_usd", precision: 12, scale: 6
    t.text "error"
    t.datetime "started_at"
    t.datetime "finished_at"
    t.integer "duration_ms"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["asset_id"], name: "index_pipeline_runs_on_asset_id"
    t.index ["entry_id", "pass", "created_at"], name: "index_pipeline_runs_on_entry_id_and_pass_and_created_at"
    t.index ["entry_id"], name: "index_pipeline_runs_on_entry_id"
    t.index ["rulebook_id"], name: "index_pipeline_runs_on_rulebook_id"
  end

  create_table "rulebooks", force: :cascade do |t|
    t.string "pass", null: false
    t.integer "version", null: false
    t.text "instructions", null: false
    t.jsonb "params", default: {}, null: false
    t.text "notes"
    t.string "checksum", null: false
    t.boolean "active", default: false, null: false
    t.datetime "created_at", null: false
    t.index ["pass", "version"], name: "index_rulebooks_on_pass_and_version", unique: true
    t.index ["pass"], name: "index_rulebooks_one_active_per_pass", unique: true, where: "active"
  end

  create_table "solid_queue_batch_executions", force: :cascade do |t|
    t.bigint "job_id", null: false
    t.bigint "batch_id", null: false
    t.datetime "created_at", null: false
    t.index ["batch_id"], name: "index_solid_queue_batch_executions_on_batch_id"
    t.index ["job_id"], name: "index_solid_queue_batch_executions_on_job_id", unique: true
  end

  create_table "solid_queue_batches", force: :cascade do |t|
    t.string "active_job_batch_id"
    t.string "description"
    t.text "on_finish"
    t.text "on_success"
    t.text "on_failure"
    t.text "metadata"
    t.integer "total_jobs", default: 0, null: false
    t.integer "completed_jobs", default: 0, null: false
    t.integer "failed_jobs", default: 0, null: false
    t.datetime "enqueued_at"
    t.datetime "finished_at"
    t.datetime "failed_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["active_job_batch_id"], name: "index_solid_queue_batches_on_active_job_batch_id", unique: true
    t.index ["finished_at"], name: "index_solid_queue_batches_on_finished_at"
  end

  create_table "solid_queue_blocked_executions", force: :cascade do |t|
    t.bigint "job_id", null: false
    t.string "queue_name", null: false
    t.integer "priority", default: 0, null: false
    t.string "concurrency_key", null: false
    t.datetime "expires_at", null: false
    t.datetime "created_at", null: false
    t.index ["concurrency_key", "priority", "job_id"], name: "index_solid_queue_blocked_executions_for_release"
    t.index ["expires_at", "concurrency_key"], name: "index_solid_queue_blocked_executions_for_maintenance"
    t.index ["job_id"], name: "index_solid_queue_blocked_executions_on_job_id", unique: true
  end

  create_table "solid_queue_claimed_executions", force: :cascade do |t|
    t.bigint "job_id", null: false
    t.bigint "process_id"
    t.datetime "created_at", null: false
    t.index ["job_id"], name: "index_solid_queue_claimed_executions_on_job_id", unique: true
    t.index ["process_id", "job_id"], name: "index_solid_queue_claimed_executions_on_process_id_and_job_id"
  end

  create_table "solid_queue_failed_executions", force: :cascade do |t|
    t.bigint "job_id", null: false
    t.text "error"
    t.datetime "created_at", null: false
    t.index ["job_id"], name: "index_solid_queue_failed_executions_on_job_id", unique: true
  end

  create_table "solid_queue_jobs", force: :cascade do |t|
    t.string "queue_name", null: false
    t.string "class_name", null: false
    t.text "arguments"
    t.integer "priority", default: 0, null: false
    t.string "active_job_id"
    t.datetime "scheduled_at"
    t.datetime "finished_at"
    t.string "concurrency_key"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.bigint "batch_id"
    t.index ["active_job_id"], name: "index_solid_queue_jobs_on_active_job_id"
    t.index ["batch_id"], name: "index_solid_queue_jobs_on_batch_id"
    t.index ["class_name"], name: "index_solid_queue_jobs_on_class_name"
    t.index ["finished_at"], name: "index_solid_queue_jobs_on_finished_at"
    t.index ["queue_name", "finished_at"], name: "index_solid_queue_jobs_for_filtering"
    t.index ["scheduled_at", "finished_at"], name: "index_solid_queue_jobs_for_alerting"
  end

  create_table "solid_queue_pauses", force: :cascade do |t|
    t.string "queue_name", null: false
    t.datetime "created_at", null: false
    t.index ["queue_name"], name: "index_solid_queue_pauses_on_queue_name", unique: true
  end

  create_table "solid_queue_processes", force: :cascade do |t|
    t.string "kind", null: false
    t.datetime "last_heartbeat_at", null: false
    t.bigint "supervisor_id"
    t.integer "pid", null: false
    t.string "hostname"
    t.text "metadata"
    t.datetime "created_at", null: false
    t.string "name", null: false
    t.index ["last_heartbeat_at"], name: "index_solid_queue_processes_on_last_heartbeat_at"
    t.index ["name", "supervisor_id"], name: "index_solid_queue_processes_on_name_and_supervisor_id", unique: true
    t.index ["supervisor_id"], name: "index_solid_queue_processes_on_supervisor_id"
  end

  create_table "solid_queue_ready_executions", force: :cascade do |t|
    t.bigint "job_id", null: false
    t.string "queue_name", null: false
    t.integer "priority", default: 0, null: false
    t.datetime "created_at", null: false
    t.index ["job_id"], name: "index_solid_queue_ready_executions_on_job_id", unique: true
    t.index ["priority", "job_id"], name: "index_solid_queue_poll_all"
    t.index ["queue_name", "priority", "job_id"], name: "index_solid_queue_poll_by_queue"
  end

  create_table "solid_queue_recurring_executions", force: :cascade do |t|
    t.bigint "job_id", null: false
    t.string "task_key", null: false
    t.datetime "run_at", null: false
    t.datetime "created_at", null: false
    t.index ["job_id"], name: "index_solid_queue_recurring_executions_on_job_id", unique: true
    t.index ["task_key", "run_at"], name: "index_solid_queue_recurring_executions_on_task_key_and_run_at", unique: true
  end

  create_table "solid_queue_recurring_tasks", force: :cascade do |t|
    t.string "key", null: false
    t.string "schedule", null: false
    t.string "command", limit: 2048
    t.string "class_name"
    t.text "arguments"
    t.string "queue_name"
    t.integer "priority", default: 0
    t.boolean "static", default: true, null: false
    t.text "description"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["key"], name: "index_solid_queue_recurring_tasks_on_key", unique: true
    t.index ["static"], name: "index_solid_queue_recurring_tasks_on_static"
  end

  create_table "solid_queue_scheduled_executions", force: :cascade do |t|
    t.bigint "job_id", null: false
    t.string "queue_name", null: false
    t.integer "priority", default: 0, null: false
    t.datetime "scheduled_at", null: false
    t.datetime "created_at", null: false
    t.index ["job_id"], name: "index_solid_queue_scheduled_executions_on_job_id", unique: true
    t.index ["scheduled_at", "priority", "job_id"], name: "index_solid_queue_dispatch_all"
  end

  create_table "solid_queue_semaphores", force: :cascade do |t|
    t.string "key", null: false
    t.integer "value", default: 1, null: false
    t.datetime "expires_at", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["expires_at"], name: "index_solid_queue_semaphores_on_expires_at"
    t.index ["key", "value"], name: "index_solid_queue_semaphores_on_key_and_value"
    t.index ["key"], name: "index_solid_queue_semaphores_on_key", unique: true
  end

  create_table "transcripts", force: :cascade do |t|
    t.bigint "entry_id", null: false
    t.bigint "asset_id", null: false
    t.integer "version", null: false
    t.string "source", null: false
    t.text "text", null: false
    t.jsonb "segments", default: [], null: false
    t.jsonb "uncertain", default: [], null: false
    t.datetime "uncertain_reviewed_at"
    t.string "language"
    t.bigint "pipeline_run_id"
    t.boolean "current", default: true, null: false
    t.datetime "created_at", null: false
    t.index ["asset_id", "version"], name: "index_transcripts_on_asset_id_and_version", unique: true
    t.index ["asset_id"], name: "index_transcripts_on_asset_id"
    t.index ["asset_id"], name: "index_transcripts_one_current_per_asset", unique: true, where: "current"
    t.index ["entry_id"], name: "index_transcripts_on_entry_id"
  end

  create_table "users", force: :cascade do |t|
    t.string "email", null: false
    t.string "password_digest", null: false
    t.text "otp_secret"
    t.datetime "otp_confirmed_at"
    t.bigint "otp_last_used_step"
    t.jsonb "recovery_code_digests", default: [], null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index "lower((email)::text)", name: "index_users_on_lower_email", unique: true
  end

  add_foreign_key "active_storage_attachments", "active_storage_blobs", column: "blob_id"
  add_foreign_key "active_storage_variant_records", "active_storage_blobs", column: "blob_id"
  add_foreign_key "assets", "entries"
  add_foreign_key "evidence", "core_memories"
  add_foreign_key "evidence", "moments"
  add_foreign_key "moments", "assets"
  add_foreign_key "moments", "entries"
  add_foreign_key "moments", "pipeline_runs"
  add_foreign_key "moments", "transcripts"
  add_foreign_key "pipeline_runs", "assets"
  add_foreign_key "pipeline_runs", "entries"
  add_foreign_key "pipeline_runs", "rulebooks"
  add_foreign_key "solid_queue_batch_executions", "solid_queue_batches", column: "batch_id", on_delete: :cascade
  add_foreign_key "solid_queue_batch_executions", "solid_queue_jobs", column: "job_id", on_delete: :cascade
  add_foreign_key "solid_queue_blocked_executions", "solid_queue_jobs", column: "job_id", on_delete: :cascade
  add_foreign_key "solid_queue_claimed_executions", "solid_queue_jobs", column: "job_id", on_delete: :cascade
  add_foreign_key "solid_queue_failed_executions", "solid_queue_jobs", column: "job_id", on_delete: :cascade
  add_foreign_key "solid_queue_ready_executions", "solid_queue_jobs", column: "job_id", on_delete: :cascade
  add_foreign_key "solid_queue_recurring_executions", "solid_queue_jobs", column: "job_id", on_delete: :cascade
  add_foreign_key "solid_queue_scheduled_executions", "solid_queue_jobs", column: "job_id", on_delete: :cascade
  add_foreign_key "transcripts", "assets"
  add_foreign_key "transcripts", "entries"
  add_foreign_key "transcripts", "pipeline_runs"
end
