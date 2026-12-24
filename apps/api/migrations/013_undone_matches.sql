-- What the owner undid of what an entry ticked or closed by itself (POST
-- /api/entries/:id/changes/undo), so reading the entry again does not do it
-- again. Undoing leaves nothing else behind: the track's day is deleted, or
-- the task or schedule item is open again. day is set for a track only.
CREATE TABLE undone_matches (
  id bigserial PRIMARY KEY,
  entry_id bigint NOT NULL REFERENCES entries(id),
  target character varying NOT NULL CHECK (target IN ('task', 'event', 'track')),
  target_id bigint NOT NULL,
  day date,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT undone_matches_day CHECK ((target = 'track') = (day IS NOT NULL)),
  CONSTRAINT undone_matches_once UNIQUE NULLS NOT DISTINCT (entry_id, target, target_id, day)
);
