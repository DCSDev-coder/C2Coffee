import { randomUUID } from 'node:crypto';
import path from 'node:path';

import type { FastifyInstance } from 'fastify';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import sharp from 'sharp';
import { z } from 'zod';
import { mysqlPool } from '../../db/mysql.js';
import { ApiError } from '../errors.js';
import { authenticateAdminRequest, requireAnyAdminRole } from '../../admin/guard.js';
import { saveMediaAsset } from '../../lib/media-assets.js';

const modifierSelectionTypes = ['single', 'multi'] as const;

const adminMenuModifierOptionSchema = z.object({
  name: z.string().trim().min(1).max(255),
  price_delta_rm: z.coerce.number().optional().default(0),
  token_price_delta: z.coerce.number().int().min(0).optional().default(0),
  sort_order: z.coerce.number().int().min(0).optional().default(0),
  is_active: z.coerce.boolean().optional().default(true)
});

const adminMenuModifierGroupSchema = z.object({
  name: z.string().trim().min(1).max(255),
  selection_type: z.enum(modifierSelectionTypes).optional().default('single'),
  min_select: z.coerce.number().int().min(0).optional().default(0),
  max_select: z.coerce.number().int().min(1).optional().default(1),
  is_required: z.coerce.boolean().optional().default(false),
  sort_order: z.coerce.number().int().min(0).optional().default(0),
  options: z.array(adminMenuModifierOptionSchema).optional().default([])
});

const adminMenuUpsertSchema = z.object({
  category_code: z.string().trim().min(1).max(50),
  subcategory_code: z.string().trim().min(1).max(50).optional().or(z.literal('')),
  name: z.string().trim().min(1).max(255),
  description: z.string().trim().max(5000).optional().or(z.literal('')),
  base_price_rm: z.coerce.number().positive(),
  counter_price_rm: z.coerce.number().positive().optional(),
  base_price_token: z.coerce.number().int().min(0),
  image_url: z.string().trim().max(512).optional().or(z.literal('')),
  sale_visibility: z.enum(['normal', 'promotion_only', 'hidden']).optional(),
  is_active: z.coerce.boolean().optional(),
  is_handcrafted_drink: z.coerce.boolean().optional(),
  is_qualifying_cup: z.coerce.boolean().optional(),
  allow_choice_of_beans: z.coerce.boolean().optional(),
  allow_espresso_shot: z.coerce.boolean().optional(),
  allow_choice_of_milk: z.coerce.boolean().optional(),
  allow_choice_of_sweetness: z.coerce.boolean().optional(),
  allow_ice_level: z.coerce.boolean().optional(),
  allow_temperature: z.coerce.boolean().optional(),
  allow_sparkling_mixer: z.coerce.boolean().optional(),
  allow_order_type: z.coerce.boolean().optional(),
  allow_remarks: z.coerce.boolean().optional(),
  sort_order: z.coerce.number().int().min(0).optional(),
  modifier_groups: z.array(adminMenuModifierGroupSchema).optional()
});

const adminMenuPatchSchema = adminMenuUpsertSchema.partial().extend({
  category_code: z.string().trim().min(1).max(50).optional()
});

const adminMenuSubcategoryUpsertSchema = z.object({
  category_code: z.string().trim().min(1).max(50),
  code: z.string().trim().min(1).max(50),
  name: z.string().trim().min(1).max(255),
  sort_order: z.coerce.number().int().min(0).optional().default(0),
  is_active: z.coerce.boolean().optional().default(true)
});

const adminMenuCategoryUpsertSchema = z.object({
  code: z.string().trim().min(1).max(50),
  name: z.string().trim().min(1).max(255),
  product_kind_code: z.enum(['drink', 'food', 'merchandise', 'candle', 'other']).optional().default('drink'),
  sort_order: z.coerce.number().int().min(0).optional().default(0),
  is_active: z.coerce.boolean().optional().default(true)
});

const adminMenuCategoryReorderSchema = z.object({
  category_ids: z.array(z.coerce.number().int().positive()).min(1)
});

const adminMenuImageUploadSchema = z.object({
  file_name: z.string().trim().min(1).max(255),
  mime_type: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  data_url: z.string().trim().min(1)
});

let menuCategoryColumnsPromise: Promise<Set<string>> | null = null;

async function getMenuCategoryColumns(): Promise<Set<string>> {
  if (!menuCategoryColumnsPromise) {
    menuCategoryColumnsPromise = mysqlPool
      .query<Array<RowDataPacket>>('SHOW COLUMNS FROM menu_categories')
      .then(([rows]) => new Set(rows.map((row) => String((row as { Field?: string }).Field ?? '').trim()).filter(Boolean)));
  }

  return menuCategoryColumnsPromise;
}

function normalizeMenuCode(value: string): string {
  const code = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');

  return code || 'item';
}

async function resolveUniqueMenuCode(
  tableName: 'menu_categories' | 'menu_subcategories',
  preferredCode: string
): Promise<string> {
  const baseCode = normalizeMenuCode(preferredCode);

  for (let attempt = 0; attempt < 50; attempt += 1) {
    const candidate = attempt === 0 ? baseCode : `${baseCode}_${attempt + 1}`;
    const [rows] = await mysqlPool.query<Array<RowDataPacket>>(
      `SELECT 1 FROM ${tableName} WHERE code = :code LIMIT 1`,
      { code: candidate }
    );

    if (rows.length === 0) {
      return candidate;
    }
  }

  return `${baseCode}_${Date.now()}`;
}

type AdminMenuRow = RowDataPacket & {
  category_id: number;
  category_code: string;
  category_name: string;
  category_product_kind_code: string;
  category_sort_order: number;
  category_is_active: number;
  subcategory_id: number | null;
  subcategory_code: string | null;
  subcategory_name: string | null;
  subcategory_sort_order: number | null;
  subcategory_is_active: number | null;
  item_id: number | null;
  item_code: string;
  item_name: string;
  item_description: string | null;
  base_price_rm: string;
  counter_price_rm: string;
  base_price_token: number;
  base_calories_kcal: number;
  image_url: string | null;
  is_available: number;
  sale_visibility: 'normal' | 'promotion_only' | 'hidden';
  is_handcrafted_drink: number;
  is_qualifying_cup: number;
  allow_choice_of_beans: number;
  allow_espresso_shot: number;
  allow_choice_of_milk: number;
  allow_choice_of_sweetness: number;
  allow_ice_level: number;
  allow_temperature: number;
  allow_sparkling_mixer: number;
  allow_order_type: number;
  allow_remarks: number;
  item_sort_order: number;
  item_created_at: Date;
  item_updated_at: Date;
  item_archived_at: Date | null;
  total_units_sold: number | null;
  total_revenue_rm: string | null;
  last_ordered_at: Date | null;
  modifier_group_id: number | null;
  modifier_group_code: string | null;
  modifier_group_name: string | null;
  modifier_group_selection_type: string | null;
  modifier_group_min_select: number | null;
  modifier_group_max_select: number | null;
  modifier_group_is_required: number | null;
  modifier_group_sort_order: number | null;
  modifier_option_id: number | null;
  modifier_option_code: string | null;
  modifier_option_name: string | null;
  modifier_option_price_delta_rm: string | null;
  modifier_option_token_price_delta: number | null;
  modifier_option_sort_order: number | null;
  modifier_option_is_active: number | null;
};

type AdminMenuModifierOption = {
  id: number;
  code: string;
  name: string;
  price_delta_rm: string;
  token_price_delta: number;
  sort_order: number;
  is_active: boolean;
};

type AdminMenuModifierGroup = {
  id: number;
  code: string;
  name: string;
  selection_type: string;
  min_select: number;
  max_select: number;
  is_required: boolean;
  sort_order: number;
  options: Array<AdminMenuModifierOption>;
};

type AdminMenuItem = {
  id: number;
  code: string;
  name: string;
  description: string | null;
  base_price_rm: string;
  counter_price_rm: string;
  base_price_token: number;
  base_calories_kcal: number;
  image_url: string | null;
  is_available: boolean;
  is_active: boolean;
  sale_visibility: 'normal' | 'promotion_only' | 'hidden';
  is_handcrafted_drink: boolean;
  is_qualifying_cup: boolean;
  allow_choice_of_beans: boolean;
  allow_espresso_shot: boolean;
  allow_choice_of_milk: boolean;
  allow_choice_of_sweetness: boolean;
  allow_ice_level: boolean;
  allow_temperature: boolean;
  allow_sparkling_mixer: boolean;
  allow_order_type: boolean;
  allow_remarks: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  retention_review_at: string | null;
  retention_review_due: boolean;
  sales_count: number;
  total_revenue_rm: string;
  last_ordered_at: string | null;
  modifier_groups: Array<AdminMenuModifierGroup>;
  subcategory_id: number | null;
  subcategory_code: string | null;
  subcategory_name: string | null;
  product_kind_code: string;
  product_kind_name: string;
};

type AdminMenuSubcategory = {
  id: number;
  code: string;
  name: string;
  category_id: number;
  category_code: string;
  category_name: string;
  sort_order: number;
  is_active: boolean;
  product_kind_code: string;
  product_kind_name: string;
};

type AdminMenuCategory = {
  id: number;
  code: string;
  name: string;
  sort_order: number;
  is_active: boolean;
  product_kind_code: string;
  product_kind_name: string;
  subcategories: Array<AdminMenuSubcategory>;
  items: Array<AdminMenuItem>;
};

type AdminMenuResponse = {
  categories: Array<AdminMenuCategory>;
  subcategories: Array<AdminMenuSubcategory>;
};

function resolveProductKind(productKindCode: string | null | undefined, categoryCode?: string, isHandcraftedDrink?: boolean): { code: string; name: string } {
  const normalizedCategory = String(categoryCode ?? '').trim().toLowerCase();
  const inferredFromCategory = (() => {
    switch (normalizedCategory) {
      case 'coffee':
      case 'non_coffee':
      case 'coffee_craft':
      case 'mocktails':
      case 'chocolate':
      case 'matcha':
      case 'flavoured_coffee':
      case 'tea':
      case 'drinks':
      case 'beverages':
        return { code: 'drink', name: 'Drinks' };
      case 'food':
      case 'dessert':
      case 'desserts':
      case 'pastries':
      case 'pastry':
      case 'bakery':
        return { code: 'food', name: 'Food' };
      case 'merchandise':
        return { code: 'merchandise', name: 'Merchandise' };
      case 'candles':
      case '5luxe_scents_co':
      case '5luxe-scents-co':
        return { code: 'candle', name: 'Candles' };
      default:
        return isHandcraftedDrink ? { code: 'drink', name: 'Drinks' } : null;
    }
  })();

  switch (String(productKindCode ?? '').trim().toLowerCase()) {
    case 'drink':
      return { code: 'drink', name: 'Drinks' };
    case 'food':
      return { code: 'food', name: 'Food' };
    case 'merchandise':
      return { code: 'merchandise', name: 'Merchandise' };
    case 'candle':
      return { code: 'candle', name: 'Candles' };
    case 'other':
      return inferredFromCategory ?? { code: 'other', name: 'Other' };
    default:
      return inferredFromCategory ?? { code: 'other', name: 'Other' };
  }
}

export async function registerAdminMenuRoutes(app: FastifyInstance): Promise<void> {
  app.get('/v1/admin/menu', { preHandler: authenticateAdminRequest }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'marketing_admin', 'operations_admin']);
    const [rows] = await mysqlPool.query<Array<AdminMenuRow>>(
      `
        SELECT
          c.id AS category_id,
          c.code AS category_code,
          c.name AS category_name,
          COALESCE(NULLIF(LOWER(c.product_kind_code), ''), CASE
            WHEN LOWER(c.code) IN ('coffee', 'non_coffee') THEN 'drink'
            WHEN LOWER(c.code) = 'food' THEN 'food'
            WHEN LOWER(c.code) = 'merchandise' THEN 'merchandise'
            WHEN LOWER(c.code) = 'candles' THEN 'candle'
            ELSE 'other'
          END) AS category_product_kind_code,
          c.sort_order AS category_sort_order,
          c.is_active AS category_is_active,
          sc.id AS subcategory_id,
          sc.code AS subcategory_code,
          sc.name AS subcategory_name,
          sc.sort_order AS subcategory_sort_order,
          sc.is_active AS subcategory_is_active,
          i.id AS item_id,
          i.code AS item_code,
          i.name AS item_name,
          i.description AS item_description,
          CAST(i.base_price_rm AS CHAR) AS base_price_rm,
          CAST(i.counter_price_rm AS CHAR) AS counter_price_rm,
          i.base_price_token,
          i.base_calories_kcal,
          i.image_url,
          i.is_active AS is_available,
          i.sale_visibility,
          i.is_handcrafted_drink,
          i.is_qualifying_cup,
          i.allow_choice_of_beans,
          i.allow_espresso_shot,
          i.allow_choice_of_milk,
          i.allow_choice_of_sweetness,
          i.allow_ice_level,
          i.allow_temperature,
          i.allow_sparkling_mixer,
          i.allow_order_type,
          i.allow_remarks,
          i.sort_order AS item_sort_order,
          i.created_at AS item_created_at,
          i.updated_at AS item_updated_at,
          i.archived_at AS item_archived_at,
          sales.total_units_sold,
          sales.total_revenue_rm,
          sales.last_ordered_at,
          img.id AS modifier_group_id,
          img.code AS modifier_group_code,
          img.name AS modifier_group_name,
          img.selection_type AS modifier_group_selection_type,
          img.min_select AS modifier_group_min_select,
          img.max_select AS modifier_group_max_select,
          img.is_required AS modifier_group_is_required,
          img.sort_order AS modifier_group_sort_order,
          imo.id AS modifier_option_id,
          imo.code AS modifier_option_code,
          imo.name AS modifier_option_name,
          CAST(imo.price_delta_rm AS CHAR) AS modifier_option_price_delta_rm,
          imo.token_price_delta AS modifier_option_token_price_delta,
          imo.sort_order AS modifier_option_sort_order,
          imo.is_active AS modifier_option_is_active
        FROM menu_categories c
        LEFT JOIN menu_items i
          ON i.category_id = c.id
         AND EXISTS (
           SELECT 1
           FROM menu_item_tenants tenant_item
           WHERE tenant_item.menu_item_id = i.id
             AND tenant_item.tenant_id = :tenantId
         )
        LEFT JOIN menu_subcategories sc
          ON sc.id = i.subcategory_id
        LEFT JOIN (
          SELECT
            oi.menu_item_id,
            SUM(oi.quantity) AS total_units_sold,
            CAST(SUM(oi.line_subtotal_rm) AS CHAR) AS total_revenue_rm,
            MAX(o.created_at) AS last_ordered_at
          FROM order_items oi
          JOIN orders o ON o.id = oi.order_id
          WHERE o.status IN ('paid', 'accepted', 'preparing', 'ready_for_pickup', 'collected')
            AND oi.line_type = 'sale'
          GROUP BY oi.menu_item_id
        ) sales
          ON sales.menu_item_id = i.id
        LEFT JOIN item_modifier_groups img
          ON img.menu_item_id = i.id
        LEFT JOIN item_modifier_options imo
          ON imo.modifier_group_id = img.id
        ORDER BY c.sort_order ASC, c.id ASC, i.name ASC, i.id ASC
      `,
      { tenantId: request.adminAuth.tenantId }
    );

    return buildMenuResponse(rows);
  });

  app.get('/v1/admin/reports/products', { preHandler: authenticateAdminRequest }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'marketing_admin', 'operations_admin']);
    const reportQuery = z.object({
      selected_date: z.string().datetime().optional(),
      store_id: z.coerce.number().int().positive().optional(),
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
      from_date: z.iso.date().optional(),
      to_date: z.iso.date().optional()
    }).superRefine((value, context) => {
      if (Boolean(value.from_date) !== Boolean(value.to_date)
        || (value.from_date && value.to_date && value.from_date > value.to_date)
        || (value.from_date && (value.month || value.selected_date))
        || (value.month && value.selected_date)) {
        context.addIssue({ code: 'custom', message: 'Provide an ordered date range, a month, or a single date.' });
      }
    }).parse(request.query);
    const selectedDateRaw = reportQuery.selected_date;
    const selectedDate = selectedDateRaw ? new Date(selectedDateRaw) : null;
    const safeSelectedDate = selectedDate && !Number.isNaN(selectedDate.getTime()) ? selectedDate : null;
    const selectedDateEnd = safeSelectedDate ? new Date(safeSelectedDate.getTime() + 24 * 60 * 60 * 1000) : null;
    const month = reportQuery.month ?? null;

    const [rows] = await mysqlPool.query<Array<AdminMenuRow>>(
      `
        SELECT
          c.id AS category_id,
          c.code AS category_code,
          c.name AS category_name,
          COALESCE(NULLIF(LOWER(c.product_kind_code), ''), CASE
            WHEN LOWER(c.code) IN ('coffee', 'non_coffee') THEN 'drink'
            WHEN LOWER(c.code) = 'food' THEN 'food'
            WHEN LOWER(c.code) = 'merchandise' THEN 'merchandise'
            WHEN LOWER(c.code) = 'candles' THEN 'candle'
            ELSE 'other'
          END) AS category_product_kind_code,
          c.sort_order AS category_sort_order,
          c.is_active AS category_is_active,
          sc.id AS subcategory_id,
          sc.code AS subcategory_code,
          sc.name AS subcategory_name,
          sc.sort_order AS subcategory_sort_order,
          sc.is_active AS subcategory_is_active,
          i.id AS item_id,
          i.code AS item_code,
          i.name AS item_name,
          i.description AS item_description,
          CAST(i.base_price_rm AS CHAR) AS base_price_rm,
          CAST(i.counter_price_rm AS CHAR) AS counter_price_rm,
          i.base_price_token,
          i.base_calories_kcal,
          i.image_url,
          i.is_active AS is_available,
          i.sale_visibility,
          i.is_handcrafted_drink,
          i.is_qualifying_cup,
          i.allow_choice_of_beans,
          i.allow_espresso_shot,
          i.allow_choice_of_milk,
          i.allow_choice_of_sweetness,
          i.allow_ice_level,
          i.allow_temperature,
          i.allow_sparkling_mixer,
          i.allow_order_type,
          i.allow_remarks,
          i.sort_order AS item_sort_order,
          i.created_at AS item_created_at,
          i.updated_at AS item_updated_at,
          i.archived_at AS item_archived_at,
          sales.total_units_sold,
          sales.total_revenue_rm,
          sales.last_ordered_at,
          img.id AS modifier_group_id,
          img.code AS modifier_group_code,
          img.name AS modifier_group_name,
          img.selection_type AS modifier_group_selection_type,
          img.min_select AS modifier_group_min_select,
          img.max_select AS modifier_group_max_select,
          img.is_required AS modifier_group_is_required,
          img.sort_order AS modifier_group_sort_order,
          imo.id AS modifier_option_id,
          imo.code AS modifier_option_code,
          imo.name AS modifier_option_name,
          CAST(imo.price_delta_rm AS CHAR) AS modifier_option_price_delta_rm,
          imo.token_price_delta AS modifier_option_token_price_delta,
          imo.sort_order AS modifier_option_sort_order,
          imo.is_active AS modifier_option_is_active
        FROM menu_categories c
        JOIN menu_items i
          ON i.category_id = c.id
         AND EXISTS (
           SELECT 1
           FROM menu_item_tenants tenant_item
           WHERE tenant_item.menu_item_id = i.id
             AND tenant_item.tenant_id = :tenantId
         )
        LEFT JOIN menu_subcategories sc
          ON sc.id = i.subcategory_id
        LEFT JOIN (
          SELECT
            oi.menu_item_id,
            SUM(oi.quantity) AS total_units_sold,
            CAST(SUM(oi.line_subtotal_rm) AS CHAR) AS total_revenue_rm,
            MAX(o.created_at) AS last_ordered_at
          FROM order_items oi
          JOIN orders o ON o.id = oi.order_id
          JOIN stores report_store ON report_store.id = o.store_id
          JOIN admin_tenants report_tenant ON report_tenant.id = report_store.tenant_id
          WHERE report_tenant.code = :tenantCode
            AND (:storeId IS NULL OR report_store.id = :storeId)
            AND (:month IS NULL OR DATE_FORMAT(CONVERT_TZ(o.created_at, '+00:00', '+08:00'), '%Y-%m') = :month)
            AND (:selectedDate IS NULL OR (o.created_at >= :selectedDate AND o.created_at < :selectedDateEnd))
            AND (:fromDate IS NULL OR DATE(CONVERT_TZ(o.created_at, '+00:00', '+08:00')) BETWEEN :fromDate AND :toDate)
            AND o.status IN ('paid', 'accepted', 'preparing', 'ready_for_pickup', 'collected')
            AND oi.line_type = 'sale'
          GROUP BY oi.menu_item_id
        ) sales
          ON sales.menu_item_id = i.id
        LEFT JOIN item_modifier_groups img
          ON img.menu_item_id = i.id
        LEFT JOIN item_modifier_options imo
          ON imo.modifier_group_id = img.id
        ORDER BY c.sort_order ASC, c.id ASC, i.name ASC, i.id ASC
      `,
      {
        tenantId: request.adminAuth.tenantId,
        tenantCode: request.adminAuth.tenantCode,
        storeId: reportQuery.store_id ?? null,
        month,
        selectedDate: safeSelectedDate,
        selectedDateEnd,
        fromDate: reportQuery.from_date ?? null,
        toDate: reportQuery.to_date ?? null
      }
    );

    const [segmentRows] = await mysqlPool.query<Array<RowDataPacket & {
      menu_item_id: number;
      customer_units_sold: string | number;
      customer_revenue_rm: string | number;
      employee_units_sold: string | number;
      employee_revenue_rm: string | number;
    }>>(
      `
        SELECT
          oi.menu_item_id,
          COALESCE(SUM(CASE WHEN COALESCE(ctm.is_employee, 0) = 0 THEN oi.quantity ELSE 0 END), 0) AS customer_units_sold,
          COALESCE(SUM(CASE WHEN COALESCE(ctm.is_employee, 0) = 0 THEN oi.line_subtotal_rm ELSE 0 END), 0) AS customer_revenue_rm,
          COALESCE(SUM(CASE WHEN COALESCE(ctm.is_employee, 0) = 1 THEN oi.quantity ELSE 0 END), 0) AS employee_units_sold,
          COALESCE(SUM(CASE WHEN COALESCE(ctm.is_employee, 0) = 1 THEN oi.line_subtotal_rm ELSE 0 END), 0) AS employee_revenue_rm
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        JOIN stores report_store ON report_store.id = o.store_id
        JOIN admin_tenants report_tenant ON report_tenant.id = report_store.tenant_id
        LEFT JOIN customer_tenant_memberships ctm
          ON ctm.user_id = o.user_id
         AND ctm.tenant_id = report_tenant.id
        WHERE report_tenant.code = :tenantCode
          AND (:storeId IS NULL OR report_store.id = :storeId)
          AND (:month IS NULL OR DATE_FORMAT(CONVERT_TZ(o.created_at, '+00:00', '+08:00'), '%Y-%m') = :month)
          AND (:selectedDate IS NULL OR (o.created_at >= :selectedDate AND o.created_at < :selectedDateEnd))
            AND (:fromDate IS NULL OR DATE(CONVERT_TZ(o.created_at, '+00:00', '+08:00')) BETWEEN :fromDate AND :toDate)
          AND o.status IN ('paid', 'accepted', 'preparing', 'ready_for_pickup', 'collected')
          AND oi.line_type = 'sale'
        GROUP BY oi.menu_item_id
      `,
      {
        tenantCode: request.adminAuth.tenantCode,
        storeId: reportQuery.store_id ?? null,
        month,
        selectedDate: safeSelectedDate,
        selectedDateEnd,
        fromDate: reportQuery.from_date ?? null,
        toDate: reportQuery.to_date ?? null
      }
    );

    const [monthRows] = await mysqlPool.query<Array<RowDataPacket & { month_key: string }>>(
      `
        SELECT DISTINCT DATE_FORMAT(CONVERT_TZ(o.created_at, '+00:00', '+08:00'), '%Y-%m') AS month_key
        FROM orders o
        JOIN stores report_store ON report_store.id = o.store_id
        JOIN admin_tenants report_tenant ON report_tenant.id = report_store.tenant_id
        WHERE report_tenant.code = :tenantCode
          AND (:storeId IS NULL OR report_store.id = :storeId)
          AND o.status IN ('paid', 'accepted', 'preparing', 'ready_for_pickup', 'collected')
        ORDER BY month_key DESC
      `,
      {
        tenantCode: request.adminAuth.tenantCode,
        storeId: reportQuery.store_id ?? null
      }
    );

    const segmentByItemId = new Map<number, ProductSegmentBreakdown>();
    for (const row of segmentRows) {
      segmentByItemId.set(Number(row.menu_item_id), {
        customerUnitsSold: Number(row.customer_units_sold || 0),
        customerRevenueRm: Number(row.customer_revenue_rm || 0),
        employeeUnitsSold: Number(row.employee_units_sold || 0),
        employeeRevenueRm: Number(row.employee_revenue_rm || 0)
      });
    }

    return {
      ...buildProductReportResponse(buildMenuResponse(rows), segmentByItemId),
      selectedStoreId: reportQuery.store_id ?? null,
      selectedMonth: month,
      selectedFromDate: reportQuery.from_date ?? null,
      selectedToDate: reportQuery.to_date ?? null,
      availableMonths: monthRows.map((row) => row.month_key).filter(Boolean)
    };
  });

  app.post('/v1/admin/menu/items', { preHandler: authenticateAdminRequest }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'marketing_admin']);
    const payload = adminMenuUpsertSchema.parse(request.body);
    const connection = await mysqlPool.getConnection();
    await connection.query("SET time_zone = '+00:00'");

    try {
      await connection.beginTransaction();

      const categoryId = await resolveCategoryId(connection, payload.category_code);
      const subcategoryId = await resolveSubcategoryId(connection, payload.category_code, payload.subcategory_code);
      const itemCode = generateMenuCode(payload.name);
      const itemResult = await connection.execute<ResultSetHeader>(
        `
          INSERT INTO menu_items (
            category_id,
            subcategory_id,
            code,
            name,
            description,
            base_price_rm,
            counter_price_rm,
            base_price_token,
            is_handcrafted_drink,
            is_qualifying_cup,
            is_active,
            sale_visibility,
            image_url,
            sort_order,
            allow_choice_of_beans,
            allow_espresso_shot,
            allow_choice_of_milk,
            allow_choice_of_sweetness,
            allow_ice_level,
            allow_temperature,
            allow_sparkling_mixer,
            allow_order_type,
            allow_remarks,
            created_at,
            updated_at
          )
          VALUES (
            :categoryId,
            :subcategoryId,
            :code,
            :name,
            :description,
            :basePriceRm,
            :counterPriceRm,
            :basePriceToken,
            :isHandcraftedDrink,
            :isQualifyingCup,
            :isActive,
            :saleVisibility,
            :imageUrl,
            :sortOrder,
            :allowChoiceOfBeans,
            :allowEspressoShot,
            :allowChoiceOfMilk,
            :allowChoiceOfSweetness,
            :allowIceLevel,
            :allowTemperature,
            :allowSparklingMixer,
            :allowOrderType,
            :allowRemarks,
            UTC_TIMESTAMP(),
            UTC_TIMESTAMP()
          )
        `,
        {
          categoryId,
          subcategoryId,
          code: itemCode,
          name: payload.name,
          description: nullableString(payload.description),
          basePriceRm: payload.base_price_rm.toFixed(2),
          counterPriceRm: (payload.counter_price_rm ?? payload.base_price_rm).toFixed(2),
          basePriceToken: payload.base_price_token,
          isHandcraftedDrink: payload.is_handcrafted_drink ?? 0,
          isQualifyingCup: payload.is_qualifying_cup ?? 0,
          isActive: payload.is_active ?? true,
          saleVisibility: payload.sale_visibility ?? 'normal',
          imageUrl: nullableString(payload.image_url),
          sortOrder: payload.sort_order ?? 0,
          allowChoiceOfBeans: payload.allow_choice_of_beans ?? payload.is_handcrafted_drink ?? 0,
          allowEspressoShot: payload.allow_espresso_shot ?? payload.is_handcrafted_drink ?? 0,
          allowChoiceOfMilk: payload.allow_choice_of_milk ?? payload.is_handcrafted_drink ?? 0,
          allowChoiceOfSweetness: payload.allow_choice_of_sweetness ?? payload.is_handcrafted_drink ?? 0,
          allowIceLevel: payload.allow_ice_level ?? payload.is_handcrafted_drink ?? 0,
          allowTemperature: payload.allow_temperature ?? payload.is_handcrafted_drink ?? 0,
          allowSparklingMixer: payload.allow_sparkling_mixer ?? payload.is_handcrafted_drink ?? 0,
          allowOrderType: payload.allow_order_type ?? payload.is_handcrafted_drink ?? 0,
          allowRemarks: payload.allow_remarks ?? payload.is_handcrafted_drink ?? 0
        }
      );

      const menuItemId = itemResult[0].insertId;
      await connection.execute(
        `INSERT INTO menu_item_tenants (tenant_id, menu_item_id)
         VALUES (:tenantId, :menuItemId)`,
        { tenantId: request.adminAuth.tenantId, menuItemId }
      );
      await replaceMenuModifiers(connection, menuItemId, payload.modifier_groups);

      if (payload.is_active === false) {
        await unlinkArchivedMenuItemConfiguration(connection, menuItemId);
      }

      await connection.commit();

      return {
        item: await loadMenuItemById(menuItemId, request.adminAuth.tenantId)
      };
    } catch (error) {
      await connection.rollback();
      if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
        throw new ApiError(409, 'menu_item_conflict', 'Menu item code already exists.');
      }
      throw error;
    } finally {
      connection.release();
    }
  });

  app.post(
    '/v1/admin/menu/uploads',
    {
      preHandler: authenticateAdminRequest,
      bodyLimit: 10 * 1024 * 1024
    },
    async (request) => {
      const payload = adminMenuImageUploadSchema.parse(request.body);
      const base64Payload = payload.data_url.includes('base64,')
        ? payload.data_url.split('base64,').pop() || ''
        : payload.data_url;

      const fileBuffer = Buffer.from(base64Payload, 'base64');
      if (fileBuffer.length === 0 || fileBuffer.length > 8 * 1024 * 1024) {
        throw new ApiError(400, 'invalid_upload', 'Menu images must be between 1 byte and 8 MB.');
      }

      let optimizedContent: Buffer;
      try {
        optimizedContent = await sharp(fileBuffer, { limitInputPixels: 32_000_000 })
          .rotate()
          .resize({ width: 1200, height: 1200, fit: 'cover', position: 'attention' })
          .webp({ quality: 82, effort: 4 })
          .toBuffer();
      } catch {
        throw new ApiError(400, 'invalid_upload', 'Please upload a valid PNG, JPEG, or WebP image.');
      }

      const uploadName = `${Date.now()}-${randomUUID()}-${slugifyFileName(payload.file_name)}.webp`;
      const assetPath = `/assets/menu/uploads/${uploadName}`;

      await saveMediaAsset({
        assetPath,
        fileName: `${slugifyFileName(payload.file_name)}.webp`,
        mimeType: 'image/webp',
        content: optimizedContent
      });

      return {
        image_url: assetPath
      };
    }
  );

  app.patch('/v1/admin/menu/items/:menuItemId', { preHandler: authenticateAdminRequest }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'marketing_admin']);
    const menuItemId = z.coerce.number().int().positive().parse((request.params as { menuItemId: string }).menuItemId);
    const payload = adminMenuPatchSchema.parse(request.body);
    const connection = await mysqlPool.getConnection();
    await connection.query("SET time_zone = '+00:00'");

    try {
      await connection.beginTransaction();

      const [existingRows] = await connection.query<Array<RowDataPacket & { id: number; name: string; category_code: string }>>(
        `
          SELECT
            i.id,
            i.name,
            c.code AS category_code
          FROM menu_items i
          JOIN menu_categories c ON c.id = i.category_id
          JOIN menu_item_tenants tenant_item
            ON tenant_item.menu_item_id = i.id
           AND tenant_item.tenant_id = :tenantId
          WHERE i.id = :menuItemId
          LIMIT 1
        `,
        { menuItemId, tenantId: request.adminAuth.tenantId }
      );

      if (!existingRows[0]) {
        throw new ApiError(404, 'menu_item_not_found', 'Menu item was not found.');
      }

      const updateFields: string[] = [];
      const updateParams: Record<string, unknown> = {
        menuItemId
      };

      if (payload.category_code) {
        updateFields.push('category_id = :categoryId');
        updateParams.categoryId = await resolveCategoryId(connection, payload.category_code);
      }
      if (payload.subcategory_code !== undefined) {
        const categoryCodeForSubcategory = payload.category_code || existingRows[0].category_code;
        updateFields.push('subcategory_id = :subcategoryId');
        updateParams.subcategoryId = await resolveSubcategoryId(
          connection,
          categoryCodeForSubcategory,
          payload.subcategory_code,
          true
        );
      }
      if (payload.name !== undefined) {
        updateFields.push('name = :name');
        updateParams.name = payload.name;
      }
      if (payload.description !== undefined) {
        updateFields.push('description = :description');
        updateParams.description = nullableString(payload.description);
      }
      if (payload.base_price_rm !== undefined) {
        updateFields.push('base_price_rm = :basePriceRm');
        updateParams.basePriceRm = payload.base_price_rm.toFixed(2);
      }
      if (payload.counter_price_rm !== undefined) {
        updateFields.push('counter_price_rm = :counterPriceRm');
        updateParams.counterPriceRm = payload.counter_price_rm.toFixed(2);
      }
      if (payload.base_price_token !== undefined) {
        updateFields.push('base_price_token = :basePriceToken');
        updateParams.basePriceToken = payload.base_price_token;
      }
      if (payload.image_url !== undefined) {
        updateFields.push('image_url = :imageUrl');
        updateParams.imageUrl = nullableString(payload.image_url);
      }
      if (payload.sale_visibility !== undefined) {
        updateFields.push('sale_visibility = :saleVisibility');
        updateParams.saleVisibility = payload.sale_visibility;
      }
      if (payload.is_active !== undefined) {
        updateFields.push('is_active = :isActive');
        updateFields.push(payload.is_active
          ? 'archived_at = NULL'
          : 'archived_at = COALESCE(archived_at, UTC_TIMESTAMP())');
        updateParams.isActive = payload.is_active ? 1 : 0;
      }
      if (payload.is_handcrafted_drink !== undefined) {
        updateFields.push('is_handcrafted_drink = :isHandcraftedDrink');
        updateParams.isHandcraftedDrink = payload.is_handcrafted_drink ? 1 : 0;
      }
      if (payload.is_qualifying_cup !== undefined) {
        updateFields.push('is_qualifying_cup = :isQualifyingCup');
        updateParams.isQualifyingCup = payload.is_qualifying_cup ? 1 : 0;
      }
      if (payload.allow_choice_of_beans !== undefined) {
        updateFields.push('allow_choice_of_beans = :allowChoiceOfBeans');
        updateParams.allowChoiceOfBeans = payload.allow_choice_of_beans ? 1 : 0;
      }
      if (payload.allow_espresso_shot !== undefined) {
        updateFields.push('allow_espresso_shot = :allowEspressoShot');
        updateParams.allowEspressoShot = payload.allow_espresso_shot ? 1 : 0;
      }
      if (payload.allow_choice_of_milk !== undefined) {
        updateFields.push('allow_choice_of_milk = :allowChoiceOfMilk');
        updateParams.allowChoiceOfMilk = payload.allow_choice_of_milk ? 1 : 0;
      }
      if (payload.allow_choice_of_sweetness !== undefined) {
        updateFields.push('allow_choice_of_sweetness = :allowChoiceOfSweetness');
        updateParams.allowChoiceOfSweetness = payload.allow_choice_of_sweetness ? 1 : 0;
      }
      if (payload.allow_ice_level !== undefined) {
        updateFields.push('allow_ice_level = :allowIceLevel');
        updateParams.allowIceLevel = payload.allow_ice_level ? 1 : 0;
      }
      if (payload.allow_temperature !== undefined) {
        updateFields.push('allow_temperature = :allowTemperature');
        updateParams.allowTemperature = payload.allow_temperature ? 1 : 0;
      }
      if (payload.allow_sparkling_mixer !== undefined) {
        updateFields.push('allow_sparkling_mixer = :allowSparklingMixer');
        updateParams.allowSparklingMixer = payload.allow_sparkling_mixer ? 1 : 0;
      }
      if (payload.allow_order_type !== undefined) {
        updateFields.push('allow_order_type = :allowOrderType');
        updateParams.allowOrderType = payload.allow_order_type ? 1 : 0;
      }
      if (payload.allow_remarks !== undefined) {
        updateFields.push('allow_remarks = :allowRemarks');
        updateParams.allowRemarks = payload.allow_remarks ? 1 : 0;
      }
      if (payload.sort_order !== undefined) {
        updateFields.push('sort_order = :sortOrder');
        updateParams.sortOrder = payload.sort_order;
      }

      if (updateFields.length > 0) {
        updateFields.push('updated_at = UTC_TIMESTAMP()');
        const updateAssignments = updateFields
          .filter((field) => field !== 'updated_at = UTC_TIMESTAMP()')
          .map((field) => field.replace(/:([A-Za-z0-9_]+)/g, '?'));
        const updateValues = updateFields
          .filter((field) => field.includes(':'))
          .map((field) => {
            const paramName = field.match(/:([A-Za-z0-9_]+)/)?.[1];
            return paramName ? updateParams[paramName as keyof typeof updateParams] : undefined;
          });
        await connection.execute(
          `
            UPDATE menu_items
            SET ${updateAssignments.concat('updated_at = UTC_TIMESTAMP()').join(', ')}
            WHERE id = ?
          `,
          [...updateValues, menuItemId] as any
        );
      }

      await replaceMenuModifiers(connection, menuItemId, payload.modifier_groups);

      if (payload.is_active === false) {
        await unlinkArchivedMenuItemConfiguration(connection, menuItemId);
      }

      await connection.commit();

      return {
        item: await loadMenuItemById(menuItemId, request.adminAuth.tenantId)
      };
    } catch (error) {
      await connection.rollback();
      if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
        throw new ApiError(409, 'menu_item_conflict', 'Menu item code already exists.');
      }
      throw error;
    } finally {
      connection.release();
    }
  });

  app.delete('/v1/admin/menu/items/:menuItemId', { preHandler: authenticateAdminRequest }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'marketing_admin']);
    const menuItemId = z.coerce.number().int().positive().parse((request.params as { menuItemId: string }).menuItemId);

    const permanent = String((request.query as { permanent?: string }).permanent || '').toLowerCase() === 'true';

    if (permanent) {
      const [rows] = await mysqlPool.query<Array<RowDataPacket & {
        is_active: number;
        order_count: number;
        cup_event_count: number;
      }>>(
        `
          SELECT
            i.is_active,
            (
              SELECT COUNT(*)
              FROM order_items oi
              WHERE oi.menu_item_id = i.id
            ) AS order_count,
            (
              SELECT COUNT(*)
              FROM loyalty_cup_events lce
              WHERE lce.menu_item_id = i.id
            ) AS cup_event_count
          FROM menu_items i
          JOIN menu_item_tenants tenant_item
            ON tenant_item.menu_item_id = i.id
           AND tenant_item.tenant_id = :tenantId
          WHERE i.id = :menuItemId
        `,
        { menuItemId, tenantId: request.adminAuth.tenantId }
      );

      const item = rows[0];
      if (!item) {
        throw new ApiError(404, 'menu_item_not_found', 'Menu item was not found.');
      }

      if (Number(item.is_active) === 1) {
        throw new ApiError(409, 'menu_item_must_be_archived', 'Archive this menu item before permanently deleting it.');
      }

      const orderCount = Number(item.order_count);
      const cupEventCount = Number(item.cup_event_count);
      if (orderCount > 0 || cupEventCount > 0) {
        throw new ApiError(
          409,
          'menu_item_referenced',
          'This archived item is kept because historical orders or loyalty records refer to it.'
        );
      }

      await mysqlPool.execute(
        `DELETE FROM menu_items WHERE id = :menuItemId`,
        { menuItemId }
      );

      return { ok: true, mode: 'deleted' };
    }

    const connection = await mysqlPool.getConnection();
    try {
      await connection.beginTransaction();
      const [result] = await connection.execute<ResultSetHeader>(
        `
          UPDATE menu_items
          SET is_active = 0,
              archived_at = COALESCE(archived_at, UTC_TIMESTAMP()),
              updated_at = UTC_TIMESTAMP()
          WHERE id = :menuItemId
            AND EXISTS (
              SELECT 1
              FROM menu_item_tenants tenant_item
              WHERE tenant_item.menu_item_id = menu_items.id
                AND tenant_item.tenant_id = :tenantId
            )
        `,
        { menuItemId, tenantId: request.adminAuth.tenantId }
      );

      if (result.affectedRows === 0) {
        throw new ApiError(404, 'menu_item_not_found', 'Menu item was not found.');
      }

      await unlinkArchivedMenuItemConfiguration(connection, menuItemId);
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    return { ok: true };
  });

  app.post('/v1/admin/menu/subcategories', { preHandler: authenticateAdminRequest }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'marketing_admin']);
    const payload = adminMenuSubcategoryUpsertSchema.parse(request.body);
    const categoryId = await resolveCategoryId(mysqlPool, payload.category_code);
    const code = await resolveUniqueMenuCode('menu_subcategories', payload.code);

    try {
      const [result] = await mysqlPool.execute<ResultSetHeader>(
        `
          INSERT INTO menu_subcategories (
            category_id,
            code,
            name,
            sort_order,
            is_active,
            created_at,
            updated_at
          )
          VALUES (
            :categoryId,
            :code,
            :name,
            :sortOrder,
            :isActive,
            UTC_TIMESTAMP(),
            UTC_TIMESTAMP()
          )
        `,
        {
          categoryId,
          code,
          name: payload.name,
          sortOrder: payload.sort_order,
          isActive: payload.is_active ? 1 : 0
        }
      );

      return { subcategory: await loadMenuSubcategoryById(result.insertId) };
    } catch (error) {
      if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
        throw new ApiError(409, 'menu_subcategory_conflict', 'Menu subcategory code already exists.');
      }
      throw error;
    }
  });

  app.post('/v1/admin/menu/categories', { preHandler: authenticateAdminRequest }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'marketing_admin']);
    const payload = adminMenuCategoryUpsertSchema.parse(request.body);
    const code = await resolveUniqueMenuCode('menu_categories', payload.code);

    const categoryColumns = await getMenuCategoryColumns();
    const hasProductKindColumn = categoryColumns.has('product_kind_code');
    const insertColumns = ['code', 'name', ...(hasProductKindColumn ? ['product_kind_code'] : []), 'sort_order', 'is_active'];
    const insertPlaceholders = [':code', ':name', ...(hasProductKindColumn ? [':productKindCode'] : []), ':sortOrder', ':isActive'];

    const [result] = await mysqlPool.execute<ResultSetHeader>(
      `
        INSERT INTO menu_categories (
          ${insertColumns.join(', ')}
        )
        VALUES (
          ${insertPlaceholders.join(', ')}
        )
      `,
      {
        code,
        name: payload.name,
        productKindCode: payload.product_kind_code,
        sortOrder: payload.sort_order,
        isActive: payload.is_active ? 1 : 0
      }
    );

    return { category: await loadMenuCategoryById(result.insertId) };
  });

  app.post('/v1/admin/menu/categories/reorder', { preHandler: authenticateAdminRequest }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'marketing_admin']);
    const { category_ids: categoryIds } = adminMenuCategoryReorderSchema.parse(request.body);
    const uniqueCategoryIds = [...new Set(categoryIds)];
    const [rows] = await mysqlPool.query<Array<RowDataPacket & { id: number }>>(
      'SELECT id FROM menu_categories'
    );
    const existingCategoryIds = new Set(rows.map((row) => Number(row.id)));
    if (
      uniqueCategoryIds.length !== categoryIds.length ||
      uniqueCategoryIds.length !== existingCategoryIds.size ||
      uniqueCategoryIds.some((id) => !existingCategoryIds.has(id))
    ) {
      throw new ApiError(400, 'invalid_menu_category_order', 'Refresh the menu categories and try ordering again.');
    }

    const connection = await mysqlPool.getConnection();
    try {
      await connection.beginTransaction();
      for (const [index, categoryId] of uniqueCategoryIds.entries()) {
        await connection.execute(
          `UPDATE menu_categories
              SET sort_order = :sortOrder
            WHERE id = :categoryId`,
          { categoryId, sortOrder: (index + 1) * 10 }
        );
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    return { ok: true };
  });

  app.patch('/v1/admin/menu/categories/:categoryId', { preHandler: authenticateAdminRequest }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'marketing_admin']);
    const categoryId = z.coerce.number().int().positive().parse((request.params as { categoryId: string }).categoryId);
    const payload = adminMenuCategoryUpsertSchema.partial().parse(request.body);
    const updates: string[] = [];
    const params: Record<string, unknown> = { categoryId };

    if (payload.code !== undefined) {
      updates.push('code = :code');
      params.code = payload.code;
    }
    if (payload.name !== undefined) {
      updates.push('name = :name');
      params.name = payload.name;
    }
    if (payload.product_kind_code !== undefined) {
      updates.push('product_kind_code = :productKindCode');
      params.productKindCode = payload.product_kind_code;
    }
    if (payload.sort_order !== undefined) {
      updates.push('sort_order = :sortOrder');
      params.sortOrder = payload.sort_order;
    }
    if (payload.is_active !== undefined) {
      updates.push('is_active = :isActive');
      params.isActive = payload.is_active ? 1 : 0;
    }

    if (updates.length === 0) {
      return { category: await loadMenuCategoryById(categoryId) };
    }

    const categoryColumns = await getMenuCategoryColumns();
    if (!categoryColumns.has('product_kind_code')) {
      const filteredUpdates = updates.filter((update) => update !== 'product_kind_code = :productKindCode');
      if (filteredUpdates.length !== updates.length) {
        delete params.productKindCode;
      }
      updates.length = 0;
      updates.push(...filteredUpdates);
    }

    try {
      await mysqlPool.query(
        `
          UPDATE menu_categories
          SET ${updates.join(', ')}
          WHERE id = :categoryId
        `,
        params as never
      );

      return { category: await loadMenuCategoryById(categoryId) };
    } catch (error) {
      if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
        throw new ApiError(409, 'menu_category_conflict', 'Menu category code already exists.');
      }
      throw error;
    }
  });

  app.delete('/v1/admin/menu/categories/:categoryId', { preHandler: authenticateAdminRequest }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'marketing_admin']);
    const categoryId = z.coerce.number().int().positive().parse((request.params as { categoryId: string }).categoryId);

    const [rows] = await mysqlPool.query<Array<RowDataPacket & {
      category_exists: number;
      item_count: number;
      subcategory_count: number;
    }>>(
      `
        SELECT
          EXISTS(
            SELECT 1
            FROM menu_categories
            WHERE id = :categoryId
          ) AS category_exists,
          (
            SELECT COUNT(*)
            FROM menu_items
            WHERE category_id = :categoryId
          ) AS item_count,
          (
            SELECT COUNT(*)
            FROM menu_subcategories
            WHERE category_id = :categoryId
          ) AS subcategory_count
      `,
      { categoryId }
    );

    const counts = rows[0];
    if (!counts || Number(counts.category_exists) !== 1) {
      throw new ApiError(404, 'menu_category_not_found', 'Menu category was not found.');
    }

    const canHardDelete = Number(counts.item_count) === 0 && Number(counts.subcategory_count) === 0;

    if (canHardDelete) {
      try {
        await mysqlPool.query(
          `
            DELETE FROM menu_categories
            WHERE id = :categoryId
          `,
          { categoryId }
        );

        return { ok: true, mode: 'deleted', item_count: 0, subcategory_count: 0 };
      } catch (error) {
        if (['ER_ROW_IS_REFERENCED', 'ER_ROW_IS_REFERENCED_2'].includes((error as { code?: string }).code ?? '')) {
          throw new ApiError(
            409,
            'menu_category_referenced',
            'This category is referenced by stored data and cannot be permanently removed. It was not changed; archive it instead.'
          );
        }
        throw error;
      }
    }

    await mysqlPool.query(
      `
        UPDATE menu_categories
        SET is_active = 0
        WHERE id = :categoryId
      `,
      { categoryId }
    );

    return {
      ok: true,
      mode: 'archived',
      item_count: Number(counts.item_count),
      subcategory_count: Number(counts.subcategory_count)
    };
  });

  app.patch('/v1/admin/menu/subcategories/:subcategoryId', { preHandler: authenticateAdminRequest }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'marketing_admin']);
    const subcategoryId = z.coerce.number().int().positive().parse((request.params as { subcategoryId: string }).subcategoryId);
    const payload = adminMenuSubcategoryUpsertSchema.partial().parse(request.body);
    const updates: string[] = [];
    const params: Record<string, unknown> = { subcategoryId };

    if (payload.category_code) {
      updates.push('category_id = :categoryId');
      params.categoryId = await resolveCategoryId(mysqlPool, payload.category_code);
    }
    if (payload.code !== undefined) {
      updates.push('code = :code');
      params.code = payload.code;
    }
    if (payload.name !== undefined) {
      updates.push('name = :name');
      params.name = payload.name;
    }
    if (payload.sort_order !== undefined) {
      updates.push('sort_order = :sortOrder');
      params.sortOrder = payload.sort_order;
    }
    if (payload.is_active !== undefined) {
      updates.push('is_active = :isActive');
      params.isActive = payload.is_active ? 1 : 0;
    }

    if (updates.length === 0) {
      return { subcategory: await loadMenuSubcategoryById(subcategoryId) };
    }

    try {
      await mysqlPool.query(
        `
          UPDATE menu_subcategories
          SET ${updates.join(', ')},
              updated_at = UTC_TIMESTAMP()
          WHERE id = :subcategoryId
        `,
        params as never
      );

      return { subcategory: await loadMenuSubcategoryById(subcategoryId) };
    } catch (error) {
      if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
        throw new ApiError(409, 'menu_subcategory_conflict', 'Menu subcategory code already exists.');
      }
      throw error;
    }
  });

  app.delete('/v1/admin/menu/subcategories/:subcategoryId', { preHandler: authenticateAdminRequest }, async (request) => {
    requireAnyAdminRole(request, ['super_admin', 'marketing_admin']);
    const subcategoryId = z.coerce.number().int().positive().parse((request.params as { subcategoryId: string }).subcategoryId);

    const [rows] = await mysqlPool.query<Array<RowDataPacket & {
      subcategory_exists: number;
      item_count: number;
    }>>(
      `
        SELECT
          EXISTS(
            SELECT 1
            FROM menu_subcategories
            WHERE id = :subcategoryId
          ) AS subcategory_exists,
          (
            SELECT COUNT(*)
            FROM menu_items
            WHERE subcategory_id = :subcategoryId
          ) AS item_count
      `,
      { subcategoryId }
    );

    const counts = rows[0];
    if (!counts || Number(counts.subcategory_exists) !== 1) {
      throw new ApiError(404, 'menu_subcategory_not_found', 'Menu subcategory was not found.');
    }

    if (Number(counts.item_count) === 0) {
      try {
        await mysqlPool.query(
          `
            DELETE FROM menu_subcategories
            WHERE id = :subcategoryId
          `,
          { subcategoryId }
        );

        return { ok: true, mode: 'deleted', item_count: 0 };
      } catch (error) {
        if (['ER_ROW_IS_REFERENCED', 'ER_ROW_IS_REFERENCED_2'].includes((error as { code?: string }).code ?? '')) {
          throw new ApiError(
            409,
            'menu_subcategory_referenced',
            'This family is referenced by stored data and cannot be permanently removed. It was not changed; hide it instead.'
          );
        }
        throw error;
      }
    }

    await mysqlPool.query(
      `
        UPDATE menu_subcategories
        SET is_active = 0,
            updated_at = UTC_TIMESTAMP()
        WHERE id = :subcategoryId
      `,
      { subcategoryId }
    );

    return { ok: true, mode: 'archived', item_count: Number(counts.item_count) };
  });
}

function buildMenuResponse(rows: Array<AdminMenuRow>): AdminMenuResponse {
  const categories = new Map<number, AdminMenuCategory>();
  const subcategories = new Map<number, AdminMenuSubcategory>();

  for (const row of rows) {
    let category = categories.get(row.category_id);
    if (!category) {
      const productKind = resolveProductKind(row.category_product_kind_code, row.category_code);
      category = {
        id: row.category_id,
        code: row.category_code,
        name: row.category_name,
        sort_order: row.category_sort_order,
        is_active: row.category_is_active === 1,
        product_kind_code: productKind.code,
        product_kind_name: productKind.name,
        subcategories: [],
        items: []
      };
      categories.set(row.category_id, category);
    }

    if (row.subcategory_id !== null && !subcategories.has(row.subcategory_id)) {
      const subcategory = {
        id: row.subcategory_id,
        code: row.subcategory_code ?? '',
        name: row.subcategory_name ?? '',
        category_id: row.category_id,
        category_code: row.category_code,
        category_name: row.category_name,
        sort_order: row.subcategory_sort_order ?? 0,
        is_active: row.subcategory_is_active === 1,
        product_kind_code: category.product_kind_code,
        product_kind_name: category.product_kind_name
      };
      subcategories.set(row.subcategory_id, subcategory);
      category.subcategories.push(subcategory);
    }

    if (row.item_id === null) {
      continue;
    }

    let item = category.items.find((candidate) => candidate.id === row.item_id);
      if (!item) {
      const productKind = resolveProductKind(row.category_product_kind_code, row.category_code, row.is_handcrafted_drink === 1);
      const archivedAt = row.item_archived_at ? new Date(row.item_archived_at) : null;
      const retentionReviewAt = archivedAt ? new Date(archivedAt) : null;
      retentionReviewAt?.setUTCFullYear(retentionReviewAt.getUTCFullYear() + 5);
      item = {
        id: row.item_id,
        code: row.item_code,
        name: row.item_name,
        description: row.item_description,
        base_price_rm: row.base_price_rm,
        counter_price_rm: row.counter_price_rm,
        base_price_token: row.base_price_token,
        base_calories_kcal: row.base_calories_kcal,
        image_url: row.image_url,
        is_available: row.is_available === 1,
        is_active: row.is_available === 1,
        sale_visibility: row.sale_visibility,
        is_handcrafted_drink: row.is_handcrafted_drink === 1,
        is_qualifying_cup: row.is_qualifying_cup === 1,
        allow_choice_of_beans: row.allow_choice_of_beans === 1,
        allow_espresso_shot: row.allow_espresso_shot === 1,
        allow_choice_of_milk: row.allow_choice_of_milk === 1,
        allow_choice_of_sweetness: row.allow_choice_of_sweetness === 1,
        allow_ice_level: row.allow_ice_level === 1,
        allow_temperature: row.allow_temperature === 1,
        allow_sparkling_mixer: row.allow_sparkling_mixer === 1,
        allow_order_type: row.allow_order_type === 1,
        allow_remarks: row.allow_remarks === 1,
        sort_order: row.item_sort_order,
        created_at: row.item_created_at instanceof Date ? row.item_created_at.toISOString() : new Date(row.item_created_at).toISOString(),
        updated_at: row.item_updated_at instanceof Date ? row.item_updated_at.toISOString() : new Date(row.item_updated_at).toISOString(),
        archived_at: archivedAt?.toISOString() ?? null,
        retention_review_at: retentionReviewAt?.toISOString() ?? null,
        retention_review_due: retentionReviewAt ? retentionReviewAt.getTime() <= Date.now() : false,
        sales_count: row.total_units_sold ?? 0,
        total_revenue_rm: row.total_revenue_rm ?? '0.00',
        last_ordered_at: row.last_ordered_at ? new Date(row.last_ordered_at).toISOString() : null,
        modifier_groups: [],
        subcategory_id: row.subcategory_id,
        subcategory_code: row.subcategory_code,
        subcategory_name: row.subcategory_name,
        product_kind_code: productKind.code,
        product_kind_name: productKind.name
      };
      category.items.push(item);
    }

    if (row.modifier_group_id !== null) {
      let modifierGroup = item.modifier_groups.find(
        (candidate) => candidate.id === row.modifier_group_id
      );

      if (!modifierGroup) {
        modifierGroup = {
          id: row.modifier_group_id,
          code: row.modifier_group_code ?? '',
          name: row.modifier_group_name ?? '',
          selection_type: row.modifier_group_selection_type ?? 'single',
          min_select: row.modifier_group_min_select ?? 0,
          max_select: row.modifier_group_max_select ?? 1,
          is_required: row.modifier_group_is_required === 1,
          sort_order: row.modifier_group_sort_order ?? 0,
          options: []
        };
        item.modifier_groups.push(modifierGroup);
      }

      if (row.modifier_option_id !== null) {
        const hasOption = modifierGroup.options.some(
          (option) => option.id === row.modifier_option_id
        );

        if (!hasOption) {
          modifierGroup.options.push({
            id: row.modifier_option_id,
            code: row.modifier_option_code ?? '',
            name: row.modifier_option_name ?? '',
            price_delta_rm: row.modifier_option_price_delta_rm ?? '0.00',
            token_price_delta: row.modifier_option_token_price_delta ?? 0,
            sort_order: row.modifier_option_sort_order ?? 0,
            is_active: row.modifier_option_is_active === 1
          });
        }
      }
    }
  }

  for (const category of categories.values()) {
    category.items.sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }));
    for (const item of category.items) {
      item.modifier_groups.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
      for (const modifierGroup of item.modifier_groups) {
        modifierGroup.options.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
      }
    }
  }

  return {
    categories: [...categories.values()].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id),
    subcategories: [...subcategories.values()].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
  };
}

type ProductSegmentBreakdown = {
  customerUnitsSold: number;
  customerRevenueRm: number;
  employeeUnitsSold: number;
  employeeRevenueRm: number;
};

type ProductReportProduct = {
  id: number;
  name: string;
  category: string;
  subcategory: string;
  productKind: string;
  quantitySold: number;
  revenueRm: number;
  customerUnitsSold: number;
  customerRevenueRm: number;
  employeeUnitsSold: number;
  employeeRevenueRm: number;
  basePriceRm: number;
  basePriceToken: number;
  lastOrderedAt: string | null;
  imageUrl: string;
  isActive: boolean;
};

type ProductReportResponse = {
  products: ProductReportProduct[];
  chartData: Array<Pick<ProductReportProduct, 'name' | 'quantitySold' | 'revenueRm' | 'customerUnitsSold' | 'employeeUnitsSold'>>;
  summary: {
    totalProducts: number;
    totalUnitsSold: number;
    totalRevenueRm: number;
    customerUnitsSold: number;
    customerRevenueRm: number;
    employeeUnitsSold: number;
    employeeRevenueRm: number;
    topProduct: string;
    topProductUnits: number;
    topProductRevenueRm: number;
    topCustomerProduct: string;
    topCustomerProductUnits: number;
    topCustomerProductRevenueRm: number;
    topEmployeeProduct: string;
    topEmployeeProductUnits: number;
    topEmployeeProductRevenueRm: number;
  };
};

function buildProductReportResponse(
  menuResponse: AdminMenuResponse,
  segmentByItemId: Map<number, ProductSegmentBreakdown> = new Map()
): ProductReportResponse {
  const categories = Array.isArray(menuResponse?.categories) ? menuResponse.categories : [];

  const products = categories.flatMap((category) => {
    const items = Array.isArray(category.items) ? category.items : [];
    return items.map((item) => {
      const lastOrderedAt = item.last_ordered_at ? new Date(item.last_ordered_at) : null;
      const segment = segmentByItemId.get(item.id) ?? {
        customerUnitsSold: 0,
        customerRevenueRm: 0,
        employeeUnitsSold: 0,
        employeeRevenueRm: 0
      };

      return {
        id: item.id,
        name: item.name,
        category: category.name ?? '',
        subcategory: item.subcategory_name ?? category.product_kind_name ?? '',
        productKind: category.product_kind_name ?? '',
        quantitySold: Math.round(item.sales_count ?? 0),
        revenueRm: Number((item.total_revenue_rm ?? '0').toString()),
        customerUnitsSold: Math.round(segment.customerUnitsSold),
        customerRevenueRm: Number(segment.customerRevenueRm.toFixed(2)),
        employeeUnitsSold: Math.round(segment.employeeUnitsSold),
        employeeRevenueRm: Number(segment.employeeRevenueRm.toFixed(2)),
        basePriceRm: Number((item.base_price_rm ?? '0').toString()),
        basePriceToken: Math.round(item.base_price_token ?? 0),
        lastOrderedAt,
        imageUrl: item.image_url || '',
        isActive: Boolean(item.is_active)
      };
    });
  });

  const sortedProducts = products.sort((a, b) =>
    b.quantitySold - a.quantitySold
      || b.revenueRm - a.revenueRm
      || a.name.localeCompare(b.name)
  );

  const chartData = sortedProducts.slice(0, 5).map((product) => ({
    name: product.name,
    quantitySold: product.quantitySold,
    revenueRm: product.revenueRm,
    customerUnitsSold: product.customerUnitsSold,
    employeeUnitsSold: product.employeeUnitsSold
  }));

  const totalUnitsSold = sortedProducts.reduce((acc, product) => acc + product.quantitySold, 0);
  const totalRevenueRm = sortedProducts.reduce((acc, product) => acc + product.revenueRm, 0);
  const customerUnitsSold = sortedProducts.reduce((acc, product) => acc + product.customerUnitsSold, 0);
  const customerRevenueRm = sortedProducts.reduce((acc, product) => acc + product.customerRevenueRm, 0);
  const employeeUnitsSold = sortedProducts.reduce((acc, product) => acc + product.employeeUnitsSold, 0);
  const employeeRevenueRm = sortedProducts.reduce((acc, product) => acc + product.employeeRevenueRm, 0);
  const topProduct = sortedProducts[0] || null;
  const topCustomerProduct = [...sortedProducts]
    .filter((product) => product.customerUnitsSold > 0)
    .sort((a, b) => b.customerUnitsSold - a.customerUnitsSold || b.customerRevenueRm - a.customerRevenueRm || a.name.localeCompare(b.name))[0] || null;
  const topEmployeeProduct = [...sortedProducts]
    .filter((product) => product.employeeUnitsSold > 0)
    .sort((a, b) => b.employeeUnitsSold - a.employeeUnitsSold || b.employeeRevenueRm - a.employeeRevenueRm || a.name.localeCompare(b.name))[0] || null;

  return {
    products: sortedProducts.map((product) => ({
      ...product,
      lastOrderedAt: product.lastOrderedAt ? product.lastOrderedAt.toISOString() : null
    })),
    chartData,
    summary: {
      totalProducts: sortedProducts.length,
      totalUnitsSold,
      totalRevenueRm: Number(totalRevenueRm.toFixed(2)),
      customerUnitsSold,
      customerRevenueRm: Number(customerRevenueRm.toFixed(2)),
      employeeUnitsSold,
      employeeRevenueRm: Number(employeeRevenueRm.toFixed(2)),
      topProduct: topProduct?.name ?? '',
      topProductUnits: topProduct?.quantitySold || 0,
      topProductRevenueRm: Number((topProduct?.revenueRm || 0).toFixed(2)),
      topCustomerProduct: topCustomerProduct?.name ?? '',
      topCustomerProductUnits: topCustomerProduct?.customerUnitsSold || 0,
      topCustomerProductRevenueRm: Number((topCustomerProduct?.customerRevenueRm || 0).toFixed(2)),
      topEmployeeProduct: topEmployeeProduct?.name ?? '',
      topEmployeeProductUnits: topEmployeeProduct?.employeeUnitsSold || 0,
      topEmployeeProductRevenueRm: Number((topEmployeeProduct?.employeeRevenueRm || 0).toFixed(2))
    }
  };
}

async function loadMenuItemById(menuItemId: number, tenantId: number): Promise<AdminMenuItem | null> {
  const [rows] = await mysqlPool.query<Array<AdminMenuRow>>(
    `
      SELECT
        c.id AS category_id,
        c.code AS category_code,
        c.name AS category_name,
        c.sort_order AS category_sort_order,
        c.is_active AS category_is_active,
        sc.id AS subcategory_id,
        sc.code AS subcategory_code,
        sc.name AS subcategory_name,
        sc.sort_order AS subcategory_sort_order,
        sc.is_active AS subcategory_is_active,
        i.id AS item_id,
        i.code AS item_code,
        i.name AS item_name,
        i.description AS item_description,
        CAST(i.base_price_rm AS CHAR) AS base_price_rm,
        CAST(i.counter_price_rm AS CHAR) AS counter_price_rm,
        i.base_price_token,
        i.image_url,
        i.is_active AS is_available,
        i.is_handcrafted_drink,
        i.is_qualifying_cup,
        i.allow_choice_of_beans,
        i.allow_espresso_shot,
        i.allow_choice_of_milk,
        i.allow_choice_of_sweetness,
        i.allow_ice_level,
        i.allow_temperature,
        i.allow_sparkling_mixer,
        i.allow_order_type,
        i.allow_remarks,
        i.sort_order AS item_sort_order,
        i.created_at AS item_created_at,
        i.updated_at AS item_updated_at,
        i.archived_at AS item_archived_at,
        sales.total_units_sold,
        sales.total_revenue_rm,
        sales.last_ordered_at,
        img.id AS modifier_group_id,
        img.code AS modifier_group_code,
        img.name AS modifier_group_name,
        img.selection_type AS modifier_group_selection_type,
        img.min_select AS modifier_group_min_select,
        img.max_select AS modifier_group_max_select,
        img.is_required AS modifier_group_is_required,
        img.sort_order AS modifier_group_sort_order,
        imo.id AS modifier_option_id,
        imo.code AS modifier_option_code,
        imo.name AS modifier_option_name,
        CAST(imo.price_delta_rm AS CHAR) AS modifier_option_price_delta_rm,
        imo.token_price_delta AS modifier_option_token_price_delta,
        imo.sort_order AS modifier_option_sort_order,
        imo.is_active AS modifier_option_is_active
      FROM menu_items i
      JOIN menu_categories c ON c.id = i.category_id
      JOIN menu_item_tenants tenant_item
        ON tenant_item.menu_item_id = i.id
       AND tenant_item.tenant_id = :tenantId
      LEFT JOIN menu_subcategories sc ON sc.id = i.subcategory_id
      LEFT JOIN (
        SELECT
          oi.menu_item_id,
          SUM(oi.quantity) AS total_units_sold,
          CAST(SUM(oi.line_subtotal_rm) AS CHAR) AS total_revenue_rm,
          MAX(o.created_at) AS last_ordered_at
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        WHERE o.status IN ('paid', 'accepted', 'preparing', 'ready_for_pickup', 'collected')
          AND oi.line_type = 'sale'
        GROUP BY oi.menu_item_id
      ) sales
        ON sales.menu_item_id = i.id
      LEFT JOIN item_modifier_groups img
        ON img.menu_item_id = i.id
      LEFT JOIN item_modifier_options imo
        ON imo.modifier_group_id = img.id
      WHERE i.id = :menuItemId
      ORDER BY i.name ASC, i.id ASC
    `,
    { menuItemId, tenantId }
  );

  const response = buildMenuResponse(rows);
  return response.categories[0]?.items[0] ?? null;
}

async function resolveCategoryId(
  connection: Pick<Awaited<ReturnType<typeof mysqlPool.getConnection>>, 'query'>,
  categoryCode: string
): Promise<number> {
  const [rows] = await connection.query<Array<RowDataPacket & { id: number }>>(
    `
      SELECT id
      FROM menu_categories
      WHERE code = :categoryCode
      LIMIT 1
    `,
    { categoryCode }
  );

  const category = rows[0];
  if (!category) {
    throw new ApiError(404, 'menu_category_not_found', 'Menu category was not found.');
  }

  return category.id;
}

async function loadMenuCategoryById(categoryId: number): Promise<AdminMenuCategory | null> {
  const [rows] = await mysqlPool.query<Array<RowDataPacket & {
    id: number;
    code: string;
    name: string;
    product_kind_code: string;
    sort_order: number;
    is_active: number;
  }>>(
    `
      SELECT
        id,
        code,
        name,
        COALESCE(NULLIF(LOWER(product_kind_code), ''), CASE
          WHEN LOWER(code) IN ('coffee', 'non_coffee') THEN 'drink'
          WHEN LOWER(code) = 'food' THEN 'food'
          WHEN LOWER(code) = 'merchandise' THEN 'merchandise'
          WHEN LOWER(code) = 'candles' THEN 'candle'
          ELSE 'other'
        END) AS product_kind_code,
        sort_order,
        is_active
      FROM menu_categories
      WHERE id = :categoryId
      LIMIT 1
    `,
    { categoryId }
  );

  const row = rows[0];
  if (!row) return null;
  const productKind = resolveProductKind(row.product_kind_code, row.code);
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    sort_order: row.sort_order,
    is_active: row.is_active === 1,
    product_kind_code: productKind.code,
    product_kind_name: productKind.name,
    subcategories: [],
    items: []
  };
}

async function resolveSubcategoryId(
  connection: Pick<Awaited<ReturnType<typeof mysqlPool.getConnection>>, 'query'>,
  categoryCode: string,
  subcategoryCode: string | null | undefined,
  clearIfMissing = false
): Promise<number | null> {
  const trimmedCode = String(subcategoryCode ?? '').trim();
  if (!trimmedCode) {
    return null;
  }

  const [rows] = await connection.query<Array<RowDataPacket & { id: number }>>(
    `
      SELECT sc.id
      FROM menu_subcategories sc
      JOIN menu_categories c ON c.id = sc.category_id
      WHERE sc.code = :subcategoryCode
        AND c.code = :categoryCode
      LIMIT 1
    `,
    {
      subcategoryCode: trimmedCode,
      categoryCode
    }
  );

  const subcategory = rows[0];
  if (!subcategory) {
    if (clearIfMissing) return null;
    throw new ApiError(404, 'menu_subcategory_not_found', 'Menu subcategory was not found.');
  }

  return subcategory.id;
}

async function loadMenuSubcategoryById(subcategoryId: number): Promise<AdminMenuSubcategory | null> {
  const [rows] = await mysqlPool.query<Array<RowDataPacket & {
    id: number;
    code: string;
    name: string;
    sort_order: number;
    is_active: number;
    category_id: number;
    category_code: string;
    category_name: string;
    category_product_kind_code: string;
  }>>(
    `
      SELECT
        sc.id,
        sc.code,
        sc.name,
        sc.sort_order,
        sc.is_active,
        c.id AS category_id,
        c.code AS category_code,
        c.name AS category_name,
        COALESCE(NULLIF(LOWER(c.product_kind_code), ''), CASE
          WHEN LOWER(c.code) IN ('coffee', 'non_coffee') THEN 'drink'
          WHEN LOWER(c.code) = 'food' THEN 'food'
          WHEN LOWER(c.code) = 'merchandise' THEN 'merchandise'
          WHEN LOWER(c.code) = 'candles' THEN 'candle'
          ELSE 'other'
        END) AS category_product_kind_code
      FROM menu_subcategories sc
      JOIN menu_categories c ON c.id = sc.category_id
      WHERE sc.id = :subcategoryId
      LIMIT 1
    `,
    { subcategoryId }
  );

  const row = rows[0];
  if (!row) return null;
  const productKind = resolveProductKind(row.category_product_kind_code, row.category_code);
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    category_id: row.category_id,
    category_code: row.category_code,
    category_name: row.category_name,
    sort_order: row.sort_order,
    is_active: row.is_active === 1,
    product_kind_code: productKind.code,
    product_kind_name: productKind.name
  };
}

async function replaceMenuModifiers(
  connection: Awaited<ReturnType<typeof mysqlPool.getConnection>>,
  menuItemId: number,
  modifierGroups?: Array<z.infer<typeof adminMenuModifierGroupSchema>>
): Promise<void> {
  if (modifierGroups === undefined) {
    return;
  }

  await connection.execute(
    `
      DELETE FROM item_modifier_groups
      WHERE menu_item_id = :menuItemId
    `,
    { menuItemId }
  );

  for (let groupIndex = 0; groupIndex < modifierGroups.length; groupIndex += 1) {
    const group = modifierGroups[groupIndex];
    const groupCode = generateModifierCode(group.name, groupIndex);
    const [groupResult] = await connection.execute<ResultSetHeader>(
      `
        INSERT INTO item_modifier_groups (
          menu_item_id,
          code,
          name,
          selection_type,
          min_select,
          max_select,
          is_required,
          sort_order
        )
        VALUES (
          :menuItemId,
          :code,
          :name,
          :selectionType,
          :minSelect,
          :maxSelect,
          :isRequired,
          :sortOrder
        )
      `,
      {
        menuItemId,
        code: groupCode,
        name: group.name,
        selectionType: group.selection_type,
        minSelect: group.min_select,
        maxSelect: group.max_select,
        isRequired: group.is_required ? 1 : 0,
        sortOrder: group.sort_order
      }
    );

    const modifierGroupId = groupResult.insertId;
    for (let optionIndex = 0; optionIndex < group.options.length; optionIndex += 1) {
      const option = group.options[optionIndex];
      await connection.execute(
        `
          INSERT INTO item_modifier_options (
            modifier_group_id,
            code,
            name,
            price_delta_rm,
            token_price_delta,
            sort_order,
            is_active
          )
          VALUES (
            :modifierGroupId,
            :code,
            :name,
            :priceDeltaRm,
            :tokenPriceDelta,
            :sortOrder,
            :isActive
          )
        `,
        {
          modifierGroupId,
          code: generateModifierCode(option.name, optionIndex),
          name: option.name,
          priceDeltaRm: Number(option.price_delta_rm).toFixed(2),
          tokenPriceDelta: option.token_price_delta,
          sortOrder: option.sort_order,
          isActive: option.is_active ? 1 : 0
        }
      );
    }
  }
}

/**
 * Archive removes an item from current setup, but never from historical data.
 * Order modifier snapshots and inventory usage/revision records intentionally
 * retain their menu-item references for reporting and audit purposes.
 */
async function unlinkArchivedMenuItemConfiguration(
  connection: Awaited<ReturnType<typeof mysqlPool.getConnection>>,
  menuItemId: number
): Promise<void> {
  await connection.execute(
    'DELETE FROM menu_option_group_items WHERE menu_item_id = :menuItemId',
    { menuItemId }
  );
  await connection.execute(
    'DELETE FROM menu_item_option_exclusions WHERE menu_item_id = :menuItemId',
    { menuItemId }
  );
  await connection.execute(
    'DELETE FROM menu_item_option_nutrition_overrides WHERE menu_item_id = :menuItemId',
    { menuItemId }
  );
  await connection.execute(
    'DELETE FROM inventory_menu_item_recipes WHERE menu_item_id = :menuItemId',
    { menuItemId }
  );
  await connection.execute(
    'DELETE FROM item_modifier_groups WHERE menu_item_id = :menuItemId',
    { menuItemId }
  );
  await connection.execute(
    `UPDATE menu_item_recipe_versions
     SET status = 'archived'
     WHERE menu_item_id = :menuItemId AND status = 'active'`,
    { menuItemId }
  );
}

function generateMenuCode(name: string): string {
  const slug = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20) || 'ITEM';
  return `MENU-${slug}-${randomUUID().slice(0, 8).toUpperCase()}`;
}

function generateModifierCode(name: string, index: number): string {
  const slug = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20) || 'MOD';
  return `MOD-${slug}-${String(index + 1).padStart(2, '0')}`;
}

function nullableString(value: string | undefined | null): string | null {
  if (value === undefined || value === null) {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function slugifyFileName(fileName: string): string {
  const baseName = path.basename(fileName, path.extname(fileName));
  const slug = baseName
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();

  return slug.length > 0 ? slug : 'menu-image';
}
