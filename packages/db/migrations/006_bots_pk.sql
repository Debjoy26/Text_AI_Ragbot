-- 006_bots_pk.sql — align bots PK name with repositories (`bot_id`).
-- All queries use the name, never ordinal positions, so a rename is safe.

ALTER TABLE bots RENAME COLUMN id TO bot_id;
