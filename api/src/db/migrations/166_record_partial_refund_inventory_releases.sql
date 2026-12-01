-- Partial refunds for unavailable, unprepared items release only the matching
-- inventory reservation. They never restock ingredients that were consumed.
-- This is append-only audit state; production rollback is forward-only.
CREATE TABLE IF NOT EXISTS inventory_refund_reservation_releases (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  refund_id BIGINT UNSIGNED NOT NULL,
  order_id BIGINT UNSIGNED NOT NULL,
  inventory_item_id BIGINT UNSIGNED NOT NULL,
  released_quantity DECIMAL(14,3) NOT NULL DEFAULT 0.000,
  outcome ENUM('released', 'not_reserved') NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_inventory_refund_release (refund_id, inventory_item_id),
  KEY idx_inventory_refund_release_order (order_id),
  CONSTRAINT fk_inventory_refund_release_refund
    FOREIGN KEY (refund_id) REFERENCES refunds(id) ON DELETE RESTRICT,
  CONSTRAINT fk_inventory_refund_release_order
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT,
  CONSTRAINT fk_inventory_refund_release_item
    FOREIGN KEY (inventory_item_id) REFERENCES inventory_items(id) ON DELETE RESTRICT,
  CONSTRAINT chk_inventory_refund_release_nonnegative CHECK (released_quantity >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
