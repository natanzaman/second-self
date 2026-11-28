-- Rows for phase2-screens.cjs when it runs against the real API: the same
-- small journal the stand-in serves, written as extraction would have written
-- it, so the screens can be checked against the real routes without running a
-- model. For an empty journal that already has its owner.
--
--   psql -d <database> -v today=YYYY-MM-DD -f apps/app/e2e/phase2-seed.sql
--
-- `today` is the browser's own calendar day.

\set ON_ERROR_STOP on
BEGIN;

-- Entries: a morning plan today, an evening entry yesterday, one from three
-- days ago, eight older weekly ones, and one from two days ago.
INSERT INTO entries (id, kind, origin, occurred_on, occurred_at, status, preview, processed_at) VALUES
  (1, 'text', 'live', :'today'::date, now() - interval '5 hours', 'ready', 'Today I want to finish the budget draft in the morning, then lunch with Aviv at one.', now()),
  (2, 'text', 'live', :'today'::date - 1, now() - interval '16 hours', 'ready', 'I should email the landlord about the heating tomorrow. I''ll call my sister at seven tonight. Sent the invoice to the client at last. I really want to learn to sail properly.', now()),
  (3, 'text', 'live', :'today'::date - 3, now() - interval '3 days', 'ready', 'Met Dana Levi from the housing office about the lease.', now()),
  (12, 'text', 'live', :'today'::date - 2, now() - interval '2 days', 'ready', 'Sailing again next summer, maybe in Lisbon. The journal app is coming along.', now());
INSERT INTO entries (id, kind, origin, occurred_on, occurred_at, status, preview, processed_at)
  SELECT 3 + k, 'text', 'live', :'today'::date - 7 * k, now() - (7 * k || ' days')::interval, 'ready',
         'Talked to Dana about the move, part ' || k || '. She thinks I should wait until the spring.', now()
  FROM generate_series(1, 8) AS k;

INSERT INTO assets (id, entry_id, kind, body, status) SELECT id, id, 'text', preview, 'transcribed' FROM entries;
INSERT INTO transcripts (id, entry_id, asset_id, version, source, text) SELECT id, id, id, 1, 'typed', preview FROM entries;
INSERT INTO moments (id, entry_id, asset_id, transcript_id, position, start_char, end_char, text, label)
  SELECT id, id, id, id, 0, 0, length(preview), preview,
         CASE id WHEN 1 THEN 'plan for the day' WHEN 2 THEN 'landlord, sister and the invoice' ELSE NULL END
  FROM entries;

INSERT INTO pipeline_runs (entry_id, pass, rule_version, status, model, started_at, finished_at, duration_ms)
  SELECT 2, pass, pass || '@1', 'succeeded', CASE pass WHEN 'normalize' THEN NULL ELSE 'seeded' END, now(), now(), 420
  FROM unnest(ARRAY['normalize', 'segment', 'extract', 'resolve', 'connect', 'propose']) AS pass;

-- People, a place, a project and an interest, each with at least one live mention.
INSERT INTO entities (id, kind, name, aliases, relation, summary) VALUES
  (1, 'person', 'Dana', '["my sister"]', 'sister', 'Lives in Lisbon since the spring. You talk most Sundays. She is the one you ask before a big decision.'),
  (2, 'person', 'Aviv', '[]', 'friend', 'Coffee near the old port. He thinks you should take the Lisbon job.'),
  (3, 'person', 'Dana Levi', '[]', NULL, NULL),
  (4, 'place', 'Lisbon', '[]', NULL, 'Where Dana lives, and where the job would be.'),
  (5, 'project', 'The journal app', '["the app"]', NULL, NULL),
  (6, 'interest', 'Sailing', '[]', NULL, 'You keep saying you want to learn properly.');

INSERT INTO mentions (entity_id, moment_id, entry_id, surface, quote) VALUES
  (2, 1, 1, 'Aviv', 'lunch with Aviv at one'),
  (1, 2, 2, 'my sister', 'I''ll call my sister at seven tonight.'),
  (3, 3, 3, 'Dana Levi', 'Met Dana Levi from the housing office about the lease.'),
  (4, 12, 12, 'Lisbon', 'Sailing again next summer, maybe in Lisbon.'),
  (5, 12, 12, 'The journal app', 'The journal app is coming along.'),
  (6, 12, 12, 'Sailing', 'Sailing again next summer, maybe in Lisbon.'),
  (6, 2, 2, 'sail', 'I really want to learn to sail properly.');
INSERT INTO mentions (entity_id, moment_id, entry_id, surface, quote)
  SELECT 1, id, id, 'Dana', preview FROM entries WHERE id BETWEEN 4 AND 11;
UPDATE entities en SET mention_count = s.mentions, entry_count = s.entries, first_seen_on = s.first, last_seen_on = s.last
  FROM (SELECT m.entity_id, count(*) AS mentions, count(DISTINCT m.entry_id) AS entries, min(e.occurred_on) AS first, max(e.occurred_on) AS last
        FROM mentions m JOIN entries e ON e.id = m.entry_id GROUP BY m.entity_id) s
  WHERE s.entity_id = en.id;

INSERT INTO links (a_type, a_id, b_type, b_id, strength, together_count, last_seen_on) VALUES
  ('entity', 1, 'entity', 4, 0.8, 5, :'today'::date - 1),
  ('entity', 1, 'entity', 2, 0.3, 1, :'today'::date - 7);

INSERT INTO extracted_items (moment_id, entry_id, kind, text, quote) VALUES
  (1, 1, 'intention', 'Finish the budget draft this morning', 'finish the budget draft in the morning'),
  (1, 1, 'event', 'Lunch with Aviv at one', 'lunch with Aviv at one'),
  (2, 2, 'intention', 'Email the landlord about the heating', 'I should email the landlord about the heating tomorrow.'),
  (2, 2, 'accomplishment', 'Sent the invoice to the client', 'Sent the invoice to the client at last.');

-- What you accepted or made yourself.
INSERT INTO tasks (id, title, due_on, status, done_at, done_source, done_moment_id) VALUES
  (1, 'Book the dentist', :'today'::date - 1, 'open', NULL, NULL, NULL),
  (2, 'Sort the bookshelf', NULL, 'open', NULL, NULL, NULL),
  (3, 'Send the invoice to the client', :'today'::date, 'done', now(), 'journal', 2);
INSERT INTO events (id, title, date, start_time, end_time, part_of_day) VALUES
  (1, 'Standup', :'today'::date, '09:00', '09:30', NULL),
  (2, 'Run by the river', :'today'::date, NULL, NULL, 'evening');
-- One reminder still to come, one that has nudged once and nudges again in half
-- an hour, and one that went unanswered and became the check-in below.
INSERT INTO reminders (id, title, remind_at, status, sent_count, last_sent_at, next_nudge_at, task_id) VALUES
  (1, 'Pick up the parcel', now() + interval '3 hours', 'scheduled', 0, NULL, NULL, NULL),
  (2, 'Water the plants', now() - interval '30 minutes', 'sent', 1, now() - interval '30 minutes', now() + interval '30 minutes', NULL),
  (3, 'Book the dentist', now() - interval '1 day', 'converted', 3, now() - interval '21 hours', NULL, 1);

-- The inbox.
INSERT INTO suggestions (id, kind, title, quote, moment_id, entry_id, entity_id, reminder_id, proposal, rule_version, created_at) VALUES
  (1, 'schedule_block', 'Finish the budget draft', 'finish the budget draft in the morning', 1, 1, NULL, NULL,
     jsonb_build_object('title', 'Finish the budget draft', 'date', :'today', 'part_of_day', 'morning'), 'propose@1', now() - interval '7 minutes'),
  (2, 'schedule_block', 'Lunch with Aviv', 'lunch with Aviv at one', 1, 1, NULL, NULL,
     jsonb_build_object('title', 'Lunch with Aviv', 'date', :'today', 'start_time', '13:00'), 'propose@1', now() - interval '6 minutes'),
  (3, 'task', 'Email the landlord about the heating', 'I should email the landlord about the heating tomorrow.', 2, 2, NULL, NULL,
     jsonb_build_object('title', 'Email the landlord about the heating', 'due_on', (:'today'::date + 1)::text), 'propose@1', now() - interval '5 minutes'),
  (4, 'reminder', 'Call your sister', 'I''ll call my sister at seven tonight.', 2, 2, NULL, NULL,
     jsonb_build_object('title', 'Call your sister', 'remind_at', to_char((now() + interval '4 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')), 'propose@1', now() - interval '4 minutes'),
  (5, 'question', 'Is Dana Levi the same person as Dana?', 'Met Dana Levi from the housing office about the lease.', 3, 3, 3, NULL,
     '{"options": [{"value": "merge:1", "label": "Yes, the same person"}, {"value": "separate", "label": "No, someone else"}]}', 'resolve@1', now() - interval '3 minutes'),
  (6, 'goal', 'Learn to sail properly', 'I really want to learn to sail properly.', 2, 2, NULL, NULL,
     '{"title": "Learn to sail properly", "first_step": "Book a trial lesson at the harbour"}', 'propose@1', now() - interval '2 minutes'),
  (7, 'check_in', 'Book the dentist', NULL, NULL, NULL, NULL, 3,
     '{"title": "Book the dentist", "options": [{"value": "done", "label": "Done"}, {"value": "keep", "label": "Still on, remind me tomorrow"}, {"value": "drop", "label": "Let it go"}]}', 'reminders@1', now() - interval '1 minute');

-- Explicit ids were used above, so move each sequence past them.
SELECT setval(pg_get_serial_sequence('entries', 'id'), (SELECT max(id) FROM entries));
SELECT setval(pg_get_serial_sequence('assets', 'id'), (SELECT max(id) FROM assets));
SELECT setval(pg_get_serial_sequence('transcripts', 'id'), (SELECT max(id) FROM transcripts));
SELECT setval(pg_get_serial_sequence('moments', 'id'), (SELECT max(id) FROM moments));
SELECT setval(pg_get_serial_sequence('entities', 'id'), (SELECT max(id) FROM entities));
SELECT setval(pg_get_serial_sequence('tasks', 'id'), (SELECT max(id) FROM tasks));
SELECT setval(pg_get_serial_sequence('events', 'id'), (SELECT max(id) FROM events));
SELECT setval(pg_get_serial_sequence('reminders', 'id'), (SELECT max(id) FROM reminders));
SELECT setval(pg_get_serial_sequence('suggestions', 'id'), (SELECT max(id) FROM suggestions));

COMMIT;
