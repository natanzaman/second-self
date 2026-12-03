-- Track nudges: a daily or weekly track with a nudge_time is sent a notification
-- at that time, in the owner's zone, on a day it is due and not yet kept.
-- nudged_on is the last of the owner's days a nudge went out for it, so a day
-- gets at most one, however many workers tick. nudge_set_at is when the nudge
-- time was set (the track made with one, or the time changed): a day's nudge
-- whose time came before that is not sent, so a time set to one just past
-- waits for the next due day.
ALTER TABLE tracks ADD COLUMN nudged_on date;
ALTER TABLE tracks ADD COLUMN nudge_set_at timestamptz;
