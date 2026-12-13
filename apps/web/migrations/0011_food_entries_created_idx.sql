-- Recent / frequent foods (worker/db/nutrition.ts foodUsage) filter food_entries by created_at
-- (`WHERE food_id IS NOT NULL AND created_at >= ?`); without this index that is a full table scan.
CREATE INDEX IF NOT EXISTS food_entries_created ON food_entries (created_at);
