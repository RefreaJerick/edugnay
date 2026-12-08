ALTER TABLE school_settings
  ADD COLUMN IF NOT EXISTS accent_palette VARCHAR(24) NOT NULL DEFAULT 'default-blue' AFTER journal_subject_id;
