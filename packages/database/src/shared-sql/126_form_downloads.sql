-- Fresh shared databases install the native dispatcher in 119 after the base migrations.
DO $$ BEGIN PERFORM senche.stage_enable_form_downloads(); END $$;
