-- A suggestion can point at a core memory: the goal that accepting it made
-- (phase 2), and later the candidate a "confirm" suggestion asks about (phase 3).
-- Without this, undoing an accepted goal could not find what it had made.
ALTER TABLE suggestions ADD COLUMN core_memory_id bigint REFERENCES core_memories(id);
