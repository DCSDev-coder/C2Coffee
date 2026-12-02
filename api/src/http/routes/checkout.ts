import crypto from 'node:crypto';
import type {
  FastifyInstance
} from 'fastify';
import type {
  PoolConnection,
  ResultSetHeader,
  RowDataPacket
} from 'mysql2/promise';
import { z } from 'zod';

import { authenticateRequest } from '../../auth/guard.js';
import { env } from '../../config/env.js';
import { getUtcConnection, mysqlPool } from '../../db/mysql.js';
import { createUserNotification } from '../notifications.js';
import { processOrderLoyalty } from '../../services/loyalty.js';
import { awardReferralForCollectedOrder } from '../../services/referrals.js';
import { ApiError } from '../errors.js';
import { getBootstrapForUser } from './auth.js';
import { resolveOrderLifecycleStatus } from '../order-lifecycle.js';
import { getKualaLumpurDateParts } from '../../lib/kuala-lumpur-time.js';
import { deliverPushToStaff } from '../../services/push-delivery.js';
import { cancelChipPurchase, createChipPurchase, getChipPurchase, type ChipPaymentMethod } from '../../payments/chip-client.js';
import { resolveBaristaShiftAccess } from '../../services/barista-shift-access.js';
import { assertPaymentMethodNotUnderMaintenance } from '../../services/payment-service-notices.js';
import {
  consumeInventoryForOrder,
  releaseInventoryForOrder,
  reserveInventoryForOrder
} from '../../services/inventory.js';
import { restoreGiftCardForRefund } from '../../services/gift-cards.js';
import { autoReopenEmergencyClosures } from '../../services/outlet-emergency.js';
import { evaluateVoucherTopUpEligibility } from '../../services/voucher-topup-eligibility.js';
import { assertCustomerAccess } from '../../services/app-maintenance.js';
import { asChipPaymentMethods, loadTenantPaymentMethodSettings } from '../../services/payment-method-settings.js';
import { consumeEmployeeAllowance, currentEmployeeAllowancePeriod } from '../../services/employee-token-allowance.js';
import { allocateSubsidyEligibleDrinkTokens } from '../../services/subsidy-checkout-policy.js';
import { checkoutScheduledPrice, loadScheduledMobilePrices, voucherEligibleTotals, scheduledPriceVoucherDiscount } from '../../services/scheduled-mobile-pricing.js';
import type { ScheduledMobilePrice } from '../../services/scheduled-mobile-pricing.js';
import {
  cancelPromotionalAddonForOrder,
  fulfilPromotionalAddonForOrder,
  insertPromotionalAddonOrderLine,
  resolvePromotionalAddonForCheckout,
} from '../../services/promotional-addons.js';
import {
  normalizeCustomizationValue,
  resolveCustomizationTypeForGroup
} from './barista-menu-availability.js';

const PROMOTION_ADDON_CLIENT_CAPABILITY = 'promotion_addons_v1';

const createOrderSchema = z.object({
  store_id: z.coerce.number().int().positive(),
  payment_mode: z.enum(['token', 'direct']),
  payment_method: z.enum(['fpx', 'duitnow_qr', 'card', 'ewallet']).nullish(),
  applied_voucher_id: z.coerce.number().int().positive().nullish(),
  gift_card_code: z.string().trim().min(8).max(40).nullish(),
  client_capabilities: z.array(z.string().trim().max(80)).max(20).default([]).describe(PROMOTION_ADDON_CLIENT_CAPABILITY),
  selected_promotional_reward_menu_item_id: z.coerce.number().int().positive().nullish(),
  promotional_reward_declined: z.boolean().default(false),
  items: z
    .array(
      z.object({
        menu_item_id: z.coerce.number().int().positive(),
        quantity: z.coerce.number().int().min(1).max(20),
        expected_base_price_rm: z.coerce.number().min(0).optional(),
        expected_base_price_token: z.coerce.number().int().min(0).optional(),
        expected_schedule_id: z.coerce.number().int().positive().nullable().optional(),
        remarks: z.string().trim().max(500).nullish(),
        modifiers: z
          .array(
            z.object({
              group_name: z.string().trim().min(1).max(255),
              option_name: z.string().trim().min(1).max(255),
              price_delta_rm: z
                .union([z.string(), z.number()])
                .transform((value) => Number(value)),
              token_price_delta: z.coerce.number().int().min(-999).max(999).default(0),
              calorie_delta_kcal: z.coerce.number().int().min(-5000).max(5000).default(0),
              option_group_option_id: z.coerce.number().int().positive().nullish(),
              option_group_id: z.coerce.number().int().positive().nullish()
            })
          )
          .max(20)
          .default([])
      })
    )
    .min(1)
    .max(20)
}).superRefine((value, context) => {
  if (value.payment_mode === 'direct' && !value.payment_method) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['payment_method'],
      message: 'Choose a direct payment method.'
    });
  }
  if (value.payment_mode === 'token' && value.payment_method) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['payment_method'],
      message: 'Token checkout cannot include a direct payment method.'
    });
  }
});

type StoreRow = RowDataPacket & {
  id: number;
  tenant_id: number;
  name: string;
  pickup_lead_minutes: number;
  supports_pickup: number;
  status: 'active' | 'inactive';
  timezone: string;
  temporarily_closed: number;
  weekly_hours_json: unknown;
};

type LibraryOptionRow = RowDataPacket & {
  group_id: number;
  group_name: string;
  selection_type: 'single' | 'multi';
  min_select: number;
  max_select: number;
  is_required: number;
  option_id: number;
  option_name: string;
  price_delta_rm: string;
  token_price_delta: number;
  calorie_delta_kcal: number;
};

type LegacyCustomizationRow = RowDataPacket & {
  allow_choice_of_beans: number;
  allow_espresso_shot: number;
  allow_choice_of_milk: number;
  allow_choice_of_sweetness: number;
  allow_ice_level: number;
  allow_temperature: number;
  allow_sparkling_mixer: number;
  allow_order_type: number;
};

export type MenuItemRow = RowDataPacket & {
  id: number;
  category_id: number;
  code: string;
  name: string;
  base_price_rm: string;
  base_price_token: number;
  base_calories_kcal: number;
  is_available: number;
  is_handcrafted_drink: number;
  is_qualifying_cup: number;
  category_code: string;
  category_name: string;
  category_product_kind_code: string;
  subcategory_code: string | null;
  subcategory_name: string | null;
};

type TokenAccountRow = RowDataPacket & {
  balance_available: number;
  balance_reserved: number;
  balance_cap: number;
};

type OrderResponseRow = RowDataPacket & {
  id: number;
  order_ref: string;
  daily_order_number: number;
  status: string;
  payment_mode: string;
  final_total_rm: string;
  token_amount_charged: number;
};

type IdempotentOrderResponseRow = OrderResponseRow & {
  balance_available: number;
  balance_reserved: number;
  balance_cap: number;
  payment_status: string | null;
  payment_method: string | null;
  provider_bill_id: string | null;
  promotion_campaign_id: number | null;
  promotion_campaign_code: string | null;
  promotion_campaign_name: string | null;
  promotion_assignment_mode: 'customer_choice' | 'server_random' | null;
  promotion_reward_menu_item_id: number | null;
  promotion_reward_name: string | null;
  promotion_reward_image_url: string | null;
  promotion_price_rm: string | null;
  promotion_token_amount: number | null;
};

type OrderCollectRow = RowDataPacket & {
  id: number;
  user_id: number;
  order_ref: string;
  daily_order_number: number;
  status: string;
  payment_mode: string;
  final_total_rm: string;
  token_amount_charged: number;
  created_at: Date;
  paid_at: Date | null;
  accepted_at: Date | null;
  ready_at: Date | null;
  collected_at: Date | null;
};

export type AppliedVoucherRow = RowDataPacket & {
  id: number;
  user_id: number;
  status: 'active' | 'redeemed' | 'expired' | 'revoked';
  issued_by_type: 'system' | 'admin';
  issue_case_ref: string | null;
  tier_at_issue: string | null;
  expires_at: Date;
  template_id: number;
  template_tenant_id: number;
  template_code: string;
  template_name: string;
  voucher_type: string;
  discount_mode: 'fixed_rm' | 'percent_rm' | 'fixed_token' | 'free_drink' | 'free_option';
  discount_value: string;
  token_value: number | null;
  min_spend_rm: string | null;
  requires_drink_in_cart: number;
  eligible_scope_json: unknown;
  exclude_scope_json: unknown;
  template_is_active: number;
  template_valid_until: Date | null;
};

function customerPaymentCallbackUrl(): string {
  return `${env.PUBLIC_API_BASE_URL.replace(/\/+$/, '')}/payments/chip/callback`;
}

export async function assertTierVoucherStillEligible(
  connection: PoolConnection,
  voucher: AppliedVoucherRow
): Promise<void> {
  const isTierProgressReward = voucher.voucher_type === 'tier_reward' ||
    voucher.issue_case_ref?.startsWith('tier_claim:') === true ||
    voucher.issue_case_ref?.startsWith('tier_unlock:') === true;
  if (!isTierProgressReward) return;

  const [rows] = await connection.query<Array<RowDataPacket & { tier_code: string }>>(
    `
      SELECT tier_code
      FROM loyalty_tier_snapshots
      WHERE user_id = :userId
      ORDER BY effective_at DESC, id DESC
      LIMIT 1
    `,
    { userId: voucher.user_id }
  );
  const currentTierCode = rows[0]?.tier_code ?? null;
  if (!voucher.tier_at_issue || currentTierCode !== voucher.tier_at_issue) {
    throw new ApiError(
      400,
      'tier_reward_not_eligible',
      'This tier reward is no longer available for your current cup progress.'
    );
  }
}

function calculateTokenEquivalentDiscount(
  totalBeforeDiscountRm: number,
  tokenAmountCharged: number,
  discountRm: number
): number {
  if (totalBeforeDiscountRm <= 0 || tokenAmountCharged <= 0 || discountRm <= 0) {
    return 0;
  }

  return Math.min(
    tokenAmountCharged,
    Math.round(tokenAmountCharged * (discountRm / totalBeforeDiscountRm))
  );
}

type VoucherScopeSelection = {
  product_kind_codes: string[];
  subcategory_codes: string[];
  category_codes: string[];
  items: string[];
  option_group_id?: number | null;
  option_ids?: number[];
};

type VoucherPromotionRule = {
  kind: 'standard' | 'bundle';
  qualifying_quantity: number;
  reward_quantity: number;
  qualifying_scope: VoucherScopeSelection;
  reward_scope: VoucherScopeSelection;
};

export function parseVoucherScope(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === 'object') return value as Record<string, unknown>;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  return {};
}

export function isVoucherAvailableNow(
  scope: Record<string, unknown>,
  now = new Date(),
  birthdayMonthDay: string | null = null
): boolean {
  const schedule =
    scope.schedule && typeof scope.schedule === 'object'
      ? (scope.schedule as Record<string, unknown>)
      : null;

  if (!schedule) {
    return true;
  }

  const mode = String(schedule.mode || 'always').trim();
  if (mode === 'always') {
    return true;
  }

  const currentParts = getKualaLumpurDateParts(now);
  const currentDay = currentParts.weekday;
  const currentTime = `${currentParts.hour}:${currentParts.minute}`;
  const currentMonthDay = currentParts.monthDay;
  const activeDays = Array.isArray(schedule.activeDays)
    ? schedule.activeDays.map((day) => String(day))
    : [];
  const startTime = typeof schedule.startTime === 'string' ? schedule.startTime : '';
  const endTime = typeof schedule.endTime === 'string' ? schedule.endTime : '';
  const annualDate = typeof schedule.annualDate === 'string' ? schedule.annualDate : '';
  const monthlyDay = Number(schedule.monthlyDay ?? 0);

  if (
    mode === 'birthday' &&
    (!birthdayMonthDay || birthdayMonthDay.slice(0, 2) !== currentParts.month)
  ) {
    return false;
  }

  if (mode === 'weekly' && activeDays.length > 0 && !activeDays.includes(currentDay)) {
    return false;
  }

  if (mode === 'annual' && annualDate && annualDate !== currentMonthDay) {
    return false;
  }

  if (mode === 'monthly' && monthlyDay > 0 && monthlyDay !== Number(currentParts.day)) {
    return false;
  }

  if (startTime && currentTime < startTime) {
    return false;
  }

  if (endTime && currentTime > endTime) {
    return false;
  }

  return true;
}

function _stringScopeList(scope: Record<string, unknown>, keys: string[]): string[] {
  for (const key of keys) {
    const raw = scope[key];
    if (!Array.isArray(raw)) continue;
    return raw
      .map((value) => String(value ?? '').trim())
      .filter(Boolean);
  }

  return [];
}

function _normalizeValue(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function _resolveProductKindForCategory(productKindCode: string | null | undefined, categoryCode: string): string {
  const normalizedKind = _normalizeValue(String(productKindCode ?? ''));
  if (normalizedKind) {
    return normalizedKind;
  }

  switch (_normalizeValue(categoryCode)) {
    case 'coffee':
    case 'non coffee':
      return 'drink';
    case 'food':
      return 'food';
    case 'merchandise':
      return 'merchandise';
    case 'candles':
      return 'candle';
    default:
      return 'other';
  }
}

function _scopeSelectionFromScope(scope: Record<string, unknown>): VoucherScopeSelection {
  const items = _stringScopeList(scope, ['item_codes', 'items']).map(_normalizeValue);
  return {
    product_kind_codes: _stringScopeList(scope, ['product_kind_codes', 'product_kinds']).map(_normalizeValue),
    subcategory_codes: _stringScopeList(scope, ['subcategory_codes']).map(_normalizeValue),
    category_codes: _stringScopeList(scope, ['category_codes', 'categories']).map(_normalizeValue),
    items: items.length === 1 && items[0] === _normalizeValue('All Items') ? [] : items,
    option_group_id: scope.option_group_id == null ? null : Number(scope.option_group_id),
    option_ids: _stringScopeList(scope, ['option_ids']).map(Number).filter((id) => Number.isInteger(id) && id > 0)
  };
}

function _scopeSelectionFromRaw(value: unknown): VoucherScopeSelection {
  if (!value || typeof value !== 'object') {
    return {
      product_kind_codes: [],
      subcategory_codes: [],
      category_codes: [],
      items: [],
      option_group_id: null,
      option_ids: []
    };
  }

  const scope = value as Record<string, unknown>;
  const items = _stringScopeList(scope, ['item_codes', 'items']).map(_normalizeValue);
  return {
    product_kind_codes: _stringScopeList(scope, ['product_kind_codes', 'product_kinds']).map(_normalizeValue),
    subcategory_codes: _stringScopeList(scope, ['subcategory_codes']).map(_normalizeValue),
    category_codes: _stringScopeList(scope, ['category_codes', 'categories']).map(_normalizeValue),
    items: items.length === 1 && items[0] === _normalizeValue('All Items') ? [] : items,
    option_group_id: scope.option_group_id == null ? null : Number(scope.option_group_id),
    option_ids: _stringScopeList(scope, ['option_ids']).map(Number).filter((id) => Number.isInteger(id) && id > 0)
  };
}

export function parsePromotionRule(scope: Record<string, unknown>): VoucherPromotionRule {
  const rawRule =
    scope.promotion_rule && typeof scope.promotion_rule === 'object'
      ? (scope.promotion_rule as Record<string, unknown>)
      : {};
  const kind = String(rawRule.kind || 'standard').trim() === 'bundle' ? 'bundle' : 'standard';
  const qualifyingQuantity = Math.max(1, Number(rawRule.qualifying_quantity || 1) || 1);
  const rewardQuantity = Math.max(1, Number(rawRule.reward_quantity || 1) || 1);
  const fallbackScope = _scopeSelectionFromScope(scope);
  const qualifyingScope = _scopeSelectionFromRaw(rawRule.qualifying_scope);
  const rewardScope = _scopeSelectionFromRaw(rawRule.reward_scope);

  const hasQualifyingScope =
    qualifyingScope.product_kind_codes.length > 0 ||
    qualifyingScope.subcategory_codes.length > 0 ||
    qualifyingScope.category_codes.length > 0 ||
    qualifyingScope.items.length > 0 ||
    Boolean(qualifyingScope.option_group_id);
  const hasRewardScope =
    rewardScope.product_kind_codes.length > 0 ||
    rewardScope.subcategory_codes.length > 0 ||
    rewardScope.category_codes.length > 0 ||
    rewardScope.items.length > 0 ||
    Boolean(rewardScope.option_group_id);

  return {
    kind,
    qualifying_quantity: qualifyingQuantity,
    reward_quantity: rewardQuantity,
    qualifying_scope: hasQualifyingScope ? qualifyingScope : fallbackScope,
    reward_scope: kind === 'bundle' && hasRewardScope ? rewardScope : hasQualifyingScope ? qualifyingScope : fallbackScope
  };
}

function _scopeMatchesMenuItem(scope: VoucherScopeSelection, menuItem: MenuItemRow): boolean {
  const menuItemCode = _normalizeValue(menuItem.code);
  const menuItemName = _normalizeValue(menuItem.name);
  const subcategoryCode = _normalizeValue(menuItem.subcategory_code ?? '');
  const categoryCode = _normalizeValue(menuItem.category_code);
  const productKindCode = _resolveProductKindForCategory(
    menuItem.category_product_kind_code,
    menuItem.category_code
  );

  const itemCodes = new Set(scope.items.map(_normalizeValue));
  const subcategoryCodes = new Set(scope.subcategory_codes.map(_normalizeValue));
  const categoryCodes = new Set(scope.category_codes.map(_normalizeValue));
  const productKindCodes = new Set(scope.product_kind_codes.map(_normalizeValue));

  const hasExplicitScope =
    itemCodes.size > 0 ||
    subcategoryCodes.size > 0 ||
    categoryCodes.size > 0 ||
    productKindCodes.size > 0;

  if (!hasExplicitScope) {
    return true;
  }

  // The admin UI progressively narrows a scope from menu kind to type to
  // individual item. Honour the narrowest configured filter. Item names are
  // accepted for existing admin-created vouchers; codes remain supported.
  if (itemCodes.size > 0) {
    return itemCodes.has(menuItemCode) || itemCodes.has(menuItemName);
  }

  if (subcategoryCodes.size > 0) {
    return subcategoryCodes.has(subcategoryCode);
  }

  if (categoryCodes.size > 0) {
    return categoryCodes.has(categoryCode);
  }

  return productKindCodes.has(productKindCode);
}

export function collectMatchedUnits(
  scope: VoucherScopeSelection,
  normalizedItems: Array<{
    payload: z.infer<typeof createOrderSchema>['items'][number];
    menuItem: MenuItemRow;
    basePriceRm: number;
    tokenPrice: number;
    modifierRm: number;
    modifierTokens: number;
  }>
) {
  const units: Array<{
    payload: z.infer<typeof createOrderSchema>['items'][number];
    menuItem: MenuItemRow;
    basePriceRm: number;
    tokenPrice: number;
    modifierRm: number;
    modifierTokens: number;
  }> = [];

  for (const item of normalizedItems) {
    if (!_scopeMatchesMenuItem(scope, item.menuItem)) {
      continue;
    }

    for (let index = 0; index < item.payload.quantity; index += 1) {
      units.push(item);
    }
  }

  return units;
}

export function collectMatchedOptionUnits(
  scope: VoucherScopeSelection,
  normalizedItems: Array<{
    payload: z.infer<typeof createOrderSchema>['items'][number];
    menuItem: MenuItemRow;
    basePriceRm: number;
    tokenPrice: number;
    modifierRm: number;
    modifierTokens: number;
  }>
) {
  const optionGroupId = Number(scope.option_group_id || 0);
  const optionIds = new Set((scope.option_ids || []).map((id) => Number(id)));
  if (!optionGroupId) return [];

  const units: Array<{
    priceRm: number;
    priceTokens: number;
    itemName: string;
    optionName: string;
  }> = [];
  for (const item of normalizedItems) {
    if (!_scopeMatchesMenuItem(scope, item.menuItem)) continue;
    for (const modifier of item.payload.modifiers || []) {
      const optionId = Number(modifier.option_group_option_id || 0);
      const groupIdFromModifier = Number(modifier.option_group_id || 0);
      if (!optionId || groupIdFromModifier !== optionGroupId || optionIds.size > 0 && !optionIds.has(optionId)) continue;
      // The checkout canonicalisation has already verified these values.
      units.push({
        priceRm: Math.max(0, normalizeMoney(modifier.price_delta_rm)),
        priceTokens: Math.max(0, Number(modifier.token_price_delta) || 0),
        itemName: item.menuItem.name,
        optionName: modifier.option_name,
      });
    }
  }
  return units;
}

export async function registerCheckoutRoutes(
  app: FastifyInstance
): Promise<void> {
  app.post('/v1/orders', { preHandler: authenticateRequest }, async (request) => {
    await assertCustomerAccess(request.auth.userId);
    const payload = createOrderSchema.parse(request.body);
    const idempotencyKey = _readCheckoutIdempotencyKey(request.headers['idempotency-key']);

    if (idempotencyKey) {
      const existingResponse = await _findIdempotentCheckoutResponse(
        request.auth.userId,
        idempotencyKey
      );
      if (existingResponse) return existingResponse;
    }

    const connection = await getUtcConnection();
    let committed = false;

    try {
      await connection.beginTransaction();

      // A customer must resolve the existing direct-payment attempt before
      // opening another checkout. This prevents duplicate unpaid orders and
      // competing CHIP payment windows. The customer can explicitly cancel
      // the pending order first, which closes the provider attempt and
      // releases its reservation.
      const [pendingPaymentOrders] = await connection.execute<Array<RowDataPacket & {
        id: number;
        order_ref: string;
      }>>(
        `SELECT o.id, o.order_ref
           FROM orders o
          WHERE o.user_id = :userId
            AND o.payment_mode = 'direct'
            AND o.status = 'pending_payment'
          ORDER BY o.id DESC
          LIMIT 1
          FOR UPDATE`,
        { userId: request.auth.userId }
      );
      if (pendingPaymentOrders[0]) {
        throw new ApiError(
          409,
          'pending_payment_order_exists',
          'Complete or cancel your existing payment before placing another order.'
        );
      }

      await autoReopenEmergencyClosures(connection, payload.store_id);
      const store = await _loadStore(connection, payload.store_id);
      if (!store || store.status !== 'active' || store.supports_pickup !== 1) {
        throw new ApiError(404, 'store_not_found', 'Store was not found.');
      }
      const shiftAccess = await resolveBaristaShiftAccess(connection, {
        tenantId: store.tenant_id,
        tenantCode: '',
        storeId: store.id,
      });
      if (!shiftAccess.can_prepare_orders) {
        throw new ApiError(409, 'store_closed', shiftAccess.message);
      }

      const bootstrap = await getBootstrapForUser(request.auth.userId, connection);
      const menuItems = await loadCheckoutMenuItems(
        connection,
        payload.store_id,
        payload.items.map((item) => item.menu_item_id),
        bootstrap.tier
      );

      const itemsById = new Map(menuItems.map((item) => [item.id, item]));
      const supportsScheduledPrices = payload.client_capabilities.includes('scheduled_mobile_prices_v1');
      const scheduledPrices = supportsScheduledPrices
        ? await loadScheduledMobilePrices(connection, payload.store_id, new Date())
        : new Map<number, ScheduledMobilePrice>();
      const pickupSlot = new Date(Date.now() + store.pickup_lead_minutes * 60 * 1000);
      const isTokenCheckout = payload.payment_mode === 'token';
      const usesRestrictedCredit = payload.applied_voucher_id != null || Boolean(payload.gift_card_code?.trim());

      let subtotalRm = 0;
      let modifierTotalRm = 0;
      let tokenAmountCharged = 0;
      let drinkTokenAmount = 0;

      const normalizedItems = [] as Array<{
        payload: z.infer<typeof createOrderSchema>['items'][number];
        menuItem: MenuItemRow;
        basePriceRm: number;
        tokenPrice: number;
        modifierRm: number;
        modifierTokens: number;
        baseCalories: number;
        modifierCalories: number;
        specialPriceActive: boolean;
      }>;
      for (const item of payload.items) {
        const menuItem = itemsById.get(item.menu_item_id);
        if (!menuItem || menuItem.is_available !== 1) {
          throw new ApiError(
            400,
            'menu_item_not_available',
            'This item is unavailable.'
          );
        }

        const scheduledPrice = checkoutScheduledPrice(supportsScheduledPrices, scheduledPrices.get(menuItem.id));
        const basePriceRm = scheduledPrice ? Number(scheduledPrice.priceRm) : Number(menuItem.base_price_rm);
        const tokenPrice = scheduledPrice ? scheduledPrice.priceTokens : menuItem.base_price_token;
        if (supportsScheduledPrices &&
          (item.expected_base_price_rm == null || item.expected_base_price_token == null ||
           Math.round(item.expected_base_price_rm * 100) !== Math.round(basePriceRm * 100) ||
           item.expected_base_price_token !== tokenPrice ||
           (item.expected_schedule_id ?? null) !== (scheduledPrice?.scheduleId ?? null))) {
          throw new ApiError(409, 'mobile_price_changed', 'An item price has changed. Refresh your cart and review the total before ordering.');
        }
        if (!Number.isInteger(tokenPrice) || tokenPrice < 0) {
          throw new ApiError(
            400,
            'token_price_not_available',
            'This item is unavailable.'
          );
        }

        const verifiedModifiers = await verifyCheckoutModifiers(
          connection,
          store.tenant_id,
          menuItem.id,
          item.modifiers,
          payload.store_id
        );
        const normalizedPayload = { ...item, modifiers: verifiedModifiers };
        const modifierRm = verifiedModifiers.reduce(
          (sum, modifier) => sum + normalizeMoney(modifier.price_delta_rm),
          0
        );
        const modifierTokens = verifiedModifiers.reduce(
          (sum, modifier) => sum + modifier.token_price_delta,
          0
        );
        const modifierCalories = verifiedModifiers.reduce(
          (sum, modifier) => sum + modifier.calorie_delta_kcal,
          0
        );

        subtotalRm += basePriceRm * item.quantity;
        modifierTotalRm += modifierRm * item.quantity;
        if (isTokenCheckout) {
          // A configured deduction may make one item free, but it must never
          // create negative spend or discount another item in the same order.
          const lineTokens = Math.max(0, tokenPrice + modifierTokens) * item.quantity;
          tokenAmountCharged += lineTokens;
          const isDrinkItem =
            String(menuItem.category_product_kind_code).toLowerCase() === 'drink' ||
            Number(menuItem.is_handcrafted_drink) === 1;
          if (isDrinkItem) {
            drinkTokenAmount += lineTokens;
          }
        }

        normalizedItems.push({
          payload: normalizedPayload,
          menuItem,
          basePriceRm,
          tokenPrice,
          modifierRm,
          modifierTokens,
          baseCalories: menuItem.base_calories_kcal,
          modifierCalories,
          specialPriceActive: scheduledPrice != null
        });
      }

      let appliedVoucher: AppliedVoucherRow | null = null;
      let discountRm = 0;
      let discountTokens = 0;
      let voucherRewardSummary: string | null = null;
      const totalBeforeDiscountRm = subtotalRm + modifierTotalRm;

      if (payload.applied_voucher_id) {
        const [voucherRows] = await connection.query<Array<AppliedVoucherRow>>(
          `
            SELECT
              uv.id,
              uv.user_id,
              uv.status,
              uv.issued_by_type,
              uv.issue_case_ref,
              uv.tier_at_issue,
              uv.expires_at,
              vt.id AS template_id,
              vt.tenant_id AS template_tenant_id,
              vt.code AS template_code,
              vt.name AS template_name,
              vt.voucher_type,
              vt.discount_mode,
              CAST(vt.discount_value AS CHAR) AS discount_value,
              vt.token_value,
              CAST(vt.min_spend_rm AS CHAR) AS min_spend_rm,
              vt.requires_drink_in_cart,
              vt.eligible_scope_json,
              vt.exclude_scope_json,
              vt.is_active AS template_is_active,
              vt.valid_until AS template_valid_until
            FROM user_vouchers uv
            JOIN voucher_templates vt ON vt.id = uv.voucher_template_id
            WHERE uv.id = :voucherId AND uv.user_id = :userId
            LIMIT 1
            FOR UPDATE
          `,
          {
            voucherId: payload.applied_voucher_id,
            userId: request.auth.userId
          }
        );

        appliedVoucher = voucherRows[0] ?? null;
        if (!appliedVoucher || appliedVoucher.status !== 'active') {
          throw new ApiError(
            400,
            'voucher_not_active',
            'Selected voucher is not active or has already been used.'
          );
        }

        if (appliedVoucher.template_is_active !== 1) {
          throw new ApiError(
            400,
            'voucher_not_active',
            'Selected voucher is no longer available.'
          );
        }

        // A customer can belong to more than one tenant. A voucher is only
        // redeemable at the tenant that owns its template, never at another
        // tenant's store.
        if (Number(appliedVoucher.template_tenant_id) !== store.tenant_id) {
          throw new ApiError(
            400,
            'voucher_store_mismatch',
            'Selected voucher is not valid at this store.'
          );
        }

        if (new Date(appliedVoucher.expires_at).getTime() < Date.now()) {
          throw new ApiError(
            400,
            'voucher_expired',
            'Selected voucher has expired.'
          );
        }

        await assertTierVoucherStillEligible(connection, appliedVoucher);

        const voucherScope = parseVoucherScope(appliedVoucher.eligible_scope_json);
        const topUpEligibility = evaluateVoucherTopUpEligibility({
          scope: voucherScope,
          templateId: Number(appliedVoucher.template_id),
          issueCaseRef: appliedVoucher.issue_case_ref,
          issuedByType: appliedVoucher.issued_by_type
        });
        if (!topUpEligibility.eligible) {
          throw new ApiError(
            400,
            'voucher_topup_not_qualified',
            topUpEligibility.unavailableReason ?? 'Complete the required top-up before using this voucher.'
          );
        }
        const rawPaymentModes = voucherScope.payment_modes ?? voucherScope.payment_mode;
        const paymentModes = Array.isArray(rawPaymentModes)
          ? rawPaymentModes.map((value) => String(value ?? '').trim().toLowerCase())
          : [rawPaymentModes == null
            ? (appliedVoucher.discount_mode === 'fixed_token' ? 'token' : 'both')
            : String(rawPaymentModes).trim().toLowerCase()];
        const checkoutPaymentMode = isTokenCheckout ? 'token' : 'direct';
        if (!paymentModes.includes('both') && !paymentModes.includes(checkoutPaymentMode)) {
          throw new ApiError(
            400,
            'voucher_payment_mode_not_supported',
            `Selected voucher is not valid for ${checkoutPaymentMode === 'token' ? 'C2 Credit' : 'direct RM'} checkout.`
          );
        }
        const promotionRule = parsePromotionRule(voucherScope);
        const isTierBirthdayReward = appliedVoucher.issue_case_ref?.startsWith('tier_birthday:') ?? false;
        const voucherSchedule =
          voucherScope.schedule && typeof voucherScope.schedule === 'object'
            ? (voucherScope.schedule as Record<string, unknown>)
            : null;
        const voucherMode = String(voucherSchedule?.mode || 'always').trim();
        const isBirthdayVoucher = isTierBirthdayReward ||
          appliedVoucher.voucher_type === 'birthday_treat' ||
          voucherMode === 'birthday';

        if (
          !isBirthdayVoucher &&
          appliedVoucher.template_valid_until !== null &&
          new Date(appliedVoucher.template_valid_until).getTime() <= Date.now()
        ) {
          throw new ApiError(
            400,
            'voucher_expired',
            'Selected voucher campaign has ended.'
          );
        }
        let customerBirthdayMonthDay: string | null = null;

        if (isBirthdayVoucher) {
          const [birthdayRows] = await connection.query<
            Array<RowDataPacket & { birthday_month_day: string | null }>
          >(
            `
              SELECT DATE_FORMAT(up.birthday, '%m-%d') AS birthday_month_day
              FROM users u
              LEFT JOIN user_profiles up ON up.user_id = u.id
              WHERE u.id = :userId
              LIMIT 1
            `,
            { userId: request.auth.userId }
          );

          customerBirthdayMonthDay = birthdayRows[0]?.birthday_month_day ?? null;
        }

        const birthdayEligible = !isBirthdayVoucher || Boolean(
          customerBirthdayMonthDay &&
          customerBirthdayMonthDay.slice(0, 2) === getKualaLumpurDateParts().month
        );
        if (!birthdayEligible || !isVoucherAvailableNow(voucherScope, new Date(), customerBirthdayMonthDay)) {
          throw new ApiError(
            400,
            'voucher_not_available_now',
            'Selected voucher is outside of its active promotion time.'
          );
        }

        const eligibleItems = normalizedItems.filter((item) => !item.specialPriceActive);
        const qualifyingUnits = collectMatchedUnits(promotionRule.qualifying_scope, eligibleItems);
        const rewardUnits = collectMatchedUnits(promotionRule.reward_scope, eligibleItems);
        const rewardOptionUnits = appliedVoucher.discount_mode === 'free_option'
          ? collectMatchedOptionUnits(promotionRule.reward_scope, eligibleItems)
          : [];
        const eligibleTotals = voucherEligibleTotals(eligibleItems.map((item) => ({
          specialPriceActive: false, quantity: item.payload.quantity, basePriceRm: item.basePriceRm,
          modifierRm: item.modifierRm, tokenPrice: item.tokenPrice, modifierTokens: item.modifierTokens
        })));
        const hasSpecialPricedItems = eligibleItems.length !== normalizedItems.length;

        if (
          qualifyingUnits.length < promotionRule.qualifying_quantity ||
          (appliedVoucher.discount_mode === 'free_option'
            ? rewardOptionUnits.length === 0
            : rewardUnits.length === 0)
        ) {
          throw new ApiError(
            400,
            'voucher_not_applicable_to_cart',
            'Selected voucher does not match the current cart items.'
          );
        }

        if (appliedVoucher.min_spend_rm !== null) {
          const minSpend = Number(appliedVoucher.min_spend_rm);
          if (!isNaN(minSpend) && minSpend > 0 && eligibleTotals.rm < minSpend) {
            throw new ApiError(
              400,
              'voucher_min_spend_not_met',
              `Minimum spend requirement of RM ${minSpend.toFixed(2)} is not met.`
            );
          }
        }

        const rewardableUnits = rewardUnits
          .slice()
          .sort(
            (a, b) =>
              (b.basePriceRm + b.modifierRm) - (a.basePriceRm + a.modifierRm) ||
              Math.max(0, b.tokenPrice + b.modifierTokens) - Math.max(0, a.tokenPrice + a.modifierTokens)
          )
          .slice(0, promotionRule.reward_quantity);

        if (rewardableUnits.length < promotionRule.reward_quantity) {
          if (appliedVoucher.discount_mode === 'free_option' && rewardOptionUnits.length >= promotionRule.reward_quantity) {
            // Option rewards are validated and priced below; they do not require a whole free item.
          } else {
          throw new ApiError(
            400,
            'voucher_not_applicable_to_cart',
            'Selected voucher does not match the current cart items.'
          );
          }
        }

        if (!hasSpecialPricedItems && appliedVoucher.discount_mode === 'fixed_rm') {
          discountRm = Math.min(totalBeforeDiscountRm, Number(appliedVoucher.discount_value));
          if (isTokenCheckout) discountTokens = calculateTokenEquivalentDiscount(totalBeforeDiscountRm, tokenAmountCharged, discountRm);
        } else if (!hasSpecialPricedItems && appliedVoucher.discount_mode === 'percent_rm') {
          discountRm = Math.min(totalBeforeDiscountRm, totalBeforeDiscountRm * (Number(appliedVoucher.discount_value) / 100));
          if (isTokenCheckout) discountTokens = calculateTokenEquivalentDiscount(totalBeforeDiscountRm, tokenAmountCharged, discountRm);
        } else if (appliedVoucher.discount_mode === 'fixed_rm') {
          const discount = scheduledPriceVoucherDiscount(eligibleTotals, 'fixed_rm', Number(appliedVoucher.discount_value), isTokenCheckout);
          discountRm = discount.rm;
          discountTokens = discount.tokens;
        } else if (appliedVoucher.discount_mode === 'percent_rm') {
          const discount = scheduledPriceVoucherDiscount(eligibleTotals, 'percent_rm', Number(appliedVoucher.discount_value), isTokenCheckout);
          discountRm = discount.rm;
          discountTokens = discount.tokens;
        } else if (appliedVoucher.discount_mode === 'fixed_token') {
          const tokenDiscountVal = appliedVoucher.token_value ?? Math.round(Number(appliedVoucher.discount_value));
          discountTokens = Math.min(eligibleTotals.tokens, tokenDiscountVal);
        } else if (appliedVoucher.discount_mode === 'free_drink') {
          const rewardCounts = new Map<string, number>();
          for (const unit of rewardableUnits) {
            rewardCounts.set(
              unit.menuItem.name,
              (rewardCounts.get(unit.menuItem.name) ?? 0) + 1
            );
          }
          voucherRewardSummary = Array.from(rewardCounts.entries())
            .map(([name, quantity]) => `${quantity}x ${name}`)
            .join(', ');
          if (isTokenCheckout) {
            discountTokens = rewardableUnits.reduce(
              (sum, unit) => sum + Math.max(0, unit.tokenPrice + unit.modifierTokens),
              0
            );
          } else {
            discountRm = rewardableUnits.reduce(
              (sum, unit) => sum + unit.basePriceRm + unit.modifierRm,
              0
            );
          }
        } else if (appliedVoucher.discount_mode === 'free_option') {
          const rewardableOptions = rewardOptionUnits
            .slice()
            .sort((a, b) => b.priceRm - a.priceRm || b.priceTokens - a.priceTokens)
            .slice(0, promotionRule.reward_quantity);
          voucherRewardSummary = rewardableOptions
            .map((option) => `${option.optionName} on ${option.itemName}`)
            .join(', ');
          if (isTokenCheckout) {
            discountTokens = rewardableOptions.reduce((sum, option) => sum + option.priceTokens, 0);
          } else {
            discountRm = rewardableOptions.reduce((sum, option) => sum + option.priceRm, 0);
          }
        }
      }

      if (isTokenCheckout) {
        tokenAmountCharged = Math.max(0, tokenAmountCharged - discountTokens);
        drinkTokenAmount = usesRestrictedCredit
          ? 0
          : allocateSubsidyEligibleDrinkTokens({
              totalTokens: tokenAmountCharged,
              drinkTokens: drinkTokenAmount,
              priorDeductions: discountTokens
            });
      }

      const promotion = await resolvePromotionalAddonForCheckout(connection, {
        tenantId: store.tenant_id,
        storeId: payload.store_id,
        paymentMode: payload.payment_mode,
        channel: 'mobile',
        clientCapabilities: payload.client_capabilities,
        selectedRewardMenuItemId: payload.selected_promotional_reward_menu_item_id ?? null,
        declined: payload.promotional_reward_declined,
        items: normalizedItems.map((item) => ({
          menu_item_id: item.menuItem.id,
          category_id: item.menuItem.category_id,
          product_kind_code: item.menuItem.category_product_kind_code,
          quantity: item.payload.quantity,
          line_type: 'sale',
        })),
      });
      if (promotion) {
        subtotalRm = normalizeMoney(subtotalRm + promotion.priceRm);
        if (isTokenCheckout) tokenAmountCharged += promotion.tokenAmount;
      }

      discountRm = normalizeMoney(discountRm);
      let finalTotalRm = Math.max(
        0,
        normalizeMoney(totalBeforeDiscountRm - discountRm + (promotion?.priceRm ?? 0))
      );
      let appliedGiftCard: { id: number; currency: 'rm' | 'token'; remainingAmount: number; code: string } | null = null;
      let giftCardAmountRm = 0;
      let giftCardTokenAmount = 0;

      if (payload.gift_card_code) {
        const [giftCardRows] = await connection.execute<Array<RowDataPacket & { id: number; currency: 'rm' | 'token'; remaining_amount: string; code: string }>>(
          `SELECT id, currency, CAST(remaining_amount AS CHAR) AS remaining_amount, code
             FROM gift_cards
            WHERE code = :code
              AND recipient_user_id = :userId
              AND claimed_at IS NOT NULL
              AND tenant_id = :tenantId
              AND status = 'active'
              AND (expires_at IS NULL OR expires_at > UTC_TIMESTAMP())
            LIMIT 1 FOR UPDATE`,
          { code: payload.gift_card_code.toUpperCase(), userId: request.auth.userId, tenantId: store.tenant_id }
        );
        const giftCard = giftCardRows[0];
        if (!giftCard || Number(giftCard.remaining_amount) <= 0) {
          throw new ApiError(400, 'gift_card_unavailable', 'That gift card is unavailable, empty, or belongs to another customer.');
        }
        appliedGiftCard = { id: Number(giftCard.id), currency: giftCard.currency, remainingAmount: Number(giftCard.remaining_amount), code: giftCard.code };
        if (giftCard.currency === 'token') {
          if (!isTokenCheckout) throw new ApiError(400, 'gift_card_currency_mismatch', 'A token gift card can only be used with token checkout.');
          giftCardTokenAmount = Math.min(tokenAmountCharged, Math.floor(appliedGiftCard.remainingAmount));
          tokenAmountCharged -= giftCardTokenAmount;
          drinkTokenAmount = 0;
        } else {
          if (isTokenCheckout) throw new ApiError(400, 'gift_card_currency_mismatch', 'An RM gift card can only be used with RM checkout.');
          giftCardAmountRm = Math.min(finalTotalRm, appliedGiftCard.remainingAmount);
          finalTotalRm = normalizeMoney(finalTotalRm - giftCardAmountRm);
        }
      }
      const directPaymentRequired = !isTokenCheckout && finalTotalRm > 0;
      const orderPaid = isTokenCheckout || !directPaymentRequired;

      const dailyOrderNumber = await _allocateDailyOrderNumber(
        connection,
        payload.store_id
      );
      const orderRef = _generateOrderRef();

      const [orderResult] = await connection.execute<ResultSetHeader>(
        `
          INSERT INTO orders (
            order_ref,
            checkout_idempotency_key,
            daily_order_number,
            user_id,
            store_id,
            status,
            payment_mode,
            subtotal_rm,
            modifier_total_rm,
            discount_total_rm,
            voucher_discount_tokens,
            voucher_reward_summary,
            voucher_name_snapshot,
            voucher_code_snapshot,
            voucher_type_snapshot,
            voucher_discount_mode_snapshot,
            final_total_rm,
            token_amount_charged,
            employee_allowance_tokens_used,
            voucher_id,
            gift_card_id,
            gift_card_amount_rm,
            gift_card_token_amount,
            pickup_slot_at,
            paid_at,
            created_at
          )
          VALUES (
            :orderRef,
            :checkoutIdempotencyKey,
            :dailyOrderNumber,
            :userId,
            :storeId,
            :orderStatus,
            :paymentMode,
            :subtotalRm,
            :modifierTotalRm,
            :discountTotalRm,
            :voucherDiscountTokens,
            :voucherRewardSummary,
            :voucherNameSnapshot,
            :voucherCodeSnapshot,
            :voucherTypeSnapshot,
            :voucherDiscountModeSnapshot,
            :finalTotalRm,
            :tokenAmountCharged,
            0,
            :voucherId,
            :giftCardId,
            :giftCardAmountRm,
            :giftCardTokenAmount,
            :pickupSlotAt,
            :paidAt,
            UTC_TIMESTAMP()
          )
        `,
        {
          orderRef,
          checkoutIdempotencyKey: idempotencyKey,
          dailyOrderNumber,
          userId: request.auth.userId,
          storeId: payload.store_id,
          subtotalRm: subtotalRm.toFixed(2),
          modifierTotalRm: modifierTotalRm.toFixed(2),
          discountTotalRm: discountRm.toFixed(2),
          voucherDiscountTokens: discountTokens,
          voucherRewardSummary,
          voucherNameSnapshot: appliedVoucher?.template_name ?? null,
          voucherCodeSnapshot: appliedVoucher?.template_code ?? null,
          voucherTypeSnapshot: appliedVoucher?.voucher_type ?? null,
          voucherDiscountModeSnapshot: appliedVoucher?.discount_mode ?? null,
          finalTotalRm: finalTotalRm.toFixed(2),
          tokenAmountCharged,
          voucherId: appliedVoucher ? appliedVoucher.id : null,
          giftCardId: appliedGiftCard?.id ?? null,
          giftCardAmountRm: giftCardAmountRm.toFixed(2),
          giftCardTokenAmount,
          pickupSlotAt: _formatMySqlDateTime(pickupSlot),
            orderStatus: orderPaid ? 'paid' : 'pending_payment',
          paymentMode: payload.payment_mode,
            paidAt: orderPaid ? new Date() : null
        }
      );

      const orderId = orderResult.insertId;

      if (appliedGiftCard && (giftCardAmountRm > 0 || giftCardTokenAmount > 0)) {
        const usedAmount = appliedGiftCard.currency === 'rm' ? giftCardAmountRm : giftCardTokenAmount;
        const balanceAfter = normalizeMoney(appliedGiftCard.remainingAmount - usedAmount);
        await connection.execute(
          `UPDATE gift_cards
              SET remaining_amount = :balanceAfter,
                  status = CASE WHEN :balanceAfter = 0 THEN 'depleted' ELSE 'active' END,
                  updated_at = UTC_TIMESTAMP()
            WHERE id = :giftCardId AND status = 'active'`,
          { giftCardId: appliedGiftCard.id, balanceAfter }
        );
        await connection.execute(
          `INSERT INTO gift_card_transactions (gift_card_id, transaction_type, amount, balance_after, order_id, actor_user_id, remarks, created_at)
           VALUES (:giftCardId, 'redeemed', :amount, :balanceAfter, :orderId, :userId, :remarks, UTC_TIMESTAMP())`,
          { giftCardId: appliedGiftCard.id, amount: usedAmount, balanceAfter, orderId, userId: request.auth.userId, remarks: `Checkout gift card ${appliedGiftCard.code}` }
        );
      }

      // A customer becomes visible to the store tenant as soon as an order is placed.
      await connection.execute(
        `
          INSERT IGNORE INTO customer_tenant_memberships (tenant_id, user_id)
          SELECT tenant_id, :userId
          FROM stores
          WHERE id = :storeId
        `,
        { userId: request.auth.userId, storeId: payload.store_id }
      );

      for (const item of normalizedItems) {
        const lineSubtotalRm = (item.basePriceRm + item.modifierRm) * item.payload.quantity;
        const lineTokenAmount = isTokenCheckout
          ? Math.max(0, item.tokenPrice + item.modifierTokens) * item.payload.quantity
          : null;

        const [itemResult] = await connection.execute<ResultSetHeader>(
          `
            INSERT INTO order_items (
              order_id,
              menu_item_id,
              item_name_snapshot,
              base_price_rm_snapshot,
              token_price_snapshot,
              base_calories_kcal_snapshot,
              quantity,
              line_subtotal_rm,
              line_token_amount,
              is_qualifying_cup
            )
            VALUES (
              :orderId,
              :menuItemId,
              :itemNameSnapshot,
              :basePriceSnapshot,
              :tokenPriceSnapshot,
              :baseCaloriesSnapshot,
              :quantity,
              :lineSubtotalRm,
              :lineTokenAmount,
              :isQualifyingCup
            )
          `,
          {
            orderId,
            menuItemId: item.menuItem.id,
            itemNameSnapshot: item.menuItem.name,
            basePriceSnapshot: item.basePriceRm.toFixed(2),
            tokenPriceSnapshot: item.tokenPrice,
            baseCaloriesSnapshot: item.baseCalories,
            quantity: item.payload.quantity,
            lineSubtotalRm: lineSubtotalRm.toFixed(2),
            lineTokenAmount,
            isQualifyingCup: item.menuItem.is_qualifying_cup
          }
        );

        for (const modifier of item.payload.modifiers) {
          await connection.execute(
            `
              INSERT INTO order_item_modifiers (
                order_item_id,
                option_group_option_id,
                modifier_group_name_snapshot,
                modifier_option_name_snapshot,
                price_delta_rm_snapshot,
                token_price_delta_snapshot
                ,calorie_delta_kcal_snapshot
              )
              VALUES (
                :orderItemId,
                :optionGroupOptionId,
                :groupName,
                :optionName,
                :priceDeltaRm,
                :tokenPriceDelta
                ,:calorieDeltaKcal
              )
            `,
            {
              orderItemId: itemResult.insertId,
              optionGroupOptionId: modifier.option_group_option_id ?? null,
              groupName: modifier.group_name,
              optionName: modifier.option_name,
              priceDeltaRm: normalizeMoney(modifier.price_delta_rm).toFixed(2),
              tokenPriceDelta: modifier.token_price_delta
              ,calorieDeltaKcal: modifier.calorie_delta_kcal
            }
          );
        }

        if (item.payload.remarks) {
          await connection.execute(
            `
              INSERT INTO order_item_modifiers (
                order_item_id,
                modifier_group_name_snapshot,
                modifier_option_name_snapshot,
                price_delta_rm_snapshot,
                token_price_delta_snapshot
              )
              VALUES (
                :orderItemId,
                'Remarks',
                :remarks,
                0,
                0
              )
            `,
            {
              orderItemId: itemResult.insertId,
              remarks: item.payload.remarks
            }
          );
        }
      }

      if (promotion) {
        await insertPromotionalAddonOrderLine(connection, orderId, payload.store_id, promotion);
      }

      // Hold recipe stock before payment leaves the checkout flow. The hold is
      // consumed only after collection and released if payment cannot start.
      await reserveInventoryForOrder(connection, orderId);

      // A direct Android printer receives a durable job only after the order is
      // fully stored. No printer failure can roll back a paid checkout.
      const [directPrinters] = orderPaid
        ? await connection.execute<RowDataPacket[]>(
        `SELECT pt.id, pt.tenant_code FROM printer_targets pt
         JOIN stores s ON s.id = :storeId
         JOIN admin_tenants t ON t.id = s.tenant_id
         WHERE pt.tenant_code = t.code AND pt.store_id = s.id
           AND pt.delivery_mode = 'android_direct' AND pt.status = 'connected'
           AND pt.is_default = 1 AND pt.network_host IS NOT NULL
           AND pt.network_port IS NOT NULL AND pt.direct_print_device_key IS NOT NULL
         LIMIT 1`,
        { storeId: payload.store_id }
      )
        : [[] as RowDataPacket[], []];
      if (orderPaid && directPrinters[0]) {
        await connection.execute(
          `INSERT INTO print_jobs (
            job_ref, tenant_code, order_id, printer_target_id, requested_by_admin_user_id, request_type
          ) VALUES (:jobRef, :tenantCode, :orderId, :printerTargetId, NULL, 'original')`,
          { jobRef: crypto.randomUUID(), tenantCode: directPrinters[0].tenant_code, orderId, printerTargetId: directPrinters[0].id }
        );
      }

      await connection.execute(
        `
          INSERT INTO order_status_history (
            order_id,
            from_status,
            to_status,
            changed_by_type,
            changed_by_id,
            reason,
            created_at
          )
          VALUES (
            :orderId,
            NULL,
            :toStatus,
            'customer',
            :userId,
            :reason,
            UTC_TIMESTAMP()
          )
        `,
        {
          orderId,
          toStatus: orderPaid ? 'paid' : 'pending_payment',
          userId: request.auth.userId,
          reason: isTokenCheckout
            ? 'Token checkout completed in app.'
            : 'Direct payment checkout created; awaiting CHIP confirmation.'
        }
      );

      if (appliedVoucher && orderPaid) {
        await connection.execute(
          `
            INSERT INTO voucher_redemptions (
              user_voucher_id,
              order_id,
              discount_rm,
              discount_token_amount,
              created_at
            )
            VALUES (
              :userVoucherId,
              :orderId,
              :discountRm,
              :discountTokenAmount,
              UTC_TIMESTAMP()
            )
          `,
          {
            userVoucherId: appliedVoucher.id,
            orderId,
            discountRm: discountRm.toFixed(2),
            discountTokenAmount: discountTokens > 0 ? discountTokens : null
          }
        );

        await connection.execute(
          `
            UPDATE user_vouchers
            SET status = 'redeemed',
                redeemed_at = UTC_TIMESTAMP()
            WHERE id = :voucherId
          `,
          {
            voucherId: appliedVoucher.id
          }
        );
      }

      let accountBalanceAvailable = bootstrap.token_balance;
      let accountBalanceReserved = bootstrap.token_reserved;
      let accountBalanceCap = bootstrap.token_cap;

      if (isTokenCheckout) {
        const [membershipRows] = await connection.query<Array<RowDataPacket & { tenant_id: number; is_employee: number; subsidy_role: string; subsidy_enabled: number }>>(
          `SELECT s.tenant_id, COALESCE(ctm.is_employee, 0) AS is_employee,
                  COALESCE(ctm.subsidy_role, 'none') AS subsidy_role,
                  COALESCE(ctm.subsidy_enabled, 1) AS subsidy_enabled
             FROM stores s
             LEFT JOIN customer_tenant_memberships ctm
               ON ctm.tenant_id = s.tenant_id AND ctm.user_id = :userId
            WHERE s.id = :storeId LIMIT 1`,
          { userId: request.auth.userId, storeId: payload.store_id }
        );
        const membership = membershipRows[0];
        const effectiveSubsidyRole = membership
          ? (membership.subsidy_role && membership.subsidy_role !== 'none'
              ? membership.subsidy_role
              : Number(membership.is_employee) === 1 ? 'employee' : 'none')
          : 'none';
        const allowanceUsed = membership && effectiveSubsidyRole !== 'none'
          ? await consumeEmployeeAllowance(connection, request.auth.userId, Number(membership.tenant_id), orderId, Math.min(tokenAmountCharged, drinkTokenAmount))
          : 0;
        const paidTokenAmount = tokenAmountCharged - allowanceUsed;

        const allowancePeriod = currentEmployeeAllowancePeriod();
        const [accountRows] = await connection.query<Array<TokenAccountRow & { employee_allowance_remaining: number }>>(
          `
            SELECT ta.balance_available, ta.balance_reserved, ta.balance_cap,
                   COALESCE((
                     SELECT eta.remaining_amount
                       FROM employee_token_allowances eta
                      WHERE eta.user_id = ta.user_id AND eta.tenant_id = :tenantId
                        AND eta.period_start = :periodStart
                        AND eta.status = 'active'
                      LIMIT 1
                   ), 0) AS employee_allowance_remaining
            FROM token_accounts ta
            WHERE ta.user_id = :userId
            LIMIT 1
            FOR UPDATE
          `,
          { userId: request.auth.userId, tenantId: Number(membership?.tenant_id || 0), periodStart: allowancePeriod.start }
        );

        const account = accountRows[0];
        if (!account) {
          throw new ApiError(400, 'token_account_missing', 'Wallet account was not found.');
        }

        const newAvailable = account.balance_available - paidTokenAmount;
        if (paidTokenAmount > 0 && newAvailable < Number(account.employee_allowance_remaining ?? 0)) {
          const hasNonDrinkCharge = drinkTokenAmount < tokenAmountCharged;
          const subsidyTurnedOff = effectiveSubsidyRole !== 'none' && Number(membership?.subsidy_enabled ?? 1) === 0;
          throw new ApiError(
            400,
            'insufficient_token_balance',
            usesRestrictedCredit
              ? 'Vouchers and gift cards require personal C2 Credit or direct payment; Monthly Subsidy cannot be used.'
              : hasNonDrinkCharge
                ? 'Your personal C2 Credit is not enough for the food or merchandise in this order.'
                : subsidyTurnedOff
                  ? 'Monthly Subsidy is turned off, and your personal C2 Credit is not enough for this order.'
                  : 'Your remaining Monthly Subsidy and personal C2 Credit are not enough for this order.'
          );
        }

        await connection.execute(
          `
            UPDATE token_accounts
            SET balance_available = :balanceAvailable
            WHERE user_id = :userId
          `,
          {
            balanceAvailable: newAvailable,
            userId: request.auth.userId
          }
        );

        await connection.execute(
          `
            INSERT INTO token_reservations (
              user_id,
              order_id,
              amount_reserved,
              status,
              created_at,
              committed_at
            )
            VALUES (
              :userId,
              :orderId,
              :amountReserved,
              'committed',
              UTC_TIMESTAMP(),
              UTC_TIMESTAMP()
            )
          `,
          {
            userId: request.auth.userId,
            orderId,
            amountReserved: tokenAmountCharged
          }
        );

        if (paidTokenAmount > 0) {
          await connection.execute(
            `
              INSERT INTO token_ledger (
              user_id,
              token_lot_id,
              direction,
              source_type,
              source_id,
              amount,
              balance_after,
              remarks
            )
            VALUES (
              :userId,
              NULL,
              'debit',
              'order_spend',
              :orderId,
              :amount,
              :balanceAfter,
              :remarks
            )
            `,
            {
              userId: request.auth.userId,
              orderId,
              amount: paidTokenAmount,
              balanceAfter: newAvailable,
              remarks: `Token checkout for order ${orderRef}`
            }
          );
        }

        await connection.execute(
          `UPDATE orders
              SET employee_allowance_tokens_used = :allowanceUsed,
                  employee_allowance_was_unlimited = :allowanceWasUnlimited
            WHERE id = :orderId`,
          { allowanceUsed, allowanceWasUnlimited: membership?.subsidy_role === 'boss' && allowanceUsed > 0 ? 1 : 0, orderId }
        );

        accountBalanceAvailable = newAvailable;
        accountBalanceReserved = account.balance_reserved;
        accountBalanceCap = account.balance_cap;
      }

      if (directPaymentRequired) {
        await assertPaymentMethodNotUnderMaintenance(connection, request.auth.userId, payload.payment_method!);
        const [profiles] = await connection.query<Array<RowDataPacket & {
          display_name: string | null;
          email: string | null;
        }>>(
          `SELECT display_name, email FROM user_profiles WHERE user_id = :userId LIMIT 1`,
          { userId: request.auth.userId }
        );
        const profile = profiles[0];
        if (!profile?.email?.trim()) {
          throw new ApiError(409, 'direct_payment_email_required', 'Add a verified email address before paying directly.');
        }
        await connection.execute(
          `INSERT INTO payments (
             order_id, provider, payment_method, provider_payment_ref, amount_rm, status, created_at, expires_at
           ) VALUES (
             :orderId, 'chip', :paymentMethod, :orderRef, :amountRm, 'pending', UTC_TIMESTAMP(), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE)
           )`,
          {
            orderId,
            paymentMethod: payload.payment_method!,
            orderRef,
            amountRm: finalTotalRm.toFixed(2)
          }
        );
      }

      await createUserNotification(connection, {
        userId: request.auth.userId,
        type: 'order_created',
        title: 'Order placed',
        body: 'Your order has been received. We will notify you as soon as it is ready for collection.',
        data: {
          order_id: orderId,
          order_ref: orderRef,
          store_id: payload.store_id,
          pickup_slot_at: _formatMySqlDateTime(pickupSlot)
        }
      });

      await connection.commit();
      committed = true;

      let directPaymentResponse: Record<string, unknown> | null = null;
      if (directPaymentRequired) {
        try {
          const [profiles] = await mysqlPool.query<Array<RowDataPacket & {
            display_name: string | null;
            email: string | null;
          }>>(
            `SELECT display_name, email FROM user_profiles WHERE user_id = :userId LIMIT 1`,
            { userId: request.auth.userId }
          );
          const profile = profiles[0];
          const purchase = await createChipPurchase({
            reference: orderRef,
            customerEmail: profile?.email?.trim() ?? '',
            customerName: profile?.display_name?.trim() || 'C2 Coffee customer',
            amountCents: Math.round(finalTotalRm * 100),
            description: `C2 Coffee order ${orderRef}`,
            method: payload.payment_method as ChipPaymentMethod,
            approvedMethods: asChipPaymentMethods(await loadTenantPaymentMethodSettings(mysqlPool, store.tenant_id)),
            callbackUrl: customerPaymentCallbackUrl()
          });
          const [attachResult] = await mysqlPool.execute<ResultSetHeader>(
            `UPDATE payments
             SET provider_bill_id = :purchaseId
             WHERE order_id = :orderId AND provider = 'chip' AND status = 'pending'`,
            { purchaseId: purchase.id, orderId }
          );
          if (attachResult.affectedRows !== 1) {
            try {
              await cancelChipPurchase(purchase.id);
            } catch (cancelError) {
              request.log.error({ err: cancelError, providerPurchaseId: purchase.id }, 'Unable to cancel detached CHIP checkout purchase');
            }
            throw new ApiError(409, 'payment_attempt_no_longer_active', 'The payment attempt changed before the payment page was ready. Please try again.');
          }
          directPaymentResponse = {
            provider: 'chip',
            status: 'pending',
            payment_method: payload.payment_method,
            checkout_url: purchase.checkoutUrl,
            amount_rm: finalTotalRm.toFixed(2),
            expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString()
          };
        } catch (error) {
          await mysqlPool.execute(
            `UPDATE payments SET status = 'failed', failed_at = UTC_TIMESTAMP()
             WHERE order_id = :orderId AND status = 'pending'`,
            { orderId }
          );
          await mysqlPool.execute(
            `UPDATE orders SET status = 'payment_failed'
             WHERE id = :orderId AND status = 'pending_payment'`,
            { orderId }
          );
          const inventoryConnection = await getUtcConnection();
          try {
            await inventoryConnection.beginTransaction();
            await releaseInventoryForOrder(inventoryConnection, orderId);
            await cancelPromotionalAddonForOrder(inventoryConnection, orderId);
            await restoreGiftCardForRefund(
              inventoryConnection,
              orderId,
              request.auth.userId,
              'Restored after direct payment creation failed.'
            );
            await inventoryConnection.commit();
          } catch (inventoryError) {
            await inventoryConnection.rollback();
            request.log.error({ err: inventoryError, orderRef }, 'Inventory reservation release failed after payment creation failure.');
          } finally {
            inventoryConnection.release();
          }
          request.log.error({ err: error, orderRef }, 'CHIP direct order payment creation failed');
          throw new ApiError(502, 'direct_payment_gateway_error', 'Unable to start the direct payment. Please try again.');
        }
      }

      // Do not make a completed payment wait for Firebase or registered staff
      // devices. Delivery failures are logged but cannot turn success into a
      // client timeout that encourages a duplicate retry.
      if (orderPaid) void deliverPushToStaff({
          tenantId: store.tenant_id,
          roleCodes: ['barista', 'operations_admin', 'super_admin'],
          title: 'New order to prepare',
          body: 'A paid pickup order is waiting in the queue.',
          data: { type: 'new_order' }
        }).then((delivery) => {
          request.log.info({ staffPush: delivery }, 'Staff push delivery attempted after checkout.');
        }).catch((error) => {
          // Delivery failure never affects a completed checkout. Do not log
          // order contents or customer data alongside the provider error.
          request.log.warn({ err: error }, 'Staff push delivery failed after checkout.');
        });

      const [orderRows] = await mysqlPool.query<Array<OrderResponseRow>>(
        `
          SELECT
            id,
            order_ref,
            daily_order_number,
            status,
            payment_mode,
            CAST(final_total_rm AS CHAR) AS final_total_rm,
            token_amount_charged
          FROM orders
          WHERE id = :orderId
          LIMIT 1
        `,
        { orderId }
      );

      const response: Record<string, unknown> = {
        order: {
          id: orderRows[0].id,
          order_ref: orderRows[0].order_ref,
          daily_order_number: orderRows[0].daily_order_number,
          status: orderRows[0].status,
          payment_mode: orderRows[0].payment_mode,
          final_total_rm: orderRows[0].final_total_rm,
          token_amount_charged: orderRows[0].token_amount_charged
        },
        token_balance: accountBalanceAvailable,
        token_reserved: accountBalanceReserved,
        token_cap: accountBalanceCap,
        receipt_email: orderPaid ? 'pending_until_ready' : 'unavailable',
        payment: directPaymentResponse
      };
      response.promotional_addon = promotion ? {
        campaign_id: promotion.campaignId,
        campaign_code: promotion.campaignCode,
        campaign_name: promotion.campaignName,
        assignment_mode: promotion.assignmentMode,
        reward_menu_item_id: promotion.rewardMenuItemId,
        reward_name: promotion.rewardName,
        reward_image_url: promotion.rewardImageUrl,
        price_rm: promotion.priceRm.toFixed(2),
        token_amount: promotion.tokenAmount,
      } : null;

      return response;
    } catch (error) {
      if (!committed) {
        await connection.rollback();
      }
      if (idempotencyKey && _isDuplicateKeyError(error)) {
        const existingResponse = await _findIdempotentCheckoutResponse(
          request.auth.userId,
          idempotencyKey
        );
        if (existingResponse) return existingResponse;
      }
      throw error;
    } finally {
      connection.release();
    }
  });

  app.post('/v1/orders/:orderId/collect', { preHandler: authenticateRequest }, async (request) => {
    const params = z.object({
      orderId: z.coerce.number().int().positive()
    }).parse(request.params);

    const connection = await getUtcConnection();
    let committed = false;

    try {
      await connection.beginTransaction();

      const [orderRows] = await connection.query<Array<OrderCollectRow>>(
        `
          SELECT
            id,
            user_id,
            order_ref,
            daily_order_number,
            status,
            payment_mode,
            CAST(final_total_rm AS CHAR) AS final_total_rm,
            token_amount_charged,
            created_at,
            paid_at,
            accepted_at,
            ready_at,
            collected_at
          FROM orders
          WHERE id = :orderId
          LIMIT 1
          FOR UPDATE
        `,
        { orderId: params.orderId }
      );

      const order = orderRows[0];
      if (!order || order.user_id !== request.auth.userId) {
        throw new ApiError(404, 'order_not_found', 'Order was not found.');
      }

      const effectiveStatus = resolveOrderLifecycleStatus({
        status: order.status,
        createdAt: order.created_at,
        paidAt: order.paid_at,
        acceptedAt: order.accepted_at,
        readyAt: order.ready_at,
        collectedAt: order.collected_at
      });

      if (effectiveStatus === 'collected') {
        await connection.commit();
        committed = true;
        return {
          order: {
            id: order.id,
            order_ref: order.order_ref,
            daily_order_number: order.daily_order_number,
            status: 'collected',
            payment_mode: order.payment_mode,
            final_total_rm: order.final_total_rm,
            token_amount_charged: order.token_amount_charged
          }
        };
      }

      if (effectiveStatus !== 'ready_for_pickup') {
        throw new ApiError(
          409,
          'order_not_ready_for_collection',
          'This order is not ready to be collected yet.'
        );
      }

      await connection.execute(
        `
          UPDATE orders
          SET status = 'collected',
              collected_at = UTC_TIMESTAMP()
          WHERE id = :orderId
        `,
        { orderId: order.id }
      );

      await connection.execute(
        `
          INSERT INTO order_status_history (
            order_id,
            from_status,
            to_status,
            changed_by_type,
            changed_by_id,
            reason,
            created_at
          )
          VALUES (
            :orderId,
            :fromStatus,
            'collected',
            'customer',
            :userId,
            :reason,
            UTC_TIMESTAMP()
          )
        `,
        {
          orderId: order.id,
          fromStatus: effectiveStatus,
          userId: request.auth.userId,
          reason: 'Order collected in app.'
        }
      );

      await createUserNotification(connection, {
        userId: request.auth.userId,
        type: 'order_collected',
        title: 'Order collected',
        body: 'Your order has been marked as collected. Thank you for choosing C2 Coffee.',
        data: {
          order_id: order.id,
          order_ref: order.order_ref
        }
      });

      // A pickup is only eligible for loyalty and referral rewards once collected.
      await consumeInventoryForOrder(connection, order.id);
      await fulfilPromotionalAddonForOrder(connection, order.id);
      await processOrderLoyalty(order.id, request.auth.userId, connection);
      await awardReferralForCollectedOrder(connection, request.auth.userId, order.id);

      await connection.commit();
      committed = true;

      return {
        order: {
          id: order.id,
          order_ref: order.order_ref,
          daily_order_number: order.daily_order_number,
          status: 'collected',
          payment_mode: order.payment_mode,
          final_total_rm: order.final_total_rm,
          token_amount_charged: order.token_amount_charged
        }
      };
    } catch (error) {
      if (!committed) {
        await connection.rollback();
      }
      throw error;
    } finally {
      connection.release();
    }
  });
}

function _readCheckoutIdempotencyKey(value: string | string[] | undefined): string | null {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  if (!/^[A-Za-z0-9_-]{12,64}$/.test(key)) {
    throw new ApiError(400, 'invalid_idempotency_key', 'Checkout request key is invalid.');
  }
  return key;
}

function _isDuplicateKeyError(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'ER_DUP_ENTRY';
}

async function _findIdempotentCheckoutResponse(
  userId: number,
  idempotencyKey: string
): Promise<Record<string, unknown> | null> {
  const [rows] = await mysqlPool.query<Array<IdempotentOrderResponseRow>>(
    `
      SELECT
        o.id,
        o.order_ref,
        o.daily_order_number,
        o.status,
        o.payment_mode,
        CAST(o.final_total_rm AS CHAR) AS final_total_rm,
        o.token_amount_charged,
        p.status AS payment_status,
        p.payment_method,
        p.provider_bill_id,
        ta.balance_available,
        ta.balance_reserved,
        ta.balance_cap,
        promotion.campaign_id AS promotion_campaign_id,
        promotion.campaign_code_snapshot AS promotion_campaign_code,
        promotion.campaign_name_snapshot AS promotion_campaign_name,
        promotion.assignment_mode_snapshot AS promotion_assignment_mode,
        promotion.reward_menu_item_id AS promotion_reward_menu_item_id,
        promotion.reward_name_snapshot AS promotion_reward_name,
        promotion.reward_image_url_snapshot AS promotion_reward_image_url,
        CAST(promotion.promotional_price_rm_snapshot AS CHAR) AS promotion_price_rm,
        promotion.promotional_token_amount_snapshot AS promotion_token_amount
      FROM orders o
      LEFT JOIN payments p ON p.order_id = o.id
      LEFT JOIN order_promotional_addons promotion ON promotion.order_id = o.id
      JOIN token_accounts ta ON ta.user_id = o.user_id
      WHERE o.user_id = :userId
        AND o.checkout_idempotency_key = :idempotencyKey
      LIMIT 1
    `,
    { userId, idempotencyKey }
  );
  const order = rows[0];
  if (!order) return null;

  let payment: Record<string, unknown> | null = null;
  if (order.provider_bill_id && order.payment_mode === 'direct') {
    try {
      const purchase = await getChipPurchase(String(order.provider_bill_id));
      payment = {
        provider: 'chip',
        status: order.payment_status,
        payment_method: order.payment_method,
        checkout_url: purchase.checkout_url,
        amount_rm: order.final_total_rm
      };
    } catch (_) {
      payment = {
        provider: 'chip',
        status: order.payment_status,
        payment_method: order.payment_method,
        amount_rm: order.final_total_rm
      };
    }
  }

  return {
    order: {
      id: order.id,
      order_ref: order.order_ref,
      daily_order_number: order.daily_order_number,
      status: order.status,
      payment_mode: order.payment_mode,
      final_total_rm: order.final_total_rm,
      token_amount_charged: order.token_amount_charged
    },
    token_balance: order.balance_available,
    token_reserved: order.balance_reserved,
    token_cap: order.balance_cap,
    payment,
    promotional_addon: order.promotion_campaign_id ? {
      campaign_id: order.promotion_campaign_id,
      campaign_code: order.promotion_campaign_code,
      campaign_name: order.promotion_campaign_name,
      assignment_mode: order.promotion_assignment_mode,
      reward_menu_item_id: order.promotion_reward_menu_item_id,
      reward_name: order.promotion_reward_name,
      reward_image_url: order.promotion_reward_image_url,
      price_rm: order.promotion_price_rm,
      token_amount: order.promotion_token_amount,
    } : null,
  };
}

async function _loadStore(
  connection: PoolConnection,
  storeId: number
): Promise<StoreRow | null> {
  const [rows] = await connection.query<Array<StoreRow>>(
    `
      SELECT
        id,
        tenant_id,
        name,
        pickup_lead_minutes,
        supports_pickup,
        status,
        timezone,
        temporarily_closed,
        weekly_hours_json
      FROM stores
      WHERE id = :storeId
        AND status = 'active'
        AND is_customer_facing = 1
      LIMIT 1 FOR UPDATE
    `,
    { storeId }
  );

  return rows[0] ?? null;
}

export async function loadCheckoutMenuItems(
  connection: PoolConnection,
  storeId: number,
  menuItemIds: number[],
  _tierCode?: string,
  priceChannel: 'mobile' | 'counter' | 'barista' = 'mobile'
): Promise<Array<MenuItemRow>> {
  const priceColumn = priceChannel === 'counter'
    ? 'i.counter_price_rm'
    : priceChannel === 'barista'
      ? 'i.counter_price_rm'
      : 'i.base_price_rm';
  const [rows] = await connection.query<Array<MenuItemRow>>(
    `
      SELECT
        i.id,
        i.category_id,
        i.code,
        i.name,
        CAST(${priceColumn} AS CHAR) AS base_price_rm,
        i.base_price_token,
        CAST(COALESCE(recipe.calculated_base_calories_kcal, i.base_calories_kcal) AS UNSIGNED) AS base_calories_kcal,
        COALESCE(a.is_available, 1) AS is_available,
        i.is_handcrafted_drink,
        i.is_qualifying_cup,
        c.code AS category_code,
        c.name AS category_name,
        COALESCE(NULLIF(LOWER(c.product_kind_code), ''), CASE
          WHEN LOWER(c.code) IN ('coffee', 'non_coffee', 'coffee_craft', 'mocktails', 'chocolate', 'matcha', 'flavoured_coffee', 'tea', 'drinks', 'beverages') THEN 'drink'
          WHEN LOWER(c.code) IN ('food', 'dessert', 'desserts', 'pastries', 'pastry', 'bakery') THEN 'food'
          WHEN LOWER(c.code) = 'merchandise' THEN 'merchandise'
          WHEN LOWER(c.code) IN ('candles', '5luxe_scents_co', '5luxe-scents-co') THEN 'candle'
          WHEN i.is_handcrafted_drink = 1 THEN 'drink'
          ELSE 'other'
        END) AS category_product_kind_code,
        sc.code AS subcategory_code,
        sc.name AS subcategory_name
      FROM menu_items i
      JOIN menu_categories c ON c.id = i.category_id
      LEFT JOIN (
        SELECT r.menu_item_id, ROUND(SUM(component.quantity * ingredient.calories_per_100_units / 100)) AS calculated_base_calories_kcal
        FROM menu_item_recipe_versions r
        JOIN menu_item_recipe_components component ON component.recipe_version_id = r.id
        JOIN nutrition_ingredients ingredient ON ingredient.id = component.ingredient_id
        WHERE r.status = 'active'
        GROUP BY r.menu_item_id
      ) recipe ON recipe.menu_item_id = i.id
      LEFT JOIN menu_subcategories sc ON sc.id = i.subcategory_id
      LEFT JOIN menu_item_store_availability a
        ON a.store_id = :storeId
       AND a.menu_item_id = i.id
      WHERE i.id IN (:menuItemIds)
        AND i.is_active = 1
        AND i.sale_visibility = 'normal'
    `,
    {
      storeId,
      menuItemIds
    }
  );

  return rows;
}

export async function verifyCheckoutModifiers(
  connection: PoolConnection,
  tenantId: number,
  menuItemId: number,
  modifiers: z.infer<typeof createOrderSchema>['items'][number]['modifiers'],
  storeId?: number
) {
  const [rows] = await connection.query<Array<LibraryOptionRow>>(
    `SELECT g.id AS group_id, g.name AS group_name, g.selection_type, g.min_select, g.max_select, g.is_required,
            o.id AS option_id, o.name AS option_name, CAST(o.price_delta_rm AS CHAR) AS price_delta_rm, o.token_price_delta,
            COALESCE(nutrition_override.calorie_delta_kcal, o.calorie_delta_kcal) AS calorie_delta_kcal
     FROM menu_option_groups g
     JOIN menu_option_group_options o ON o.option_group_id = g.id AND o.is_active = 1
     LEFT JOIN menu_option_group_items a ON a.option_group_id = g.id AND a.menu_item_id = :menuItemId
     LEFT JOIN menu_item_option_exclusions e
       ON e.menu_item_id = :menuItemId AND e.option_group_option_id = o.id
     LEFT JOIN menu_item_option_nutrition_overrides nutrition_override
       ON nutrition_override.menu_item_id = :menuItemId AND nutrition_override.option_group_option_id = o.id
     WHERE g.tenant_id = :tenantId AND g.is_active = 1
       AND (g.applies_to IN ('all_drinks', 'all_items') OR a.menu_item_id IS NOT NULL)
       AND e.option_group_option_id IS NULL
     ORDER BY g.sort_order, g.id, o.sort_order, o.id`,
    { tenantId, menuItemId }
  );

  const [legacyRows] = await connection.query<Array<LegacyCustomizationRow>>(
    // Menu categories are shared catalog records and do not carry tenant_id.
    // Tenant/store ownership is validated before this helper is called, and
    // the item itself was loaded from that validated store's checkout menu.
    `SELECT i.allow_choice_of_beans, i.allow_espresso_shot, i.allow_choice_of_milk,
            i.allow_choice_of_sweetness, i.allow_ice_level, i.allow_temperature,
            i.allow_sparkling_mixer, i.allow_order_type
     FROM menu_items i
     WHERE i.id = :menuItemId
     LIMIT 1`,
    { tenantId, menuItemId }
  );
  const legacyFlags = legacyRows[0];
  if (!legacyFlags) {
    throw new ApiError(400, 'menu_item_not_available', 'This item is unavailable.');
  }

  const [visibilityRows] = await connection.query<Array<RowDataPacket>>(
    `SELECT r.option_group_id, r.trigger_option_id
     FROM menu_option_group_visibility_rules r
     JOIN menu_option_groups g ON g.id = r.option_group_id
     WHERE g.tenant_id = :tenantId`,
    { tenantId }
  );
  const hiddenWhenByGroup = new Map<number, Set<number>>();
  for (const row of visibilityRows) {
    const groupId = Number(row.option_group_id);
    const triggerIds = hiddenWhenByGroup.get(groupId) ?? new Set<number>();
    triggerIds.add(Number(row.trigger_option_id));
    hiddenWhenByGroup.set(groupId, triggerIds);
  }

  const groups = new Map<number, { id: number; name: string; selectionType: string; min: number; max: number; required: boolean; options: Map<string, LibraryOptionRow> }>();
  for (const row of rows) {
    const group = groups.get(row.group_id) ?? { id: Number(row.group_id), name: row.group_name, selectionType: row.selection_type, min: row.min_select, max: row.max_select, required: row.is_required === 1, options: new Map() };
    group.options.set(row.option_name, row);
    groups.set(row.group_id, group);
  }

  const selectedOptionsByGroup = new Map<number, LibraryOptionRow[]>();
  for (const [groupId, group] of groups.entries()) {
    const selected = modifiers.filter((modifier) => modifier.group_name === group.name);
    const resolved = selected.map((selection) => {
      const option = group.options.get(selection.option_name);
      if (!option) throw new ApiError(400, 'invalid_option_selection', `The selected option for ${group.name} is unavailable.`);
      return option;
    });
    selectedOptionsByGroup.set(groupId, resolved);
  }
  const selectedOptionIds = new Set(
    [...selectedOptionsByGroup.values()].flat().map((option) => Number(option.option_id))
  );
  const hasNonColdTemperature = [...groups.entries()]
    .filter(([, group]) => _normalizeValue(group.name).includes('temperature'))
    .flatMap(([groupId]) => selectedOptionsByGroup.get(groupId) ?? [])
    .some((option) => _normalizeValue(option.option_name) !== 'cold');

  const canonical: typeof modifiers = [];
  for (const [groupId, group] of groups.entries()) {
    const selected = selectedOptionsByGroup.get(groupId) ?? [];
    const isHiddenByRule = [...(hiddenWhenByGroup.get(groupId) ?? new Set<number>())]
      .some((optionId) => selectedOptionIds.has(optionId));
    // Ice Level is only meaningful for Cold drinks. Keep this server rule in
    // sync with the mobile UI so new temperatures such as Extra Hot do not
    // require an Ice Level database rule before they can be ordered.
    const isIceLevelGroup = /\bice\b/i.test(group.name);
    const isHiddenByTemperature = isIceLevelGroup && hasNonColdTemperature;
    const isHidden = isHiddenByRule || isHiddenByTemperature;
    if (isHidden) {
      // A customer can change temperature after choosing ice. Drop that stale
      // selection rather than blocking a valid non-Cold checkout.
      continue;
    }
    const minimum = group.required ? Math.max(1, group.min) : group.min;
    if (selected.length < minimum || selected.length > group.max || (group.selectionType === 'single' && selected.length > 1)) {
      throw new ApiError(400, 'invalid_option_selection', `Please choose valid options for ${group.name}.`);
    }
    for (const option of selected) {
      canonical.push({ group_name: group.name, option_name: option.option_name, price_delta_rm: Number(option.price_delta_rm), token_price_delta: option.token_price_delta, calorie_delta_kcal: option.calorie_delta_kcal, option_group_option_id: option.option_id, option_group_id: group.id });
    }
  }
  const knownNames = new Set([...groups.values()].map((group) => group.name));
  const unknownModifiers = modifiers.filter((modifier) => !knownNames.has(modifier.group_name));
  const normalizedLibraryNames = [...knownNames].map(_normalizeValue);
  const libraryHasKeyword = (keyword: string) => normalizedLibraryNames.some((name) =>
    name.split(/[^a-z0-9]+/).filter(Boolean).some((word) => word.startsWith(keyword))
  );
  const legacySelections = new Map<string, string>();
  for (const modifier of unknownModifiers) {
    const groupName = _normalizeValue(modifier.group_name);
    if (legacySelections.has(groupName)) {
      throw new ApiError(400, 'invalid_option_selection', `Please choose only one option for ${modifier.group_name}.`);
    }
    legacySelections.set(groupName, modifier.option_name.trim());
  }

  const addLegacy = (
    groupName: string,
    keyword: string,
    enabled: boolean,
    options: Record<string, { name: string; price: number; tokens?: number }>
  ) => {
    const normalizedGroup = _normalizeValue(groupName);
    const selected = legacySelections.get(normalizedGroup);
    if (selected === undefined) return;
    if (!enabled || libraryHasKeyword(keyword)) {
      throw new ApiError(400, 'invalid_option_selection', `The selected option for ${groupName} is unavailable.`);
    }
    const resolved = options[_normalizeValue(selected)];
    if (!resolved) {
      throw new ApiError(400, 'invalid_option_selection', `The selected option for ${groupName} is unavailable.`);
    }
    canonical.push({
      group_name: groupName,
      option_name: resolved.name,
      price_delta_rm: resolved.price,
      token_price_delta: resolved.tokens ?? 0,
      calorie_delta_kcal: 0
    });
    legacySelections.delete(normalizedGroup);
  };

  addLegacy('Choice of Beans', 'bean', legacyFlags.allow_choice_of_beans === 1, {
    'dato blend': { name: 'Dato Blend', price: 0 },
    'datin blend': { name: 'Datin Blend', price: 0 }
  });
  addLegacy('Espresso Shot', 'espresso', legacyFlags.allow_espresso_shot === 1, {
    '1 shot': { name: '1 shot', price: 0, tokens: 0 },
    '2 shots': { name: '2 shots', price: 3, tokens: 3 },
    '3 shots': { name: '3 shots', price: 6, tokens: 6 }
  });
  addLegacy('Choice of Temperature', 'temperature', legacyFlags.allow_temperature === 1, {
    hot: { name: 'Hot', price: 0 },
    cold: { name: 'Cold', price: 0 }
  });
  addLegacy('Choice of Sparkling', 'sparkling', legacyFlags.allow_sparkling_mixer === 1, {
    'ginger ade': { name: 'Ginger Ade', price: 0 },
    'tonic water': { name: 'Tonic Water', price: 0 }
  });
  addLegacy('Choice of Milk', 'milk', legacyFlags.allow_choice_of_milk === 1, {
    'fresh milk': { name: 'Fresh Milk', price: 0 },
    'oat milk': { name: 'Oat Milk', price: 3, tokens: 3 }
  });
  addLegacy('Choice of Sweetness', 'sweet', legacyFlags.allow_choice_of_sweetness === 1, {
    'no sugar': { name: 'No Sugar', price: 0 },
    'less sweet': { name: 'Less Sweet', price: 0 },
    'regular sweet': { name: 'Regular Sweet', price: 0 }
  });

  const selectedTemperature = canonical.find(
    (modifier) => _normalizeValue(modifier.group_name).includes('temperature')
  )?.option_name;
  const shouldKeepIce = selectedTemperature === undefined || _normalizeValue(selectedTemperature) === 'cold';
  if (shouldKeepIce) {
    addLegacy('Ice Level', 'ice', legacyFlags.allow_ice_level === 1, {
      'less ice': { name: 'Less Ice', price: 0 },
      'regular ice': { name: 'Regular Ice', price: 0 }
    });
  } else {
    legacySelections.delete(_normalizeValue('Ice Level'));
  }
  addLegacy('Order Type', 'order type', legacyFlags.allow_order_type === 1, {
    'dine in': { name: 'Dine In', price: 0 },
    takeaway: { name: 'Take Away', price: 0 },
    'take away': { name: 'Take Away', price: 0 }
  });

  if (legacySelections.size > 0) {
    throw new ApiError(400, 'invalid_option_selection', 'One or more selected options are unavailable.');
  }
  if (storeId !== undefined) {
    let customizationRows: RowDataPacket[] = [];
    try {
      const [rows] = await connection.query<RowDataPacket[]>(
        `SELECT customization_type, customization_value, is_available
           FROM store_customization_availability
          WHERE store_id = :storeId`,
        { storeId }
      );
      customizationRows = rows;
    } catch {
      customizationRows = [];
    }
    if (customizationRows.length > 0) {
      const customizationMap = new Map<string, boolean>();
      for (const row of customizationRows) {
        customizationMap.set(
          `${String(row.customization_type).toLowerCase()}:${normalizeCustomizationValue(String(row.customization_value))}`,
          Number(row.is_available) === 1
        );
      }
      for (const modifier of canonical) {
        const customizationType = resolveCustomizationTypeForGroup(modifier.group_name);
        const normalizedOption = normalizeCustomizationValue(modifier.option_name);
        const legacyKey = customizationType
          ? `${customizationType}:${normalizedOption}`
          : null;
        const dynamicKey = modifier.option_group_id
          ? `group:${Number(modifier.option_group_id)}:${normalizedOption}`
          : null;
        const isUnavailable =
          (legacyKey !== null && customizationMap.get(legacyKey) === false) ||
          (dynamicKey !== null && customizationMap.get(dynamicKey) === false);
        if (isUnavailable) {
          throw new ApiError(
            400,
            'invalid_option_selection',
            `The selected option for ${modifier.group_name} (${modifier.option_name}) is currently out of stock.`
          );
        }
      }
    }
  }
  return canonical;
}

function _generateOrderRef(): string {
  const date = new Date();
  const year = String(date.getUTCFullYear()).slice(-2);
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  const suffix = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `C2-${year}${month}${day}-${suffix}`;
}

function _generatePaymentRef(orderRef: string): string {
  const suffix = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `DP-${orderRef}-${suffix}`;
}

async function _allocateDailyOrderNumber(
  connection: PoolConnection,
  storeId: number
): Promise<number> {
  const [insertResult] = await connection.execute<ResultSetHeader>(
    `
      INSERT INTO store_daily_order_sequences (
        sequence_date,
        store_id,
        next_number
      )
      VALUES (
        UTC_DATE(),
        :storeId,
        1
      )
      ON DUPLICATE KEY UPDATE
        next_number = LAST_INSERT_ID(next_number + 1)
    `,
    { storeId }
  );

  if (insertResult.affectedRows === 1) {
    return 1;
  }

  const [rows] = await connection.query<Array<RowDataPacket & { allocated_number: number }>>(
    'SELECT LAST_INSERT_ID() AS allocated_number'
  );

  return rows[0]?.allocated_number ?? 0;
}

export function normalizeMoney(value: number): number {
  return Number(value.toFixed(2));
}

function _formatMySqlDateTime(value: Date): string {
  const year = value.getUTCFullYear();
  const month = String(value.getUTCMonth() + 1).padStart(2, '0');
  const day = String(value.getUTCDate()).padStart(2, '0');
  const hours = String(value.getUTCHours()).padStart(2, '0');
  const minutes = String(value.getUTCMinutes()).padStart(2, '0');
  const seconds = String(value.getUTCSeconds()).padStart(2, '0');
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

function _formatNullableIsoDate(value: Date | string | null): string | null {
  if (!value) {
    return null;
  }

  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return parsed.toISOString();
}
