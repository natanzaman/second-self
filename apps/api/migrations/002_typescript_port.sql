-- The move from Rails to the TypeScript backend. Domain tables keep their names
-- and columns. What changes is everything that was Rails' own machinery.

-- 1. Times become timestamptz. Rails stored UTC in "timestamp without time zone".
DO $$
DECLARE
  col record;
BEGIN
  FOR col IN
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name IN ('users', 'rulebooks', 'entries', 'assets', 'pipeline_runs', 'transcripts', 'moments', 'core_memories', 'evidence')
      AND data_type = 'timestamp without time zone'
  LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE timestamptz USING %I AT TIME ZONE ''UTC''', col.table_name, col.column_name, col.column_name);
  END LOOP;

  -- Rails filled these in from the application. The database does it now.
  FOR col IN
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name IN ('users', 'rulebooks', 'entries', 'assets', 'pipeline_runs', 'transcripts', 'moments', 'core_memories', 'evidence')
      AND column_name IN ('created_at', 'updated_at')
  LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN %I SET DEFAULT now()', col.table_name, col.column_name);
  END LOOP;
END $$;

-- 2. Files. Active Storage kept a blob table and a polymorphic attachment table.
--    One table says the same thing: this stored object is that input's original
--    file, or the seekable audio copy made from it. Every storage key is kept,
--    so the bytes already in storage are found exactly where they are.
CREATE TABLE files (
  id bigserial PRIMARY KEY,
  asset_id bigint REFERENCES assets(id),          -- null until the upload is attached to an input
  role character varying NOT NULL DEFAULT 'original',  -- original | audio_track
  key character varying NOT NULL,
  filename character varying NOT NULL,
  content_type character varying,
  byte_size bigint NOT NULL,
  checksum character varying,                     -- base64 MD5, when known
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX index_files_on_key ON files (key);
CREATE UNIQUE INDEX index_files_on_asset_id_and_role ON files (asset_id, role);

DO $$
BEGIN
  IF to_regclass('active_storage_blobs') IS NOT NULL THEN
    INSERT INTO files (asset_id, role, key, filename, content_type, byte_size, checksum, created_at)
    SELECT a.record_id,
           CASE a.name WHEN 'audio_track' THEN 'audio_track' ELSE 'original' END,
           b.key, b.filename, b.content_type, b.byte_size, b.checksum, b.created_at AT TIME ZONE 'UTC'
    FROM active_storage_blobs b
    LEFT JOIN active_storage_attachments a
      ON a.blob_id = b.id AND a.record_type = 'Asset' AND a.name IN ('file', 'audio_track')
    ORDER BY b.id;

    DROP TABLE IF EXISTS active_storage_variant_records;
    DROP TABLE active_storage_attachments;
    DROP TABLE active_storage_blobs;
  END IF;
END $$;

-- 3. The job queue is pg-boss now, in its own schema. Solid Queue's tables and
--    Rails' bookkeeping go.
DO $$
DECLARE
  tbl record;
BEGIN
  FOR tbl IN
    SELECT tablename FROM pg_tables
    WHERE schemaname = current_schema() AND tablename LIKE 'solid\_queue\_%'
  LOOP
    EXECUTE format('DROP TABLE %I CASCADE', tbl.tablename);
  END LOOP;
END $$;
DROP TABLE IF EXISTS schema_migrations;
DROP TABLE IF EXISTS ar_internal_metadata;

-- 4. Sessions. The web app holds one in an httpOnly cookie, the iPhone app as a
--    bearer token in the keychain. Only a hash of the token is stored.
CREATE TABLE sessions (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind character varying NOT NULL,                -- cookie | token
  token_digest character varying NOT NULL,
  csrf_secret character varying NOT NULL,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX index_sessions_on_token_digest ON sessions (token_digest);
CREATE INDEX index_sessions_on_user_id ON sessions (user_id);

-- 5. Devices registered for native push. Nothing is sent in phase 1.
CREATE TABLE devices (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform character varying NOT NULL,            -- ios | android | web
  push_token text NOT NULL,
  name character varying,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX index_devices_on_push_token ON devices (push_token);

-- 6. Raw is sacred, and the database now says so itself. Rails enforced these
--    two rules in its models; a trigger holds whatever code is talking to it.
CREATE FUNCTION raw_is_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'assets' THEN
    IF NEW.body IS DISTINCT FROM OLD.body OR NEW.kind IS DISTINCT FROM OLD.kind THEN
      RAISE EXCEPTION 'A raw input cannot change once saved' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF TG_TABLE_NAME = 'transcripts' THEN
    IF NEW.text IS DISTINCT FROM OLD.text OR NEW.source IS DISTINCT FROM OLD.source
       OR NEW.version IS DISTINCT FROM OLD.version OR NEW.asset_id IS DISTINCT FROM OLD.asset_id THEN
      RAISE EXCEPTION 'A transcript version cannot change once saved' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER assets_raw_is_immutable BEFORE UPDATE ON assets FOR EACH ROW EXECUTE FUNCTION raw_is_immutable();
CREATE TRIGGER transcripts_are_immutable BEFORE UPDATE ON transcripts FOR EACH ROW EXECUTE FUNCTION raw_is_immutable();
