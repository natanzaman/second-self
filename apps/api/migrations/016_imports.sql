-- Bringing in an old journal (a Day One or Apple Journal export).

-- How far models may read an entry. full: everything, as always. off: imported,
-- and no model reads what came with it. quiet: imported, then read on request,
-- but never the source of a suggestion.
ALTER TABLE entries ADD COLUMN ai_mode text NOT NULL DEFAULT 'full' CONSTRAINT entries_ai_mode CHECK (ai_mode IN ('full', 'off', 'quiet'));

-- files.role gains two values (it has no check): display, a JPEG made from a
-- picture a browser cannot show, and import_zip, an export's own zip, which has
-- no asset and goes once its entries are saved.

CREATE TABLE imports (
  id bigserial PRIMARY KEY,
  source text CHECK (source IN ('day_one', 'apple_journal')),   -- null until the scan has recognised the export
  filename text NOT NULL,
  file_id bigint REFERENCES files (id) ON DELETE SET NULL,      -- the zip, while it is kept
  status text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'scanning', 'scanned', 'saving', 'saved', 'failed')),
  status_detail text,
  found jsonb,                                                  -- what the scan found (ImportFound)
  undone_at timestamptz,                                        -- the one time undo archived its entries with
  read_state text CHECK (read_state IN ('reading', 'paused', 'done')),
  read_detail text,                                             -- why reading is paused
  read_years jsonb,                                             -- the years asked for in the latest request to read
  read_limit_usd numeric(12,6),
  read_started_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX index_imports_on_file_id ON imports (file_id);

CREATE TABLE import_items (
  id bigserial PRIMARY KEY,
  import_id bigint NOT NULL REFERENCES imports (id) ON DELETE CASCADE,
  position integer NOT NULL,                                    -- its place in the export
  uid text NOT NULL,                                            -- the entry's client_uid
  occurred_on date,
  occurred_at timestamptz,
  body text,
  media jsonb NOT NULL DEFAULT '[]',
  source jsonb,                                                 -- the export's own record of it
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'saved', 'skipped', 'failed')),
  reason text,
  attempts integer NOT NULL DEFAULT 0,
  entry_id bigint REFERENCES entries (id),
  read_status text CHECK (read_status IN ('waiting', 'reading', 'read', 'failed')),
  read_estimate_usd numeric(12,6),
  CONSTRAINT import_items_uid UNIQUE (import_id, uid)
);
CREATE INDEX index_import_items_on_position ON import_items (import_id, position);
CREATE INDEX index_import_items_on_entry_id ON import_items (entry_id);
CREATE INDEX index_import_items_on_read_status ON import_items (import_id, read_status);
