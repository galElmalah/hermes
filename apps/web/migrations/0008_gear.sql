-- Gear: shoes, bikes and other kit whose wear is tracked by the distance and time of the activities
-- it was used for (domain Gear / GearSummary). Totals are derived on read from activity_gear; never stored.
--   default_sports   JSON Sport[]: new activities of these sports get this item on ingest. For shoes and
--                    bikes at most one active item of the kind is the default per sport (the API keeps
--                    that invariant); 'other' kit (power meter, HR strap) may stack.
--   start_distance_m distance already on the item before Hermes tracked it.
--   start_date       first day in use: activities before it are never assigned automatically.
--   retire_at_m      total distance at which the item is due for retirement (optional reminder).
CREATE TABLE gear (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  kind             TEXT NOT NULL,          -- shoes | bike | other
  brand            TEXT,
  model            TEXT,
  default_sports   TEXT NOT NULL DEFAULT '[]',
  start_distance_m REAL NOT NULL DEFAULT 0,
  start_date       TEXT,
  retire_at_m      REAL,
  retired          INTEGER NOT NULL DEFAULT 0,
  retired_on       TEXT,
  notes            TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX gear_kind ON gear (kind, retired);

-- Which gear an activity used (several per activity, e.g. bike + power meter).
CREATE TABLE activity_gear (
  activity_id TEXT NOT NULL REFERENCES activities (id) ON DELETE CASCADE,
  gear_id     TEXT NOT NULL REFERENCES gear (id) ON DELETE CASCADE,
  source      TEXT NOT NULL DEFAULT 'manual',  -- manual | default (assigned on ingest or backfill)
  created_at  TEXT NOT NULL,
  PRIMARY KEY (activity_id, gear_id)
);
CREATE INDEX activity_gear_gear ON activity_gear (gear_id);
