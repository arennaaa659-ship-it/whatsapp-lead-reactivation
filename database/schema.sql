CREATE DATABASE IF NOT EXISTS wp_lead_reactivation
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE wp_lead_reactivation;

CREATE TABLE IF NOT EXISTS users (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name           VARCHAR(100) NOT NULL,
  username       VARCHAR(60)  NOT NULL UNIQUE,
  role           ENUM('admin','manager','agent') NOT NULL DEFAULT 'agent',
  phone          VARCHAR(15)  NULL UNIQUE,
  email          VARCHAR(150) NULL UNIQUE,
  password_hash  VARCHAR(255) NOT NULL,
  is_active      TINYINT(1)   NOT NULL DEFAULT 1,
  last_login_on  DATETIME     NULL,
  created_on     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_by     INT UNSIGNED NULL,
  updated_on     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  updated_by     INT UNSIGNED NULL,
  FOREIGN KEY (created_by) REFERENCES users(id),
  FOREIGN KEY (updated_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS product_categories (
  code         VARCHAR(20)  NOT NULL PRIMARY KEY,
  name         VARCHAR(100) NOT NULL UNIQUE,
  description  VARCHAR(255) NULL,
  is_active    TINYINT(1)   NOT NULL DEFAULT 1,
  created_on   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_on   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO product_categories (code, name) VALUES
  ('a', 'Category A'),
  ('b', 'Category B'),
  ('c', 'Category C');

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

CREATE TABLE IF NOT EXISTS leads (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(150) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  opted_in BOOLEAN NOT NULL DEFAULT TRUE,
  status ENUM('pending', 'sent', 'interested', 'submitted', 'not_interested', 'opted_out') NOT NULL DEFAULT 'pending',
  flow_token VARCHAR(128) NULL,
  claim_token VARCHAR(64) NULL,
  email VARCHAR(150) NULL,
  source VARCHAR(100) NULL,
  segment ENUM('hot','warm','cold','dormant','lost') NOT NULL DEFAULT 'dormant',
  assigned_to INT UNSIGNED NULL,
  created_by INT UNSIGNED NULL,
  updated_by INT UNSIGNED NULL,
  import_batch_id BIGINT UNSIGNED NULL,
  converted_at DATETIME NULL,
  converted_by INT UNSIGNED NULL,
  converted_note TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_leads_phone (phone),
  INDEX idx_leads_status_opted_in (status, opted_in),
  INDEX idx_leads_claim_token (claim_token),
  INDEX idx_leads_import_batch (import_batch_id),
  INDEX idx_leads_converted_at (converted_at),
  CONSTRAINT fk_leads_assigned_to FOREIGN KEY (assigned_to) REFERENCES users(id),
  CONSTRAINT fk_leads_created_by FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT fk_leads_updated_by FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT fk_leads_import_batch FOREIGN KEY (import_batch_id) REFERENCES import_batches(id) ON DELETE SET NULL,
  CONSTRAINT fk_leads_converted_by FOREIGN KEY (converted_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lead_categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  lead_id BIGINT UNSIGNED NOT NULL,
  category VARCHAR(100) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lead_categories_lead_category (lead_id, category),
  CONSTRAINT fk_lead_categories_lead
    FOREIGN KEY (lead_id) REFERENCES leads (id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS message_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  lead_id BIGINT UNSIGNED NULL,
  wa_message_id VARCHAR(191) NOT NULL,
  direction ENUM('outbound', 'inbound') NOT NULL,
  message_type VARCHAR(50) NOT NULL,
  delivery_status ENUM('queued', 'sent', 'delivered', 'read', 'failed', 'received') NOT NULL DEFAULT 'queued',
  error_code VARCHAR(64) NULL,
  error_message TEXT NULL,
  reply_category ENUM('yes','no','stop','flow','other') NULL,
  reply_text VARCHAR(500) NULL,
  processed_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_message_log_wa_message_id (wa_message_id),
  INDEX idx_message_log_lead_id (lead_id),
  INDEX idx_message_log_delivery_status (delivery_status),
  CONSTRAINT fk_message_log_lead
    FOREIGN KEY (lead_id) REFERENCES leads (id)
    ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
