-- Three things the owner makes by hand, reached from Look back. Nothing here is made by a model.

-- A letter to a later self: sealed until the day it says. Its text never changes.
CREATE TABLE letters (
  id bigserial PRIMARY KEY,
  body text NOT NULL CHECK (btrim(body) <> ''),
  client_uid character varying UNIQUE,               -- set by the app, so a retried save makes one letter
  sealed_on date NOT NULL,                           -- the owner's day it was written
  open_on date NOT NULL,
  opened_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT letters_open_later CHECK (open_on > sealed_on)
);
CREATE INDEX index_letters_on_open_on ON letters (open_on);

-- A chapter: a stretch of the owner's life with a name. Its entries are whichever fall inside its days.
CREATE TABLE chapters (
  id bigserial PRIMARY KEY,
  title text NOT NULL CHECK (btrim(title) <> ''),
  note text,
  client_uid character varying UNIQUE,               -- set by the app, so a retried save makes one chapter
  starts_on date NOT NULL,
  ends_on date,                                      -- null while it is still going on
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chapters_in_order CHECK (ends_on IS NULL OR ends_on >= starts_on)
);

-- A decision: what was chosen, why, and what was expected, kept as written so the outcome can be held against it.
CREATE TABLE decisions (
  id bigserial PRIMARY KEY,
  title text NOT NULL CHECK (btrim(title) <> ''),
  client_uid character varying UNIQUE,               -- set by the app, so a retried save makes one decision
  why text,
  expected text,
  confidence smallint CHECK (confidence BETWEEN 0 AND 100),
  decided_on date NOT NULL,
  review_on date,
  outcome text,
  verdict character varying CHECK (verdict IN ('better', 'expected', 'worse')),
  reviewed_on date,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT decisions_reviewed CHECK ((reviewed_on IS NULL) = (verdict IS NULL))
);
CREATE INDEX index_decisions_on_review_on ON decisions (review_on) WHERE reviewed_on IS NULL AND archived_at IS NULL;
