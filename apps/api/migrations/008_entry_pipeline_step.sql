-- How far the entry's current chain has got: the number of its steps done.
-- A chain's steps are normalize for each input, segment for each input, then
-- extract, resolve, connect and propose. A job runs only when its step is the
-- next one, so a job the queue hands out twice (a redelivery after a crash, a
-- retry while the first attempt still finished) does its work once and the
-- chain never splits in two. Reset to 0 with each new chain.
ALTER TABLE entries ADD COLUMN pipeline_step integer NOT NULL DEFAULT 0;
