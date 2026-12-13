-- Nutrition (docs/NUTRITION.md): foods (custom + cached USDA / Open Food Facts lookups), the food diary,
-- saved meals, water, dated targets and the per-day "complete" mark. Nutrient sets are JSON objects in
-- the domain's Nutrients shape (camelCase keys, unit in the key); totals are derived on read.

-- Custom foods (id food_…) and external foods cached on first lookup (id usda:<fdcId> / off:<code>).
CREATE TABLE foods (
  id              TEXT PRIMARY KEY,
  source          TEXT NOT NULL,          -- usda | off | custom
  source_detail   TEXT NOT NULL,          -- usda_foundation | usda_sr | usda_survey | usda_branded | off | custom
  source_id       TEXT,
  name            TEXT NOT NULL,
  brand           TEXT,
  barcode         TEXT,
  data_type       TEXT,
  per_100g        TEXT NOT NULL,          -- JSON Nutrients
  servings        TEXT NOT NULL DEFAULT '[]', -- JSON FoodServing[]
  serving_only    INTEGER NOT NULL DEFAULT 0,
  density_g_per_ml REAL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX foods_barcode ON foods (barcode);
CREATE INDEX foods_source ON foods (source, name);

-- The diary. `food` keeps a snapshot of the food (per-100g nutrients, servings) so quantity edits
-- never depend on the food row, which may change or be deleted.
CREATE TABLE food_entries (
  id             TEXT PRIMARY KEY,
  date           TEXT NOT NULL,
  meal           TEXT NOT NULL,          -- breakfast | lunch | dinner | snacks
  time           TEXT,                   -- local HH:MM
  kind           TEXT NOT NULL,          -- food | quick
  food_id        TEXT,
  name           TEXT NOT NULL,
  brand          TEXT,
  quantity       REAL NOT NULL,
  unit           TEXT NOT NULL,
  grams          REAL,
  nutrients      TEXT NOT NULL,          -- JSON Nutrients for this quantity
  food           TEXT,                   -- JSON FoodSnapshot
  note           TEXT,
  source         TEXT NOT NULL,          -- manual | agent | barcode | quick_add | copy | meal
  source_name    TEXT,
  estimated      INTEGER NOT NULL DEFAULT 0,
  description    TEXT,
  reviewed_at    TEXT,                   -- null = not reviewed
  saved_meal_id  TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX food_entries_date ON food_entries (date, meal);
CREATE INDEX food_entries_food ON food_entries (food_id, created_at);

CREATE TABLE saved_meals (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  note          TEXT,
  default_meal  TEXT,
  yields        REAL NOT NULL DEFAULT 1,
  items         TEXT NOT NULL,           -- JSON FoodItem[]
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE water_logs (
  id          TEXT PRIMARY KEY,
  date        TEXT NOT NULL,
  time        TEXT,
  ml          REAL NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX water_logs_date ON water_logs (date);

-- Targets change over time: a day uses the row with the latest effective_from ≤ that day.
CREATE TABLE nutrition_targets (
  effective_from TEXT PRIMARY KEY,
  data           TEXT NOT NULL,          -- JSON NutritionTargetsInput
  updated_at     TEXT NOT NULL
);

-- The athlete's "day complete" mark (absent = not set).
CREATE TABLE nutrition_days (
  date        TEXT PRIMARY KEY,
  complete    INTEGER NOT NULL,
  updated_at  TEXT NOT NULL
);
