-- Events (races / goals) as a full entity: structured goal time, start time, description, link,
-- status and an official result time. All nullable: existing rows keep working (status NULL = planned).
ALTER TABLE events ADD COLUMN goal_time_sec REAL;
ALTER TABLE events ADD COLUMN start_time TEXT;
ALTER TABLE events ADD COLUMN description TEXT;
ALTER TABLE events ADD COLUMN url TEXT;
ALTER TABLE events ADD COLUMN status TEXT;
ALTER TABLE events ADD COLUMN result_time_sec REAL;
