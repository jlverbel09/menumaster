CREATE DATABASE IF NOT EXISTS menumastersoft
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE menumastersoft;

CREATE TABLE restaurants (
  restaurant_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  slug VARCHAR(80) NOT NULL,
  name VARCHAR(150) NOT NULL,
  cuisine VARCHAR(180) NOT NULL,
  tagline VARCHAR(255) NOT NULL DEFAULT '',
  opening_hours VARCHAR(100) NOT NULL DEFAULT '',
  currency CHAR(3) NOT NULL DEFAULT 'EUR',
  hero_image VARCHAR(500) NULL,
  hero_color CHAR(7) NOT NULL DEFAULT '#0e7c5b',
  latitude DECIMAL(10,7) NULL,
  longitude DECIMAL(10,7) NULL,
  default_table_number INT UNSIGNED NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (restaurant_id),
  UNIQUE KEY uq_restaurants_slug (slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE restaurant_tables (
  table_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  restaurant_id BIGINT UNSIGNED NOT NULL,
  table_number INT UNSIGNED NOT NULL,
  status ENUM('libre', 'ocupada', 'cuenta') NOT NULL DEFAULT 'libre',
  guest_count SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  seated_at DATETIME NULL,
  bill_requested_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (table_id),
  UNIQUE KEY uq_restaurant_tables_number (restaurant_id, table_number),
  UNIQUE KEY uq_restaurant_tables_id (restaurant_id, table_id),
  CONSTRAINT fk_restaurant_tables_restaurant
    FOREIGN KEY (restaurant_id) REFERENCES restaurants (restaurant_id)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE table_sessions (
  session_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  restaurant_id BIGINT UNSIGNED NOT NULL,
  table_id BIGINT UNSIGNED NOT NULL,
  pin_hash VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NOT NULL,
  closed_at DATETIME NULL,
  PRIMARY KEY (session_id),
  KEY idx_table_sessions_active (restaurant_id, table_id, closed_at, expires_at),
  CONSTRAINT fk_table_sessions_table
    FOREIGN KEY (restaurant_id, table_id)
    REFERENCES restaurant_tables (restaurant_id, table_id)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE table_session_tokens (
  token_hash CHAR(64) NOT NULL,
  session_id BIGINT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NOT NULL,
  PRIMARY KEY (token_hash),
  KEY idx_table_session_tokens_session (session_id, expires_at),
  CONSTRAINT fk_table_session_tokens_session
    FOREIGN KEY (session_id) REFERENCES table_sessions (session_id)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE table_session_pin_attempts (
  session_id BIGINT UNSIGNED NOT NULL,
  ip_hash CHAR(64) NOT NULL,
  window_started_at DATETIME NOT NULL,
  failed_attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  blocked_until DATETIME NULL,
  PRIMARY KEY (session_id, ip_hash),
  CONSTRAINT fk_table_session_pin_attempts_session
    FOREIGN KEY (session_id) REFERENCES table_sessions (session_id)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE staff_login_attempts (
  ip_hash CHAR(64) NOT NULL,
  window_started_at DATETIME NOT NULL,
  failed_attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  blocked_until DATETIME NULL,
  PRIMARY KEY (ip_hash),
  KEY idx_staff_login_attempts_blocked_until (blocked_until)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE menu_categories (
  category_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  restaurant_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(100) NOT NULL,
  sort_order SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (category_id),
  UNIQUE KEY uq_menu_categories_name (restaurant_id, name),
  UNIQUE KEY uq_menu_categories_id (restaurant_id, category_id),
  CONSTRAINT fk_menu_categories_restaurant
    FOREIGN KEY (restaurant_id) REFERENCES restaurants (restaurant_id)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE menu_items (
  menu_item_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  restaurant_id BIGINT UNSIGNED NOT NULL,
  category_id BIGINT UNSIGNED NOT NULL,
  item_key VARCHAR(100) NOT NULL,
  name VARCHAR(160) NOT NULL,
  description TEXT NOT NULL,
  price DECIMAL(10,2) UNSIGNED NOT NULL,
  tag VARCHAR(80) NULL,
  color CHAR(7) NOT NULL DEFAULT '#4f46e5',
  icon VARCHAR(50) NOT NULL DEFAULT 'circle',
  image_url VARCHAR(2048) NULL,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (menu_item_id),
  UNIQUE KEY uq_menu_items_key (restaurant_id, item_key),
  UNIQUE KEY uq_menu_items_id (restaurant_id, menu_item_id),
  KEY idx_menu_items_category (restaurant_id, category_id, is_available, sort_order),
  CONSTRAINT fk_menu_items_category
    FOREIGN KEY (restaurant_id, category_id)
    REFERENCES menu_categories (restaurant_id, category_id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_menu_items_restaurant
    FOREIGN KEY (restaurant_id) REFERENCES restaurants (restaurant_id)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE restaurant_staff (
  staff_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  restaurant_id BIGINT UNSIGNED NOT NULL,
  staff_key VARCHAR(100) NOT NULL,
  name VARCHAR(150) NOT NULL,
  role_name VARCHAR(80) NOT NULL,
  zone VARCHAR(150) NOT NULL DEFAULT '',
  color CHAR(7) NOT NULL DEFAULT '#4f46e5',
  is_locked BOOLEAN NOT NULL DEFAULT FALSE,
  is_primary_waiter BOOLEAN NOT NULL DEFAULT FALSE,
  access_code_hash VARCHAR(255) NULL,
  access_code_encrypted TEXT NULL,
  access_code_digest CHAR(64) NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (staff_id),
  UNIQUE KEY uq_restaurant_staff_key (restaurant_id, staff_key),
  UNIQUE KEY uq_restaurant_staff_access_code_digest (restaurant_id, access_code_digest),
  UNIQUE KEY uq_restaurant_staff_id (restaurant_id, staff_id),
  KEY idx_restaurant_staff_active (restaurant_id, is_active),
  CONSTRAINT fk_restaurant_staff_restaurant
    FOREIGN KEY (restaurant_id) REFERENCES restaurants (restaurant_id)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE staff_permissions (
  staff_id BIGINT UNSIGNED NOT NULL,
  permission_code ENUM('pedidos', 'cobrar', 'carta') NOT NULL,
  is_allowed BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (staff_id, permission_code),
  CONSTRAINT fk_staff_permissions_staff
    FOREIGN KEY (staff_id) REFERENCES restaurant_staff (staff_id)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE restaurant_orders (
  order_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  restaurant_id BIGINT UNSIGNED NOT NULL,
  table_id BIGINT UNSIGNED NOT NULL,
  order_number VARCHAR(40) NOT NULL,
  source ENUM('cliente', 'camarero') NOT NULL DEFAULT 'cliente',
  status ENUM('nuevo', 'preparando', 'listo', 'entregado', 'cancelado') NOT NULL DEFAULT 'nuevo',
  payment_timing ENUM('ahora', 'final') NOT NULL DEFAULT 'final',
  payment_status ENUM('pendiente', 'parcial', 'pagado') NOT NULL DEFAULT 'pendiente',
  note VARCHAR(500) NOT NULL DEFAULT '',
  created_by_staff_id BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (order_id),
  UNIQUE KEY uq_restaurant_orders_number (restaurant_id, order_number),
  UNIQUE KEY uq_restaurant_orders_id (restaurant_id, order_id),
  KEY idx_restaurant_orders_queue (restaurant_id, status, created_at),
  KEY idx_restaurant_orders_table (restaurant_id, table_id, created_at),
  CONSTRAINT fk_restaurant_orders_table
    FOREIGN KEY (restaurant_id, table_id)
    REFERENCES restaurant_tables (restaurant_id, table_id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_restaurant_orders_staff
    FOREIGN KEY (restaurant_id, created_by_staff_id)
    REFERENCES restaurant_staff (restaurant_id, staff_id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_restaurant_orders_restaurant
    FOREIGN KEY (restaurant_id) REFERENCES restaurants (restaurant_id)
    ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE order_items (
  order_item_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  restaurant_id BIGINT UNSIGNED NOT NULL,
  order_id BIGINT UNSIGNED NOT NULL,
  menu_item_id BIGINT UNSIGNED NOT NULL,
  item_name VARCHAR(160) NOT NULL,
  quantity SMALLINT UNSIGNED NOT NULL,
  unit_price DECIMAL(10,2) UNSIGNED NOT NULL,
  PRIMARY KEY (order_item_id),
  UNIQUE KEY uq_order_items_item (order_id, menu_item_id),
  KEY idx_order_items_menu_item (restaurant_id, menu_item_id),
  CONSTRAINT fk_order_items_order
    FOREIGN KEY (restaurant_id, order_id)
    REFERENCES restaurant_orders (restaurant_id, order_id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT fk_order_items_menu_item
    FOREIGN KEY (restaurant_id, menu_item_id)
    REFERENCES menu_items (restaurant_id, menu_item_id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT chk_order_items_quantity CHECK (quantity > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE order_status_history (
  status_history_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  restaurant_id BIGINT UNSIGNED NOT NULL,
  order_id BIGINT UNSIGNED NOT NULL,
  status ENUM('nuevo', 'preparando', 'listo', 'entregado', 'cancelado') NOT NULL,
  changed_by_staff_id BIGINT UNSIGNED NULL,
  changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (status_history_id),
  KEY idx_order_status_history_order (restaurant_id, order_id, changed_at),
  CONSTRAINT fk_order_status_history_order
    FOREIGN KEY (restaurant_id, order_id)
    REFERENCES restaurant_orders (restaurant_id, order_id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT fk_order_status_history_staff
    FOREIGN KEY (restaurant_id, changed_by_staff_id)
    REFERENCES restaurant_staff (restaurant_id, staff_id)
    ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE payments (
  payment_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  restaurant_id BIGINT UNSIGNED NOT NULL,
  payment_key VARCHAR(100) NOT NULL,
  table_id BIGINT UNSIGNED NOT NULL,
  amount DECIMAL(10,2) UNSIGNED NOT NULL,
  method ENUM('tarjeta_movil', 'bizum_movil', 'datafono', 'efectivo', 'otro') NOT NULL,
  status ENUM('pendiente', 'completado', 'fallido', 'reembolsado') NOT NULL DEFAULT 'completado',
  paid_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (payment_id),
  UNIQUE KEY uq_payments_key (restaurant_id, payment_key),
  UNIQUE KEY uq_payments_restaurant_id (restaurant_id, payment_id),
  KEY idx_payments_table_date (restaurant_id, table_id, paid_at),
  CONSTRAINT fk_payments_table
    FOREIGN KEY (restaurant_id, table_id)
    REFERENCES restaurant_tables (restaurant_id, table_id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_payments_restaurant
    FOREIGN KEY (restaurant_id) REFERENCES restaurants (restaurant_id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT chk_payments_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE payment_order_allocations (
  restaurant_id BIGINT UNSIGNED NOT NULL,
  payment_id BIGINT UNSIGNED NOT NULL,
  order_id BIGINT UNSIGNED NOT NULL,
  amount DECIMAL(10,2) UNSIGNED NOT NULL,
  PRIMARY KEY (payment_id, order_id),
  KEY idx_payment_allocations_order (restaurant_id, order_id),
  CONSTRAINT fk_payment_allocations_payment
    FOREIGN KEY (restaurant_id, payment_id)
    REFERENCES payments (restaurant_id, payment_id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT fk_payment_allocations_order
    FOREIGN KEY (restaurant_id, order_id)
    REFERENCES restaurant_orders (restaurant_id, order_id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT chk_payment_allocations_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
