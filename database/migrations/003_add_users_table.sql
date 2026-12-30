-- 003: users, product categories and extra lead details
-- For XAMPP MariaDB. Adds only; nothing is dropped, renamed or overwritten.
-- Back up wp_lead_reactivation (phpMyAdmin > Export) before running.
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

-- Product names shown for the ids used by the WhatsApp Flow (a, b, c).
-- Each lead's selections stay in the existing lead_categories table.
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

ALTER TABLE leads
  ADD COLUMN IF NOT EXISTS email       VARCHAR(150) NULL,
  ADD COLUMN IF NOT EXISTS source      VARCHAR(100) NULL,
  ADD COLUMN IF NOT EXISTS segment     ENUM('hot','warm','cold','dormant','lost') NOT NULL DEFAULT 'dormant',
  ADD COLUMN IF NOT EXISTS assigned_to INT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS created_by  INT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS updated_by  INT UNSIGNED NULL;

ALTER TABLE leads
  ADD FOREIGN KEY IF NOT EXISTS fk_leads_assigned_to (assigned_to) REFERENCES users(id),
  ADD FOREIGN KEY IF NOT EXISTS fk_leads_created_by  (created_by)  REFERENCES users(id),
  ADD FOREIGN KEY IF NOT EXISTS fk_leads_updated_by  (updated_by)  REFERENCES users(id);
