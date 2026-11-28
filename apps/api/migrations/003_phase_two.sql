-- Phase 2: basic extraction and actions.
--
-- Extraction turns moments into people, places, projects and interests
-- (entities), each appearance with its quote (mentions), plus the events,
-- accomplishments, intentions and self-descriptions found in a moment
-- (extracted_items). Intentions become suggestions; what you accept becomes a
-- task, a schedule item or a reminder. Nothing here is ever deleted: derived
-- rows are superseded, entities are merged or archived, tasks are dropped.

ALTER TABLE users ADD COLUMN time_zone character varying NOT NULL DEFAULT 'UTC';   -- IANA name, set by the client

-- A person, place, project or interest, with aliases and a summary sheet.
CREATE TABLE entities (
  id bigserial PRIMARY KEY,
  kind character varying NOT NULL,                 -- person | place | project | interest
  name character varying NOT NULL,
  aliases jsonb NOT NULL DEFAULT '[]'::jsonb,      -- other words used for the same thing: ["my sister", "Dani"]
  relation character varying,                      -- who a person is to you: "sister", "landlord"
  summary text,                                    -- the sheet, rebuilt from mentions
  summary_rule_version character varying,
  first_seen_on date,
  last_seen_on date,
  mention_count integer NOT NULL DEFAULT 0,
  entry_count integer NOT NULL DEFAULT 0,
  merged_into_id bigint REFERENCES entities(id),   -- a merged entity points at the one that survives
  archived_at timestamptz,
  user_edited_at timestamptz,                      -- your own name, aliases and relation outrank the machine's
  embedding vector,
  embedding_model character varying,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX index_entities_on_kind_and_lower_name ON entities (kind, lower(name));
CREATE INDEX index_entities_on_merged_into_id ON entities (merged_into_id);

-- One appearance of an entity, with the quote.
CREATE TABLE mentions (
  id bigserial PRIMARY KEY,
  entity_id bigint NOT NULL REFERENCES entities(id),
  moment_id bigint NOT NULL REFERENCES moments(id),
  entry_id bigint NOT NULL REFERENCES entries(id),
  pipeline_run_id bigint REFERENCES pipeline_runs(id),
  surface character varying NOT NULL,              -- the words used: "my sister"
  quote text NOT NULL,                             -- the exact passage it came from
  start_char integer,                              -- where the surface sits in the moment's text, when found
  end_char integer,
  active boolean NOT NULL DEFAULT true,            -- superseded mentions are kept, not deleted
  superseded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX index_mentions_on_entity_id_and_active ON mentions (entity_id, active);
CREATE INDEX index_mentions_on_moment_id ON mentions (moment_id);
CREATE INDEX index_mentions_on_entry_id ON mentions (entry_id);

-- What else a moment holds: an event, an accomplishment, an intention, or how
-- you describe yourself. Every item carries the exact quote it came from.
CREATE TABLE extracted_items (
  id bigserial PRIMARY KEY,
  moment_id bigint NOT NULL REFERENCES moments(id),
  entry_id bigint NOT NULL REFERENCES entries(id),
  pipeline_run_id bigint REFERENCES pipeline_runs(id),
  kind character varying NOT NULL,                 -- event | accomplishment | intention | self_description
  text text NOT NULL,                              -- a plain restatement, in your terms
  quote text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,      -- kind-specific: when, with whom, strength of intent...
  active boolean NOT NULL DEFAULT true,
  superseded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX index_extracted_items_on_moment_id ON extracted_items (moment_id);
CREATE INDEX index_extracted_items_on_entry_id_and_kind ON extracted_items (entry_id, kind) WHERE active;

-- A connection between any two entities or core memories, with a strength.
-- Stored once per pair, lower end first.
CREATE TABLE links (
  id bigserial PRIMARY KEY,
  a_type character varying NOT NULL,               -- entity | core_memory
  a_id bigint NOT NULL,
  b_type character varying NOT NULL,
  b_id bigint NOT NULL,
  strength real NOT NULL DEFAULT 0,
  together_count integer NOT NULL DEFAULT 0,       -- moments that mention both
  last_seen_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX index_links_on_both_ends ON links (a_type, a_id, b_type, b_id);
CREATE INDEX index_links_on_b ON links (b_type, b_id);

-- Phase 3 table, present now beside core_memories and evidence.
CREATE TABLE level_changes (
  id bigserial PRIMARY KEY,
  core_memory_id bigint NOT NULL REFERENCES core_memories(id),
  old_level integer,
  new_level integer NOT NULL,
  reason text NOT NULL,
  rule_version character varying NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX index_level_changes_on_core_memory_id ON level_changes (core_memory_id);

-- A proposed task, reminder, schedule item or question, and what you decided.
-- Every decision is kept against the rule version that produced the suggestion.
CREATE TABLE suggestions (
  id bigserial PRIMARY KEY,
  kind character varying NOT NULL,                 -- task | goal | reminder | schedule_block | check_in | question
  status character varying NOT NULL DEFAULT 'pending',  -- pending | accepted | dismissed | withdrawn
  title text NOT NULL,
  quote text,                                      -- the words that triggered it
  moment_id bigint REFERENCES moments(id),
  entry_id bigint REFERENCES entries(id),
  extracted_item_id bigint REFERENCES extracted_items(id),
  entity_id bigint REFERENCES entities(id),        -- the subject of a question
  proposal jsonb NOT NULL DEFAULT '{}'::jsonb,     -- what was proposed (see SuggestionProposal in packages/shared)
  decision jsonb,                                  -- what you changed on accepting, or your answer
  edited boolean NOT NULL DEFAULT false,           -- accepted with changes
  pipeline_run_id bigint REFERENCES pipeline_runs(id),
  rule_version character varying NOT NULL,         -- e.g. "propose@1"
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX index_suggestions_on_status_and_created_at ON suggestions (status, created_at);
CREATE INDEX index_suggestions_on_entry_id ON suggestions (entry_id);
CREATE INDEX index_suggestions_on_moment_id ON suggestions (moment_id);

-- The things you accepted or created yourself.
CREATE TABLE tasks (
  id bigserial PRIMARY KEY,
  title text NOT NULL,
  notes text,
  due_on date,
  status character varying NOT NULL DEFAULT 'open',    -- open | done | dropped
  done_at timestamptz,
  done_source character varying,                       -- you | journal
  done_moment_id bigint REFERENCES moments(id),        -- the passage where you said it was done
  suggestion_id bigint REFERENCES suggestions(id),
  core_memory_id bigint REFERENCES core_memories(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX index_tasks_on_status_and_due_on ON tasks (status, due_on);

CREATE TABLE events (
  id bigserial PRIMARY KEY,
  title text NOT NULL,
  date date NOT NULL,
  start_time character varying CHECK (start_time ~ '^[0-2][0-9]:[0-5][0-9]$'),   -- "HH:MM", local to you
  end_time character varying CHECK (end_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  part_of_day character varying,                       -- morning | afternoon | evening, when no time was given
  status character varying NOT NULL DEFAULT 'planned', -- planned | done | skipped
  done_source character varying,                       -- you | journal
  done_moment_id bigint REFERENCES moments(id),
  suggestion_id bigint REFERENCES suggestions(id),
  core_memory_id bigint REFERENCES core_memories(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX index_events_on_date ON events (date);

CREATE TABLE reminders (
  id bigserial PRIMARY KEY,
  title text NOT NULL,
  remind_at timestamptz NOT NULL,
  status character varying NOT NULL DEFAULT 'scheduled',  -- scheduled | sent | acknowledged | cancelled | converted
  sent_count integer NOT NULL DEFAULT 0,               -- nudges sent without an answer
  last_sent_at timestamptz,
  next_nudge_at timestamptz,                           -- when an unanswered reminder nudges again
  acknowledged_at timestamptz,
  task_id bigint REFERENCES tasks(id),
  event_id bigint REFERENCES events(id),
  suggestion_id bigint REFERENCES suggestions(id),
  core_memory_id bigint REFERENCES core_memories(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX index_reminders_on_status_and_remind_at ON reminders (status, remind_at);

-- A check-in grown from a reminder that went unanswered points back at it.
ALTER TABLE suggestions ADD COLUMN reminder_id bigint REFERENCES reminders(id);
