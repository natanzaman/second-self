-- The owner's own say over how an unanswered reminder nudges: how many minutes
-- it waits before notifying again, and how many notifications in a row go
-- unanswered before it becomes a check-in. Empty means the server's defaults
-- (REMINDER_NUDGE_MINUTES, REMINDER_MAX_NUDGES). The app keeps them within
-- 5 to 1440 minutes and 1 to 10 notifications; the checks hold the same here.
ALTER TABLE users ADD COLUMN reminder_nudge_minutes integer CHECK (reminder_nudge_minutes BETWEEN 5 AND 1440);
ALTER TABLE users ADD COLUMN reminder_max_nudges integer CHECK (reminder_max_nudges BETWEEN 1 AND 10);
