-- Nightly backups to a bucket the owner controls (src/backup).
--
-- backup_runs: one row per run. A run is partial when its dump is whole but
-- some files could not be backed up (files_failed); files_skipped counts files
-- whose upload had not fully landed yet. error is short plain text (an error's
-- name, a fixed sentence, and for a partial run the storage keys of the files
-- that failed, which are random ids): never journal text, file bytes or a
-- secret. bytes counts what was uploaded, after encryption.
CREATE TABLE backup_runs (
  id bigserial PRIMARY KEY,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  dump_key text,
  bytes bigint NOT NULL DEFAULT 0,
  files_added integer NOT NULL DEFAULT 0,
  files_failed integer NOT NULL DEFAULT 0,
  files_skipped integer NOT NULL DEFAULT 0,
  dumps_pruned integer NOT NULL DEFAULT 0,
  error text
);
CREATE INDEX index_backup_runs_on_started_at ON backup_runs (started_at DESC);

-- backup_files: the stored files already in a bucket. Files never change, so a
-- row means done, written only after its object is whole in the bucket. Keyed
-- by the bucket's endpoint and name, so pointing backups at another bucket (or
-- the same name at another provider) uploads every file again. Each run first
-- lists the bucket and forgets rows whose object has gone, so those go again.
-- plain_size is the file's own size; encrypted_size what is in the bucket. No
-- foreign key: raw files are never deleted.
CREATE TABLE backup_files (
  endpoint text NOT NULL,
  bucket text NOT NULL,
  file_key text NOT NULL,
  object_key text NOT NULL,
  plain_size bigint NOT NULL,
  encrypted_size bigint NOT NULL,
  run_id bigint REFERENCES backup_runs (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (endpoint, bucket, file_key)
);
