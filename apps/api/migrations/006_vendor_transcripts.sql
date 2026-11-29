-- Transcripts a speech service holds for the app until the app deletes them
-- (AssemblyAI keeps each transcript, and the audio uploaded for it, until it is
-- deleted or expires). A row is written the moment the service returns the
-- transcript's id, so a retry of the same input resumes that transcript rather
-- than uploading the recording again, and a clean-up job deletes what a job
-- could not. The row goes once the service confirms the transcript is gone.
--
-- state: 'pending' while the input's job may still pick it up; 'delete' once a
-- delete was tried and failed. attempts counts deletes tried; last_status is
-- the HTTP status (or error name) of the last one. part numbers the chunks of an
-- input sent in pieces (0 for a whole recording). The link to the uploaded
-- audio is never stored.
CREATE TABLE vendor_transcripts (
  id bigserial PRIMARY KEY,
  provider text NOT NULL,
  external_id text NOT NULL,
  asset_id bigint REFERENCES assets (id) ON DELETE SET NULL,
  part integer NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'delete')),
  attempts integer NOT NULL DEFAULT 0,
  last_status text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, external_id)
);
CREATE INDEX index_vendor_transcripts_on_asset ON vendor_transcripts (asset_id, provider, part) WHERE state = 'pending';
