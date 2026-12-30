-- 004: Excel/CSV import batches, row logs, conversion tracking, and inbound reply logging
-- For XAMPP MariaDB. Adds only; nothing is dropped, renamed or overwritten.
USE wp_lead_reactivation;

CREATE TABLE IF NOT EXISTS import_batches (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  filename        VARCHAR(255) NOT NULL,
  file_size_bytes INT UNSIGNED NOT NULL DEFAULT 0,
  uploaded_by     INT UNSIGNED NULL,
  total_rows      INT UNSIGNED NOT NULL DEFAULT 0,
  new_count       INT UNSIGNED NOT NULL DEFAULT 0,
  duplicate_count INT UNSIGNED NOT NULL DEFAULT 0,
  invalid_count   INT UNSIGNED NOT NULL DEFAULT 0,
  imported_count  INT UNSIGNED NOT NULL DEFAULT 0,
  skipped_count   INT UNSIGNED NOT NULL DEFAULT 0,
  created_on      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_import_batches_created_on (created_on),
  CONSTRAINT fk_import_batches_user
    FOREIGN KEY (uploaded_by) REFERENCES users(id)
    ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS import_batch_rows (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  batch_id         BIGINT UNSIGNED NOT NULL,
  excel_row_num    INT UNSIGNED NOT NULL,
  raw_name         VARCHAR(255) NULL,
  raw_phone        VARCHAR(64) NULL,
  normalized_phone VARCHAR(20) NULL,
  outcome          ENUM('imported','duplicate','invalid','skipped') NOT NULL,
  reason           VARCHAR(255) NULL,
  created_on       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_import_batch_rows_batch (batch_id, outcome),
  CONSTRAINT fk_import_batch_rows_batch
    FOREIGN KEY (batch_id) REFERENCES import_batches(id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE leads
  ADD COLUMN IF NOT EXISTS import_batch_id BIGINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS converted_at    DATETIME NULL,
  ADD COLUMN IF NOT EXISTS converted_by    INT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS converted_note  TEXT NULL;

ALTER TABLE leads
  ADD INDEX IF NOT EXISTS idx_leads_import_batch (import_batch_id),
  ADD INDEX IF NOT EXISTS idx_leads_converted_at (converted_at),
  ADD FOREIGN KEY IF NOT EXISTS fk_leads_import_batch (import_batch_id) REFERENCES import_batches(id) ON DELETE SET NULL,
  ADD FOREIGN KEY IF NOT EXISTS fk_leads_converted_by (converted_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE message_log
  ADD COLUMN IF NOT EXISTS reply_category ENUM('yes','no','stop','flow','other') NULL,
  ADD COLUMN IF NOT EXISTS reply_text     VARCHAR(500) NULL;
