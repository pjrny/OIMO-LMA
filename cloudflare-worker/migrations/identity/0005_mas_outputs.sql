-- Priority #8: first additional OIMO outputs beyond posters. mas_posters rows
-- now carry a kind (poster | mockup | howto) and the catalog output id.

ALTER TABLE mas_posters ADD COLUMN kind TEXT NOT NULL DEFAULT 'poster';
ALTER TABLE mas_posters ADD COLUMN output_id TEXT;
