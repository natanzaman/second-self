-- Track nudges: a daily or weekly track with a nudge_time is sent a notification
-- at that time, in the owner's zone, on a day it is due and not yet kept.
-- nudged_on is the last of the owner's days a nudge went out for it, so a day
-- gets at most one, however many workers tick.
ALTER TABLE tracks ADD COLUMN nudged_on date;
