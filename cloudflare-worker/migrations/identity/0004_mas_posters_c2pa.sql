-- MAS V6 pipeline hardening: track whether the generated file carries a C2PA
-- Content Credentials manifest (embedded by grok-imagine at generation time).
-- Release refuses outputs without C2PA unless the admin explicitly overrides.

ALTER TABLE mas_posters ADD COLUMN c2pa_present INTEGER NOT NULL DEFAULT 0;
