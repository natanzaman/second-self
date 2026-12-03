-- Only one chain of pipeline jobs works on an entry at a time, and the newest
-- request wins. Each request to process an entry (an upload, a retry, a date
-- change, an added input, a corrected transcript) gives the entry a new chain
-- id; a job whose chain is no longer the entry's stops quietly at its next step.
--
-- pipeline_chain: the id of the chain that may work on the entry, or null once
-- a chain has finished. pipeline_owed: what that chain was asked to do again
-- ({"force": [...], "versions": {...}}), so a newer request that replaces an
-- unfinished chain carries its forced passes forward instead of dropping them.
ALTER TABLE entries ADD COLUMN pipeline_chain uuid;
ALTER TABLE entries ADD COLUMN pipeline_owed jsonb;
