import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

import { ApiError } from '../http/errors.js';
import { evaluateAndRaiseStockAlerts } from './inventory-alerts.js';

type RequirementRow = RowDataPacket & {
  tenant_id: number;
  store_id: number;
  inventory_item_id: number;
  item_name: string;
  required_quantity: string;
};

type AllocationRow = RowDataPacket & {
  id: number;
  tenant_id: number;
  store_id: number;
  inventory_item_id: number;
  quantity: string;
  status: 'reserved' | 'consumed' | 'released' | 'reversed';
};

type StockRow = RowDataPacket & {
  id: number;
  on_hand_quantity: string;
  reserved_quantity: string;
  average_unit_cost_rm: string;
};

type PartialRefundRequirementRow = RowDataPacket & {
  tenant_id: number;
  store_id: number;
  inventory_item_id: number;
  release_quantity: string;
};

function quantity(value: unknown): number {
  return Math.round((Number(value) + Number.EPSILON) * 1000) / 1000;
}

async function loadRequirements(
  connection: PoolConnection,
  orderId: number
): Promise<RequirementRow[]> {
  await connection.execute(
    `INSERT IGNORE INTO inventory_order_usage_lines
       (tenant_id, store_id, order_id, order_item_id, menu_item_id,
        inventory_item_id, source_type, source_key, source_label,
        quantity_per_menu_unit, ordered_menu_quantity, total_quantity,
        recipe_revision)
     SELECT s.tenant_id, o.store_id, o.id, oi.id, oi.menu_item_id,
            r.inventory_item_id, 'base_recipe', 'base', 'Base product usage',
            r.quantity_per_menu_item, oi.quantity,
            r.quantity_per_menu_item * oi.quantity,
            (SELECT MAX(rr.revision_no)
               FROM inventory_recipe_revisions rr
              WHERE rr.tenant_id = s.tenant_id
                AND rr.scope_type = 'menu_item'
                AND rr.scope_id = oi.menu_item_id)
       FROM orders o
       JOIN stores s ON s.id = o.store_id
       JOIN order_items oi ON oi.order_id = o.id
       JOIN inventory_menu_item_recipes r
         ON r.menu_item_id = oi.menu_item_id AND r.tenant_id = s.tenant_id
      WHERE o.id = :orderId`,
    { orderId }
  );

  await connection.execute(
    `INSERT IGNORE INTO inventory_order_usage_lines
       (tenant_id, store_id, order_id, order_item_id, menu_item_id,
        inventory_item_id, source_type, source_key, source_label,
        quantity_per_menu_unit, ordered_menu_quantity, total_quantity,
        recipe_revision)
     SELECT s.tenant_id, o.store_id, o.id, oi.id, oi.menu_item_id,
            r.inventory_item_id, 'option_delta', CONCAT('option:', oim.id),
            CONCAT(oim.modifier_group_name_snapshot, ': ', oim.modifier_option_name_snapshot),
            r.quantity_delta, oi.quantity, r.quantity_delta * oi.quantity,
            (SELECT MAX(rr.revision_no)
               FROM inventory_recipe_revisions rr
              WHERE rr.tenant_id = s.tenant_id
                AND rr.scope_type = 'option'
                AND rr.scope_id = oim.option_group_option_id)
       FROM orders o
       JOIN stores s ON s.id = o.store_id
       JOIN order_items oi ON oi.order_id = o.id
       JOIN order_item_modifiers oim ON oim.order_item_id = oi.id
       JOIN inventory_option_recipes r
         ON r.option_group_option_id = oim.option_group_option_id
        AND r.tenant_id = s.tenant_id
      WHERE o.id = :orderId`,
    { orderId }
  );

  const [rows] = await connection.query<RequirementRow[]>(
    `SELECT usage_lines.tenant_id, usage_lines.store_id, usage_lines.inventory_item_id,
            ii.name AS item_name,
            CAST(GREATEST(SUM(usage_lines.total_quantity), 0) AS CHAR) AS required_quantity
       FROM inventory_order_usage_lines usage_lines
       JOIN inventory_items ii
         ON ii.id = usage_lines.inventory_item_id
        AND ii.tenant_id = usage_lines.tenant_id
      WHERE usage_lines.order_id = :orderId
      GROUP BY usage_lines.tenant_id, usage_lines.store_id,
               usage_lines.inventory_item_id, ii.name
     HAVING SUM(usage_lines.total_quantity) > 0
      ORDER BY usage_lines.inventory_item_id`,
    { orderId }
  );
  return rows;
}

async function lockAllocations(
  connection: PoolConnection,
  orderId: number
): Promise<AllocationRow[]> {
  const [rows] = await connection.query<AllocationRow[]>(
    `SELECT id, tenant_id, store_id, inventory_item_id,
            CAST(quantity AS CHAR) AS quantity, status
       FROM inventory_order_allocations
      WHERE order_id = :orderId
      ORDER BY inventory_item_id
      FOR UPDATE`,
    { orderId }
  );
  return rows;
}

async function lockStock(
  connection: PoolConnection,
  tenantId: number,
  storeId: number,
  inventoryItemId: number
): Promise<StockRow> {
  // Ensure a stock row exists so unconfigured outlets never block checkout or
  // collection; shortfalls are tracked negatively and surfaced via stock alerts.
  await connection.execute(
    `INSERT IGNORE INTO inventory_store_stocks (tenant_id, store_id, inventory_item_id)
     VALUES (:tenantId, :storeId, :inventoryItemId)`,
    { tenantId, storeId, inventoryItemId }
  );
  const [rows] = await connection.query<StockRow[]>(
    `SELECT id, CAST(on_hand_quantity AS CHAR) AS on_hand_quantity,
            CAST(reserved_quantity AS CHAR) AS reserved_quantity,
            CAST(average_unit_cost_rm AS CHAR) AS average_unit_cost_rm
       FROM inventory_store_stocks
      WHERE store_id = :storeId AND inventory_item_id = :inventoryItemId
      LIMIT 1 FOR UPDATE`,
    { storeId, inventoryItemId }
  );
  if (!rows[0]) {
    throw new ApiError(
      409,
      'inventory_stock_not_configured',
      'Stock has not been configured for one or more ingredients used by this order.'
    );
  }
  return rows[0];
}

/**
 * Places an idempotent stock hold for an order. This is called after the order
 * item snapshots are written so mobile and counter orders share one source of
 * truth. Orders without configured recipes remain valid and consume no stock.
 */
export async function reserveInventoryForOrder(
  connection: PoolConnection,
  orderId: number
): Promise<{ reservedComponents: number }> {
  const existing = await lockAllocations(connection, orderId);
  if (existing.some((row) => row.status === 'reserved' || row.status === 'consumed')) {
    return { reservedComponents: existing.filter((row) => row.status === 'reserved').length };
  }

  const requirements = await loadRequirements(connection, orderId);
  const touchedByStore = new Map<string, { tenantId: number; storeId: number; itemIds: number[] }>();

  for (const requirement of requirements) {
    const required = quantity(requirement.required_quantity);
    if (required <= 0) continue;
    await lockStock(connection, requirement.tenant_id, requirement.store_id, requirement.inventory_item_id);
    await connection.execute(
      `UPDATE inventory_store_stocks
          SET reserved_quantity = reserved_quantity + :required
        WHERE store_id = :storeId AND inventory_item_id = :inventoryItemId`,
      {
        required,
        storeId: requirement.store_id,
        inventoryItemId: requirement.inventory_item_id
      }
    );
    await connection.execute(
      `INSERT INTO inventory_order_allocations
         (tenant_id, store_id, order_id, inventory_item_id, quantity, status, reserved_at)
       VALUES
         (:tenantId, :storeId, :orderId, :inventoryItemId, :required, 'reserved', UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE
         quantity = VALUES(quantity), status = 'reserved', reserved_at = UTC_TIMESTAMP(),
         consumed_at = NULL, released_at = NULL, reversed_at = NULL`,
      {
        tenantId: requirement.tenant_id,
        storeId: requirement.store_id,
        orderId,
        inventoryItemId: requirement.inventory_item_id,
        required
      }
    );
    const key = `${requirement.tenant_id}:${requirement.store_id}`;
    const bucket = touchedByStore.get(key) ?? {
      tenantId: requirement.tenant_id,
      storeId: requirement.store_id,
      itemIds: []
    };
    bucket.itemIds.push(requirement.inventory_item_id);
    touchedByStore.set(key, bucket);
  }

  for (const bucket of touchedByStore.values()) {
    await evaluateAndRaiseStockAlerts(connection, {
      tenantId: bucket.tenantId,
      storeId: bucket.storeId,
      inventoryItemIds: bucket.itemIds
    });
  }
  return { reservedComponents: requirements.length };
}

export async function releaseInventoryForOrder(
  connection: PoolConnection,
  orderId: number
): Promise<{ releasedComponents: number }> {
  const allocations = (await lockAllocations(connection, orderId)).filter(
    (row) => row.status === 'reserved'
  );
  for (const allocation of allocations) {
    await lockStock(connection, allocation.tenant_id, allocation.store_id, allocation.inventory_item_id);
    await connection.execute(
      `UPDATE inventory_store_stocks
          SET reserved_quantity = GREATEST(0, reserved_quantity - :amount)
        WHERE store_id = :storeId AND inventory_item_id = :inventoryItemId`,
      {
        amount: quantity(allocation.quantity),
        storeId: allocation.store_id,
        inventoryItemId: allocation.inventory_item_id
      }
    );
    await connection.execute(
      `UPDATE inventory_order_allocations
          SET status = 'released', released_at = UTC_TIMESTAMP()
        WHERE id = :allocationId AND status = 'reserved'`,
      { allocationId: allocation.id }
    );
    await evaluateAndRaiseStockAlerts(connection, {
      tenantId: allocation.tenant_id,
      storeId: allocation.store_id,
      inventoryItemIds: [allocation.inventory_item_id]
    });
  }
  return { releasedComponents: allocations.length };
}

/**
 * Releases only the reservation attributable to a partial refund. A partial
 * financial refund is not proof that prepared ingredients were returned, so
 * consumed allocations are recorded as not releasable and are never restocked
 * automatically. The audit table makes retries idempotent per refund/item.
 */
export async function releaseReservedInventoryForPartialRefund(
  connection: PoolConnection,
  refundId: number,
  orderId: number
): Promise<{ releasedComponents: number; skippedConsumedComponents: number }> {
  const [requirements] = await connection.query<PartialRefundRequirementRow[]>(
    `SELECT usage_lines.tenant_id, usage_lines.store_id, usage_lines.inventory_item_id,
            CAST(SUM(usage_lines.total_quantity * refund_items.quantity / order_items.quantity) AS CHAR) AS release_quantity
       FROM refund_items
       JOIN order_items ON order_items.id = refund_items.order_item_id
       JOIN inventory_order_usage_lines usage_lines
         ON usage_lines.order_item_id = refund_items.order_item_id
      WHERE refund_items.refund_id = :refundId
        AND order_items.order_id = :orderId
      GROUP BY usage_lines.tenant_id, usage_lines.store_id, usage_lines.inventory_item_id
     HAVING SUM(usage_lines.total_quantity * refund_items.quantity / order_items.quantity) > 0
      ORDER BY usage_lines.inventory_item_id`,
    { refundId, orderId }
  );

  let releasedComponents = 0;
  let skippedConsumedComponents = 0;
  for (const requirement of requirements) {
    const [existing] = await connection.query<Array<RowDataPacket & { id: number }>>(
      `SELECT id
         FROM inventory_refund_reservation_releases
        WHERE refund_id = :refundId AND inventory_item_id = :inventoryItemId
        LIMIT 1
        FOR UPDATE`,
      { refundId, inventoryItemId: requirement.inventory_item_id }
    );
    if (existing[0]) continue;

    const [allocations] = await connection.query<AllocationRow[]>(
      `SELECT id, tenant_id, store_id, inventory_item_id,
              CAST(quantity AS CHAR) AS quantity, status
         FROM inventory_order_allocations
        WHERE order_id = :orderId AND inventory_item_id = :inventoryItemId
        LIMIT 1
        FOR UPDATE`,
      { orderId, inventoryItemId: requirement.inventory_item_id }
    );
    const allocation = allocations[0];
    const requested = quantity(requirement.release_quantity);
    const releasable = allocation?.status === 'reserved'
      ? Math.min(requested, quantity(allocation.quantity))
      : 0;

    if (allocation && releasable > 0) {
      await lockStock(connection, allocation.tenant_id, allocation.store_id, allocation.inventory_item_id);
      await connection.execute(
        `UPDATE inventory_store_stocks
            SET reserved_quantity = GREATEST(0, reserved_quantity - :amount)
          WHERE store_id = :storeId AND inventory_item_id = :inventoryItemId`,
        { amount: releasable, storeId: allocation.store_id, inventoryItemId: allocation.inventory_item_id }
      );
      if (releasable >= quantity(allocation.quantity)) {
        await connection.execute(
          `UPDATE inventory_order_allocations
              SET status = 'released', released_at = UTC_TIMESTAMP()
            WHERE id = :allocationId AND status = 'reserved'`,
          { allocationId: allocation.id }
        );
      } else {
        await connection.execute(
          `UPDATE inventory_order_allocations
              SET quantity = quantity - :amount
            WHERE id = :allocationId AND status = 'reserved' AND quantity > :amount`,
          { allocationId: allocation.id, amount: releasable }
        );
      }
      await evaluateAndRaiseStockAlerts(connection, {
        tenantId: allocation.tenant_id,
        storeId: allocation.store_id,
        inventoryItemIds: [allocation.inventory_item_id]
      });
      releasedComponents += 1;
    } else if (allocation?.status === 'consumed') {
      skippedConsumedComponents += 1;
    }

    await connection.execute(
      `INSERT INTO inventory_refund_reservation_releases
         (refund_id, order_id, inventory_item_id, released_quantity, outcome, created_at)
       VALUES (:refundId, :orderId, :inventoryItemId, :releasedQuantity, :outcome, UTC_TIMESTAMP())`,
      {
        refundId,
        orderId,
        inventoryItemId: requirement.inventory_item_id,
        releasedQuantity: releasable,
        outcome: releasable > 0 ? 'released' : 'not_reserved'
      }
    );
  }
  return { releasedComponents, skippedConsumedComponents };
}

export async function consumeInventoryForOrder(
  connection: PoolConnection,
  orderId: number
): Promise<{ consumedComponents: number }> {
  const allocations = (await lockAllocations(connection, orderId)).filter(
    (row) => row.status === 'reserved'
  );
  for (const allocation of allocations) {
    const amount = quantity(allocation.quantity);
    const stock = await lockStock(connection, allocation.tenant_id, allocation.store_id, allocation.inventory_item_id);
    const balanceAfter = quantity(Number(stock.on_hand_quantity) - amount);
    await connection.execute(
      `UPDATE inventory_store_stocks
          SET on_hand_quantity = on_hand_quantity - :amount,
              reserved_quantity = GREATEST(0, reserved_quantity - :amount)
        WHERE id = :stockId`,
      { amount, stockId: stock.id }
    );
    await connection.execute(
      `INSERT IGNORE INTO inventory_movements
         (tenant_id, store_id, inventory_item_id, order_id, movement_type,
          quantity_change, unit_cost_rm, total_cost_rm, balance_after, note, created_at)
       VALUES
         (:tenantId, :storeId, :inventoryItemId, :orderId, 'consumption',
          :quantityChange, :unitCost, :totalCost, :balanceAfter,
          :note, UTC_TIMESTAMP())`,
      {
        tenantId: allocation.tenant_id,
        storeId: allocation.store_id,
        inventoryItemId: allocation.inventory_item_id,
        orderId,
        quantityChange: -amount,
        unitCost: Number(stock.average_unit_cost_rm),
        totalCost: Math.round(amount * Number(stock.average_unit_cost_rm) * 100) / 100,
        balanceAfter,
        note: balanceAfter < 0
          ? 'Consumed when order was collected (stock shortfall recorded).'
          : 'Consumed when order was collected.'
      }
    );
    await connection.execute(
      `UPDATE inventory_order_allocations
          SET status = 'consumed', consumed_at = UTC_TIMESTAMP()
        WHERE id = :allocationId AND status = 'reserved'`,
      { allocationId: allocation.id }
    );
    await evaluateAndRaiseStockAlerts(connection, {
      tenantId: allocation.tenant_id,
      storeId: allocation.store_id,
      inventoryItemIds: [allocation.inventory_item_id]
    });
  }
  return { consumedComponents: allocations.length };
}

export async function reverseInventoryForOrder(
  connection: PoolConnection,
  orderId: number
): Promise<{ reversedComponents: number; releasedComponents: number }> {
  const allocations = await lockAllocations(connection, orderId);
  let reversedComponents = 0;
  let releasedComponents = 0;
  for (const allocation of allocations) {
    if (allocation.status === 'reserved') {
      await lockStock(connection, allocation.tenant_id, allocation.store_id, allocation.inventory_item_id);
      await connection.execute(
        `UPDATE inventory_store_stocks
            SET reserved_quantity = GREATEST(0, reserved_quantity - :amount)
          WHERE store_id = :storeId AND inventory_item_id = :inventoryItemId`,
        {
          amount: quantity(allocation.quantity),
          storeId: allocation.store_id,
          inventoryItemId: allocation.inventory_item_id
        }
      );
      await connection.execute(
        `UPDATE inventory_order_allocations
            SET status = 'released', released_at = UTC_TIMESTAMP()
          WHERE id = :allocationId AND status = 'reserved'`,
        { allocationId: allocation.id }
      );
      await evaluateAndRaiseStockAlerts(connection, {
        tenantId: allocation.tenant_id,
        storeId: allocation.store_id,
        inventoryItemIds: [allocation.inventory_item_id]
      });
      releasedComponents += 1;
      continue;
    }
    if (allocation.status !== 'consumed') continue;
    const amount = quantity(allocation.quantity);
    const stock = await lockStock(connection, allocation.tenant_id, allocation.store_id, allocation.inventory_item_id);
    const balanceAfter = quantity(Number(stock.on_hand_quantity) + amount);
    await connection.execute(
      `UPDATE inventory_store_stocks
          SET on_hand_quantity = on_hand_quantity + :amount
        WHERE id = :stockId`,
      { amount, stockId: stock.id }
    );
    await connection.execute(
      `INSERT IGNORE INTO inventory_movements
         (tenant_id, store_id, inventory_item_id, order_id, movement_type,
          quantity_change, balance_after, note, created_at)
       VALUES
         (:tenantId, :storeId, :inventoryItemId, :orderId, 'refund_reversal',
          :amount, :balanceAfter, 'Restored after an approved order refund.', UTC_TIMESTAMP())`,
      {
        tenantId: allocation.tenant_id,
        storeId: allocation.store_id,
        inventoryItemId: allocation.inventory_item_id,
        orderId,
        amount,
        balanceAfter
      }
    );
    await connection.execute(
      `UPDATE inventory_order_allocations
          SET status = 'reversed', reversed_at = UTC_TIMESTAMP()
        WHERE id = :allocationId AND status = 'consumed'`,
      { allocationId: allocation.id }
    );
    await evaluateAndRaiseStockAlerts(connection, {
      tenantId: allocation.tenant_id,
      storeId: allocation.store_id,
      inventoryItemIds: [allocation.inventory_item_id]
    });
    reversedComponents += 1;
  }
  return { reversedComponents, releasedComponents };
}

export type RecipeAvailabilityStatus = 'available' | 'sold_out' | 'coming_soon';

export type RecipeAvailabilityRow = {
  store_id: number;
  store_name: string;
  menu_item_id: number;
  menu_item_name: string;
  inventory_item_id: number;
  inventory_item_name: string;
  status: Exclude<RecipeAvailabilityStatus, 'available'>;
};

/**
 * Lists base-recipe ingredients that stop a menu item from being sold at a
 * store: no stock record at all ("coming_soon" - not set up yet) or less
 * available stock than one serving needs ("sold_out"). Items without a recipe
 * never appear here because they consume no stock.
 */
export async function loadRecipeAvailabilityIssues(
  executor: { query: PoolConnection['query'] },
  scope: { storeId?: number; tenantId?: number }
): Promise<RecipeAvailabilityRow[]> {
  const [rows] = await executor.query<Array<RowDataPacket & {
    store_id: number; store_name: string; menu_item_id: number; menu_item_name: string;
    inventory_item_id: number; inventory_item_name: string; has_stock: number; available: string; required: string;
  }>>(
    `SELECT s.id AS store_id, s.name AS store_name, mi.id AS menu_item_id, mi.name AS menu_item_name,
            ii.id AS inventory_item_id, ii.name AS inventory_item_name,
            IF(ss.id IS NULL, 0, 1) AS has_stock,
            CAST(COALESCE(ss.on_hand_quantity - ss.reserved_quantity, 0) AS CHAR) AS available,
            CAST(r.quantity_per_menu_item AS CHAR) AS required
       FROM inventory_menu_item_recipes r
       JOIN stores s ON s.tenant_id = r.tenant_id
       JOIN menu_items mi ON mi.id = r.menu_item_id AND mi.is_active = 1
       JOIN inventory_items ii ON ii.id = r.inventory_item_id
       LEFT JOIN inventory_store_stocks ss
         ON ss.store_id = s.id AND ss.inventory_item_id = r.inventory_item_id
      WHERE (:storeId IS NULL OR s.id = :storeId)
        AND (:tenantId IS NULL OR s.tenant_id = :tenantId)
        AND r.quantity_per_menu_item > 0
        AND (ss.id IS NULL OR (ss.on_hand_quantity - ss.reserved_quantity) < r.quantity_per_menu_item)`,
    { storeId: scope.storeId ?? null, tenantId: scope.tenantId ?? null }
  );
  return rows.map((row) => ({
    store_id: Number(row.store_id),
    store_name: row.store_name,
    menu_item_id: Number(row.menu_item_id),
    menu_item_name: row.menu_item_name,
    inventory_item_id: Number(row.inventory_item_id),
    inventory_item_name: row.inventory_item_name,
    status: Number(row.has_stock) === 1 ? 'sold_out' : 'coming_soon'
  }));
}

export function summariseAvailability(rows: RecipeAvailabilityRow[]): Map<number, RecipeAvailabilityStatus> {
  const result = new Map<number, RecipeAvailabilityStatus>();
  for (const row of rows) {
    // Unconfigured stock outranks sold out because it needs admin action.
    if (row.status === 'coming_soon' || !result.has(row.menu_item_id)) result.set(row.menu_item_id, row.status);
  }
  return result;
}
