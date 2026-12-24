-- Track cues: the owner's own words for when they will do it ("after my morning
-- coffee"), or, on an avoid track, what they do instead. Optional, typed by the
-- owner only; a goal has none (the shared shape rules refuse it).
ALTER TABLE tracks ADD COLUMN cue text CHECK (btrim(cue) <> '');
