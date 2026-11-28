-- The baseline: the domain schema exactly as the Rails app created it, down to
-- the index and constraint names. Every statement is a no-op on a database that
-- Rails already built, so this both creates a fresh database and adopts an
-- existing one with its data in place.
--
-- The phase 1 schema is already shaped for the memory core: moments, evidence
-- and pipeline_runs exist from day one, so later phases add behaviour, not rewrites.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS users (
  id bigserial PRIMARY KEY,
  email character varying NOT NULL,
  password_digest character varying NOT NULL,
  otp_secret text,
  otp_confirmed_at timestamp(6) without time zone,
  otp_last_used_step bigint,
  recovery_code_digests jsonb DEFAULT '[]'::jsonb NOT NULL,
  created_at timestamp(6) without time zone NOT NULL,
  updated_at timestamp(6) without time zone NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS index_users_on_lower_email ON users (lower((email)::text));

-- Versioned instructions and parameters for each pipeline pass.
CREATE TABLE IF NOT EXISTS rulebooks (
  id bigserial PRIMARY KEY,
  pass character varying NOT NULL,
  version integer NOT NULL,
  instructions text NOT NULL,
  params jsonb DEFAULT '{}'::jsonb NOT NULL,
  notes text,
  checksum character varying NOT NULL,
  active boolean DEFAULT false NOT NULL,
  created_at timestamp(6) without time zone NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS index_rulebooks_on_pass_and_version ON rulebooks (pass, version);
CREATE UNIQUE INDEX IF NOT EXISTS index_rulebooks_one_active_per_pass ON rulebooks (pass) WHERE active;

-- One journal entry, which is one session: started live or imported.
CREATE TABLE IF NOT EXISTS entries (
  id bigserial PRIMARY KEY,
  kind character varying NOT NULL,                              -- text | voice | photo | video (the first input)
  origin character varying DEFAULT 'live' NOT NULL,             -- live | imported
  occurred_on date NOT NULL,                                    -- the date the entry is about
  occurred_at timestamp(6) without time zone,                   -- the moment it was captured, when known
  status character varying DEFAULT 'saved' NOT NULL,            -- saved | processing | ready | failed
  status_detail text,
  preview text,
  client_uid character varying,                                 -- idempotency key from the capture outbox
  processed_at timestamp(6) without time zone,
  archived_at timestamp(6) without time zone,
  created_at timestamp(6) without time zone NOT NULL,           -- the upload date
  updated_at timestamp(6) without time zone NOT NULL
);
CREATE INDEX IF NOT EXISTS index_entries_on_archived_at ON entries (archived_at);
CREATE UNIQUE INDEX IF NOT EXISTS index_entries_on_client_uid ON entries (client_uid);
CREATE INDEX IF NOT EXISTS index_entries_on_occurred_on_and_id ON entries (occurred_on DESC, id DESC);

-- A raw input: typed text, or an audio, image or video file. Never rewritten.
CREATE TABLE IF NOT EXISTS assets (
  id bigserial PRIMARY KEY,
  entry_id bigint NOT NULL,
  kind character varying NOT NULL,                              -- text | audio | image | video
  role character varying DEFAULT 'original' NOT NULL,           -- original | addition
  "position" integer DEFAULT 0 NOT NULL,
  body text,                                                    -- the text exactly as typed (text assets)
  duration_ms integer,
  captured_at timestamp(6) without time zone,
  status character varying DEFAULT 'stored' NOT NULL,           -- stored | processing | transcribed | failed
  status_detail text,
  client_uid character varying,
  created_at timestamp(6) without time zone NOT NULL,
  updated_at timestamp(6) without time zone NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS index_assets_on_client_uid ON assets (client_uid);
CREATE INDEX IF NOT EXISTS index_assets_on_entry_id ON assets (entry_id);
CREATE INDEX IF NOT EXISTS index_assets_on_entry_id_and_position ON assets (entry_id, "position");

-- Each pass on each entry: full input, output, model, cost and rule version.
CREATE TABLE IF NOT EXISTS pipeline_runs (
  id bigserial PRIMARY KEY,
  entry_id bigint NOT NULL,
  asset_id bigint,
  rulebook_id bigint,
  pass character varying NOT NULL,
  rule_version character varying NOT NULL,                      -- e.g. "segment@1"
  trigger character varying DEFAULT 'upload' NOT NULL,          -- upload | addition | correction | rerun
  status character varying DEFAULT 'running' NOT NULL,          -- running | succeeded | failed | skipped
  provider character varying,
  model character varying,
  input jsonb DEFAULT '{}'::jsonb NOT NULL,
  output jsonb DEFAULT '{}'::jsonb NOT NULL,
  usage jsonb DEFAULT '{}'::jsonb NOT NULL,
  cost_usd numeric(12,6),
  error text,
  started_at timestamp(6) without time zone,
  finished_at timestamp(6) without time zone,
  duration_ms integer,
  created_at timestamp(6) without time zone NOT NULL,
  updated_at timestamp(6) without time zone NOT NULL
);
CREATE INDEX IF NOT EXISTS index_pipeline_runs_on_asset_id ON pipeline_runs (asset_id);
CREATE INDEX IF NOT EXISTS index_pipeline_runs_on_entry_id ON pipeline_runs (entry_id);
CREATE INDEX IF NOT EXISTS index_pipeline_runs_on_entry_id_and_pass_and_created_at ON pipeline_runs (entry_id, pass, created_at);
CREATE INDEX IF NOT EXISTS index_pipeline_runs_on_rulebook_id ON pipeline_runs (rulebook_id);

-- Text of one input, versioned: the machine original plus every correction.
CREATE TABLE IF NOT EXISTS transcripts (
  id bigserial PRIMARY KEY,
  entry_id bigint NOT NULL,
  asset_id bigint NOT NULL,
  version integer NOT NULL,
  source character varying NOT NULL,                            -- typed | machine | user
  text text NOT NULL,
  segments jsonb DEFAULT '[]'::jsonb NOT NULL,                  -- [{start_char, end_char, start_ms, end_ms, confidence}]
  uncertain jsonb DEFAULT '[]'::jsonb NOT NULL,                 -- [{start_char, end_char, text, reason, confidence}]
  uncertain_reviewed_at timestamp(6) without time zone,
  language character varying,
  pipeline_run_id bigint,
  current boolean DEFAULT true NOT NULL,
  created_at timestamp(6) without time zone NOT NULL
);
CREATE INDEX IF NOT EXISTS index_transcripts_on_asset_id ON transcripts (asset_id);
CREATE UNIQUE INDEX IF NOT EXISTS index_transcripts_on_asset_id_and_version ON transcripts (asset_id, version);
CREATE INDEX IF NOT EXISTS index_transcripts_on_entry_id ON transcripts (entry_id);
CREATE UNIQUE INDEX IF NOT EXISTS index_transcripts_one_current_per_asset ON transcripts (asset_id) WHERE current;

-- A passage about one thing: the unit everything else points at.
CREATE TABLE IF NOT EXISTS moments (
  id bigserial PRIMARY KEY,
  entry_id bigint NOT NULL,
  asset_id bigint NOT NULL,
  transcript_id bigint NOT NULL,
  pipeline_run_id bigint,
  "position" integer NOT NULL,
  start_char integer NOT NULL,
  end_char integer NOT NULL,
  start_ms integer,
  end_ms integer,
  text text NOT NULL,
  label character varying,
  embedding vector,                                             -- dimension follows the embedding model
  embedding_model character varying,
  active boolean DEFAULT true NOT NULL,                         -- superseded moments are kept, not deleted
  superseded_at timestamp(6) without time zone,
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('english'::regconfig, COALESCE(text, ''::text))) STORED,
  created_at timestamp(6) without time zone NOT NULL,
  updated_at timestamp(6) without time zone NOT NULL
);
CREATE INDEX IF NOT EXISTS index_moments_on_asset_id ON moments (asset_id);
CREATE INDEX IF NOT EXISTS index_moments_on_embedding_model ON moments (embedding_model);
CREATE INDEX IF NOT EXISTS index_moments_on_entry_id ON moments (entry_id);
CREATE INDEX IF NOT EXISTS index_moments_on_entry_id_and_active_and_position ON moments (entry_id, active, "position");
CREATE INDEX IF NOT EXISTS index_moments_on_pipeline_run_id ON moments (pipeline_run_id);
CREATE INDEX IF NOT EXISTS index_moments_on_transcript_id ON moments (transcript_id);
CREATE INDEX IF NOT EXISTS index_moments_on_tsv ON moments USING gin (tsv);

-- Phase 3 tables, present now so evidence can point at phase 1 moments.
CREATE TABLE IF NOT EXISTS core_memories (
  id bigserial PRIMARY KEY,
  statement text NOT NULL,
  kind character varying NOT NULL,
  level integer DEFAULT 1 NOT NULL,
  level_reason text,
  rule_version character varying,
  life_cycle character varying DEFAULT 'candidate' NOT NULL,
  verdict character varying,
  first_seen_on date,
  last_seen_on date,
  created_at timestamp(6) without time zone NOT NULL,
  updated_at timestamp(6) without time zone NOT NULL
);

CREATE TABLE IF NOT EXISTS evidence (
  id bigserial PRIMARY KEY,
  core_memory_id bigint NOT NULL,
  moment_id bigint NOT NULL,
  stance character varying DEFAULT 'supports' NOT NULL,         -- supports | contradicts
  quote text NOT NULL,
  note text,
  created_at timestamp(6) without time zone NOT NULL,
  updated_at timestamp(6) without time zone NOT NULL
);
CREATE INDEX IF NOT EXISTS index_evidence_on_core_memory_id ON evidence (core_memory_id);
CREATE INDEX IF NOT EXISTS index_evidence_on_moment_id ON evidence (moment_id);

-- Foreign keys, under the names Rails gave them.
DO $$
DECLARE
  fk record;
BEGIN
  FOR fk IN
    SELECT * FROM (VALUES
      ('assets',        'fk_rails_46e9a2a766', 'entry_id',        'entries'),
      ('pipeline_runs', 'fk_rails_74449f5e56', 'entry_id',        'entries'),
      ('pipeline_runs', 'fk_rails_437354819b', 'asset_id',        'assets'),
      ('pipeline_runs', 'fk_rails_e0be9f2841', 'rulebook_id',     'rulebooks'),
      ('transcripts',   'fk_rails_7537200455', 'entry_id',        'entries'),
      ('transcripts',   'fk_rails_597987cd06', 'asset_id',        'assets'),
      ('transcripts',   'fk_rails_0b7a893f6d', 'pipeline_run_id', 'pipeline_runs'),
      ('moments',       'fk_rails_e5b579d915', 'entry_id',        'entries'),
      ('moments',       'fk_rails_262235110e', 'asset_id',        'assets'),
      ('moments',       'fk_rails_17400a4d58', 'transcript_id',   'transcripts'),
      ('moments',       'fk_rails_048de18da9', 'pipeline_run_id', 'pipeline_runs'),
      ('evidence',      'fk_rails_90e01d7b65', 'core_memory_id',  'core_memories'),
      ('evidence',      'fk_rails_8229b29686', 'moment_id',       'moments')
    ) AS t(tbl, name, col, ref)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = fk.name AND conrelid = fk.tbl::regclass) THEN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES %I(id)', fk.tbl, fk.name, fk.col, fk.ref);
    END IF;
  END LOOP;
END $$;
