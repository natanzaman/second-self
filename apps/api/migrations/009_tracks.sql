-- Tracks: things the owner keeps track of over time. One of four shapes:
--   daily   kept when marked kept, or, with a daily count, when the day's amount reaches target_per_day
--   avoid   every day from started_on is kept unless marked slipped
--   weekly  on set ISO weekdays (days_of_week, 1 = Monday) or times_per_week, exactly one
--   goal    an optional target_date and target_value; its steps are tasks with track_id
-- A track is archived, never deleted. Groups are labels; deleting one ungroups its tracks.

CREATE TABLE track_groups (
  id bigserial PRIMARY KEY,
  name text NOT NULL CHECK (btrim(name) <> ''),
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tracks (
  id bigserial PRIMARY KEY,
  kind character varying NOT NULL CHECK (kind IN ('daily', 'avoid', 'weekly', 'goal')),
  title text NOT NULL CHECK (btrim(title) <> ''),
  group_id bigint REFERENCES track_groups(id) ON DELETE SET NULL,
  notes text,
  started_on date NOT NULL,
  status character varying NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'done', 'archived')),
  nudge_time character varying CHECK (nudge_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),   -- "HH:MM", local to the owner; stored only
  target_per_day numeric CHECK (target_per_day > 0),
  unit text,
  days_of_week smallint[] CHECK (days_of_week IS NULL OR (cardinality(days_of_week) BETWEEN 1 AND 7 AND days_of_week <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[])),
  times_per_week smallint CHECK (times_per_week BETWEEN 1 AND 7),
  target_date date,
  target_value numeric CHECK (target_value > 0),
  suggestion_id bigint REFERENCES suggestions(id),   -- the goal suggestion that made it
  core_memory_id bigint REFERENCES core_memories(id),
  status_before_undo character varying,              -- the status a goal track had when undoing its goal archived it
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tracks_shape CHECK (
    CASE kind
      WHEN 'daily' THEN days_of_week IS NULL AND times_per_week IS NULL AND target_date IS NULL AND target_value IS NULL
      WHEN 'avoid' THEN days_of_week IS NULL AND times_per_week IS NULL AND target_date IS NULL AND target_value IS NULL AND target_per_day IS NULL
      WHEN 'weekly' THEN (days_of_week IS NULL) <> (times_per_week IS NULL) AND target_date IS NULL AND target_value IS NULL
      WHEN 'goal' THEN days_of_week IS NULL AND times_per_week IS NULL AND target_per_day IS NULL
    END
  ),
  CONSTRAINT tracks_unit CHECK (unit IS NULL OR target_per_day IS NOT NULL OR target_value IS NOT NULL)
);
CREATE INDEX index_tracks_on_status ON tracks (status);
CREATE INDEX index_tracks_on_group_id ON tracks (group_id);
-- Undoing a goal and accepting it again brings back the same track.
CREATE UNIQUE INDEX index_tracks_on_suggestion_id ON tracks (suggestion_id) WHERE suggestion_id IS NOT NULL;

CREATE TABLE track_days (
  id bigserial PRIMARY KEY,
  track_id bigint NOT NULL REFERENCES tracks(id),
  day date NOT NULL,
  state character varying CHECK (state IN ('kept', 'slipped')),
  amount numeric CHECK (amount >= 0),
  note text,
  source character varying NOT NULL DEFAULT 'you' CHECK (source IN ('you', 'entry')),
  moment_id bigint REFERENCES moments(id),            -- the passage that said so, when an entry marked it (later)
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT track_days_mark CHECK (state IS NOT NULL OR amount IS NOT NULL OR note IS NOT NULL),
  CONSTRAINT track_days_one_per_day UNIQUE (track_id, day)
);

-- A goal's steps are ordinary tasks.
ALTER TABLE tasks ADD COLUMN track_id bigint REFERENCES tracks(id);
CREATE INDEX index_tasks_on_track_id ON tasks (track_id) WHERE track_id IS NOT NULL;
