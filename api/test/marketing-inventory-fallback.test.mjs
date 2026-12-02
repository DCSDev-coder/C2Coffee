import test from 'node:test';
import assert from 'node:assert/strict';
import { tryConsumeMarketingDrinkInventory } from '../dist/services/marketing-drink-usage.js';

const input = { tenantId: 1, storeId: 1, usageId: 1,
  selections: [{ menuItemId: 10, quantity: 1 }], adminUserId: 1 };

for (const reason of ['marketing_recipe_required', 'marketing_stock_unavailable']) {
  test(`marketing usage can save when ${reason}`, async () => {
    const statements = [];
    const connection = {
      async query(sql) {
        statements.push(sql);
        if (sql.includes('inventory_menu_item_recipes')) {
          return [reason === 'marketing_recipe_required' ? [] : [
            { menu_item_id: 10, inventory_item_id: 20, quantity_per_menu_item: 1 },
          ]];
        }
        return [[]];
      },
    };
    assert.deepEqual(await tryConsumeMarketingDrinkInventory(connection, input),
      { status: 'skipped', reason });
    assert.ok(statements.includes('ROLLBACK TO SAVEPOINT marketing_inventory'));
    assert.equal(statements.at(-1), 'RELEASE SAVEPOINT marketing_inventory');
  });
}

test('database failures still reject the marketing transaction', async () => {
  const failure = new Error('database unavailable');
  const connection = { async query(sql) {
    if (sql.includes('inventory_menu_item_recipes')) throw failure;
    return [[]];
  } };
  await assert.rejects(tryConsumeMarketingDrinkInventory(connection, input), failure);
});
