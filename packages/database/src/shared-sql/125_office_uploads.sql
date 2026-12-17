-- Shared migration 119 restores the native dispatcher on fresh installations.
DO $$ BEGIN PERFORM senche.stage_enable_office_mime(); END $$;
