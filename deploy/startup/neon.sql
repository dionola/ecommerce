-- Neon PostgreSQL bootstrap for the startup target.
-- The CMS migrations also create these extensions; running this first makes the
-- dependency explicit and fails fast if the Neon role cannot install extensions.
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
