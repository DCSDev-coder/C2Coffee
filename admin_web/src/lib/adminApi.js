import { isTerminalAdminSessionFailure } from "./adminSessionPolicy";
import {
  ADMIN_LOGOUT_PATH,
  ADMIN_REFRESH_PATH,
  shouldAttachStoredAdminAccessToken,
  shouldAttemptAdminSessionRefresh,
} from "./adminAuthRequestPolicy";
import { showAdminSuccess } from "./adminToast";
import { formatAdminErrorMessage, getRetryAfterSeconds } from "./adminErrorMessage";

export { formatAdminErrorMessage } from "./adminErrorMessage";

function resolveAdminApiBaseUrl(value) {
  const url = new URL(value);
  const isLocalDevelopment = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if ((!isLocalDevelopment && url.protocol !== "https:") ||
      url.username || url.password || url.search || url.hash ||
      (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error("VITE_API_BASE_URL must be a secure API origin without credentials, a path, query parameters, or fragments.");
  }
  return url.origin;
}

const ADMIN_API_BASE_URL = resolveAdminApiBaseUrl(
  import.meta.env.VITE_API_BASE_URL || "https://api.c2coffeeandcandle.com",
);

let refreshSessionPromise = null;
let accessToken = null;
const ADMIN_EXPLICIT_LOGOUT_KEY = "c2_admin_explicit_logout";

export function getAdminApiBaseUrl() {
  return ADMIN_API_BASE_URL;
}

export function loadAdminTokens() {
  if (typeof window === "undefined") {
    return { accessToken: null, refreshToken: null };
  }

  return {
    accessToken,
    // The refresh token is intentionally inaccessible to JavaScript. It lives
    // in an HttpOnly API cookie and is rotated by the refresh endpoint.
    refreshToken: null,
  };
}

export function saveAdminTokens({ accessToken: nextAccessToken }) {
  if (typeof window === "undefined") {
    return;
  }

  accessToken = nextAccessToken || null;
}

export function clearAdminTokens() {
  if (typeof window === "undefined") {
    return;
  }

  accessToken = null;
  // Clear tokens created by the previous browser-storage implementation.
  try {
    window.localStorage.removeItem("c2_admin_access_token");
    window.localStorage.removeItem("c2_admin_refresh_token");
  } catch {
    // In-memory logout must still work when browser storage is unavailable.
  }
}

export function markAdminExplicitlyLoggedOut() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ADMIN_EXPLICIT_LOGOUT_KEY, "1");
  } catch {
    // The in-memory token is still cleared by the caller.
  }
}

export function clearAdminExplicitLogout() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(ADMIN_EXPLICIT_LOGOUT_KEY);
  } catch {
    // Login can continue even when browser storage is unavailable.
  }
}

export function wasAdminExplicitlyLoggedOut() {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(ADMIN_EXPLICIT_LOGOUT_KEY) === "1";
  } catch {
    return false;
  }
}

export async function logoutAdminSession() {
  markAdminExplicitlyLoggedOut();
  const { accessToken: currentAccessToken } = loadAdminTokens();
  if (!currentAccessToken) return;
  await adminRequest(ADMIN_LOGOUT_PATH, {
    method: "POST",
    headers: { Authorization: `Bearer ${currentAccessToken}` },
    suppressSuccessToast: true,
  });
}

function buildAdminError(message, code = "unexpected_error", status = 500) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

export function formatRetryCountdown(totalSeconds) {
  const seconds = Math.max(0, Math.ceil(Number(totalSeconds) || 0));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return [hours, minutes, remainder]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

function broadcastAdminSessionExpired() {
  if (typeof window === "undefined") {
    return;
  }

  window.dispatchEvent(new Event("c2-admin-session-expired"));
}

export async function refreshAdminSession() {
  if (typeof window === "undefined") {
    return null;
  }

  if (!refreshSessionPromise) {
    const performRefresh = async () => {
      let response;
      try {
        response = await fetch(`${getAdminApiBaseUrl()}${ADMIN_REFRESH_PATH}`, {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          credentials: "include",
          body: JSON.stringify({}),
        });
      } catch {
        throw buildAdminError(
          "We could not refresh your admin session. Please try again.",
          "network_error",
          503,
        );
      }

      const isJson = response.headers
        .get("content-type")
        ?.includes("application/json");
      const body = isJson ? await response.json().catch(() => null) : null;

      if (!response.ok) {
        const code =
          body?.error?.code ||
          (response.status === 401
            ? "invalid_refresh_token"
            : "unexpected_error");
        const error = buildAdminError("", code, response.status);
        const terminal = isTerminalAdminSessionFailure(error);
        const message = terminal
          ? "Your admin session has expired. Please sign in again."
          : "We could not refresh your admin session. Please try again.";

        if (terminal) {
          clearAdminTokens();
          broadcastAdminSessionExpired();
        }

        throw buildAdminError(message, code, response.status);
      }

      saveAdminTokens({
        accessToken: body?.access_token || "",
        refreshToken: null,
      });

      return body;
    };

    refreshSessionPromise = (async () => {
      // The refresh cookie is rotated after every successful request. A
      // browser-wide lock prevents two Admin tabs (and React Strict Mode in
      // development) from consuming the same cookie at the same time.
      if (
        typeof navigator !== "undefined" &&
        navigator.locks?.request
      ) {
        return navigator.locks.request(
          "c2-admin-session-refresh",
          { mode: "exclusive" },
          performRefresh,
        );
      }
      return performRefresh();
    })().finally(() => {
      refreshSessionPromise = null;
    });
  }

  return refreshSessionPromise;
}

export async function loadAdminTenants() {
  const response = await adminRequest("/v1/admin/tenants");
  return response.tenants || [];
}

export function requestAdminPasswordChange(payload) {
  return adminRequest("/v1/admin/auth/password-change/request", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function confirmAdminPasswordChange(payload) {
  return adminRequest("/v1/admin/auth/password-change/confirm", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function requestAdminRecoveryEmailVerification(payload) {
  return adminRequest("/v1/admin/auth/email-verification/request", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function confirmAdminRecoveryEmailVerification(payload) {
  return adminRequest("/v1/admin/auth/email-verification/confirm", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function requestAdminPasswordReset(payload) {
  return adminRequest("/v1/admin/auth/password-reset/request", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function confirmAdminPasswordReset(payload) {
  return adminRequest("/v1/admin/auth/password-reset/confirm", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function loadAdminMenu() {
  return adminRequest("/v1/admin/menu");
}

export async function loadAdminOptionLibrary() {
  return adminRequest("/v1/admin/menu/options-library");
}

export async function createAdminOptionGroup(payload) {
  return adminRequest("/v1/admin/menu/options-library/groups", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateAdminOptionGroup(groupId, payload) {
  return adminRequest(
    `/v1/admin/menu/options-library/groups/${encodeURIComponent(groupId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export async function updateAdminOptionGroupOrder(groupIds) {
  return adminRequest("/v1/admin/menu/options-library/groups/order", {
    method: "PATCH",
    body: JSON.stringify({ group_ids: groupIds }),
  });
}

export async function updateAdminMenuItemOptionExclusions(itemId, optionIds) {
  return adminRequest(
    `/v1/admin/menu/items/${encodeURIComponent(itemId)}/option-exclusions`,
    {
      method: "PATCH",
      body: JSON.stringify({ option_ids: optionIds }),
    },
  );
}

export async function deleteAdminOptionGroup(groupId) {
  return adminRequest(
    `/v1/admin/menu/options-library/groups/${encodeURIComponent(groupId)}`,
    {
      method: "DELETE",
    },
  );
}

export async function updateAdminMenuNutrition(itemId, baseCaloriesKcal) {
  return adminRequest(
    `/v1/admin/menu/items/${encodeURIComponent(itemId)}/nutrition`,
    {
      method: "PATCH",
      body: JSON.stringify({ base_calories_kcal: baseCaloriesKcal }),
    },
  );
}

export async function loadAdminNutritionIngredients() {
  return adminRequest("/v1/admin/nutrition/ingredients");
}

export async function createAdminNutritionIngredient(payload) {
  return adminRequest("/v1/admin/nutrition/ingredients", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateAdminNutritionIngredient(ingredientId, payload) {
  return adminRequest(
    `/v1/admin/nutrition/ingredients/${encodeURIComponent(ingredientId)}`,
    { method: "PATCH", body: JSON.stringify(payload) },
  );
}

export async function loadAdminRecipeNutrition(itemId) {
  return adminRequest(
    `/v1/admin/menu/items/${encodeURIComponent(itemId)}/recipe-nutrition`,
  );
}

export async function saveAdminRecipeNutrition(itemId, payload) {
  return adminRequest(
    `/v1/admin/menu/items/${encodeURIComponent(itemId)}/recipe-nutrition`,
    { method: "PUT", body: JSON.stringify(payload) },
  );
}

export async function saveAdminOptionNutritionOverrides(itemId, overrides) {
  return adminRequest(
    `/v1/admin/menu/items/${encodeURIComponent(itemId)}/option-nutrition`,
    { method: "PUT", body: JSON.stringify({ overrides }) },
  );
}

export async function applyAdminOptionNutritionToDrinks(
  optionId,
  calorieDeltaKcal,
) {
  return adminRequest(
    `/v1/admin/menu/options/${encodeURIComponent(optionId)}/nutrition/apply-to-drinks`,
    {
      method: "POST",
      body: JSON.stringify({ calorie_delta_kcal: calorieDeltaKcal }),
    },
  );
}

export async function loadAdminHomeFeatured() {
  return adminRequest("/v1/admin/home-featured");
}

export async function saveAdminHomeFeatured(categoryId, itemIds) {
  return adminRequest("/v1/admin/home-featured", {
    method: "PUT",
    body: JSON.stringify({ category_id: categoryId, itemIds }),
  });
}

export async function saveAdminHomeFeaturedGroups(groups) {
  return adminRequest("/v1/admin/home-featured/groups", {
    method: "PUT",
    body: JSON.stringify({ groups }),
  });
}

export async function loadAdminProductReport(
  selectedDate = null,
  storeId = null,
  month = null,
  dateRange = null,
) {
  const params = new URLSearchParams();
  if (selectedDate) params.set("selected_date", selectedDate.toISOString());
  if (storeId) params.set("store_id", String(storeId));
  if (month) params.set("month", String(month));
  if (dateRange?.fromDate && dateRange?.toDate) {
    params.set('from_date', dateRange.fromDate);
    params.set('to_date', dateRange.toDate);
  }
  const response = await adminRequest(
    `/v1/admin/reports/products${params.size ? `?${params}` : ""}`,
  );
  if (dateRange && (response?.selectedFromDate !== dateRange.fromDate || response?.selectedToDate !== dateRange.toDate)) {
    throw new Error('The connected API needs the Product Report date-filter update before this date range can be shown.');
  }
  return response;
}

export async function loadAdminCustomers({ limit = 500 } = {}) {
  return adminRequest(`/v1/admin/customers?limit=${encodeURIComponent(limit)}`);
}

export async function loadAdminCustomerActivity(customerId) {
  return adminRequest(`/v1/admin/customers/${encodeURIComponent(customerId)}/activity`);
}

export async function loadAdminOrders(params = {}) {
  const query = new URLSearchParams();
  if (params.limit) query.set("limit", String(params.limit));
  if (params.storeId) query.set("store_id", String(params.storeId));
  return adminRequest(`/v1/admin/orders${query.size ? `?${query}` : ""}`);
}

export async function loadOrderPriceCorrectionPreview(orderRef) {
  return adminRequest(
    `/v1/admin/orders/${encodeURIComponent(orderRef)}/price-correction-preview`,
  );
}

export async function createOrderPriceCorrection(
  orderRef,
  correctedTokenAmount,
  reason,
  confirmationPassword,
) {
  return adminRequest(
    `/v1/admin/orders/${encodeURIComponent(orderRef)}/price-correction`,
    {
      method: "POST",
      body: JSON.stringify({
        corrected_token_amount: correctedTokenAmount,
        reason,
        confirmation_password: confirmationPassword,
      }),
    },
  );
}

export async function loadAdminDashboard({
  startDate = null,
  endDate = null,
  period = "this_month",
  storeId = null,
} = {}) {
  const searchParams = new URLSearchParams({ period });
  if (startDate) {
    searchParams.set("start_date", startDate);
  }
  if (endDate) {
    searchParams.set("end_date", endDate);
  }
  if (storeId) searchParams.set("store_id", String(storeId));
  const query = searchParams.toString() ? `?${searchParams.toString()}` : "";
  return adminRequest(`/v1/admin/dashboard${query}`);
}

export async function loadAdminRefunds(params = {}) {
  const query = new URLSearchParams();
  if (params.limit) query.set("limit", String(params.limit));
  if (params.storeId) query.set("store_id", String(params.storeId));
  return adminRequest(`/v1/admin/refunds${query.size ? `?${query}` : ""}`);
}

export async function createAdminRefund(orderId, reason, confirmationPassword, items = undefined) {
  return adminRequest("/v1/admin/refunds", {
    method: "POST",
    body: JSON.stringify({
      order_id: orderId,
      reason,
      confirmation_password: confirmationPassword,
      ...(Array.isArray(items) && items.length ? { items } : {}),
    }),
  });
}

export async function reviewAdminRefund(
  refundRef,
  decision,
  confirmationPassword,
  providerRefundRef = "",
  promotionalGiftDisposition = "",
) {
  return adminRequest(
    `/v1/admin/refunds/${encodeURIComponent(refundRef)}/review`,
    {
      method: "PATCH",
      body: JSON.stringify({
        decision,
        confirmation_password: confirmationPassword,
        ...(providerRefundRef ? { provider_refund_ref: providerRefundRef } : {}),
        ...(promotionalGiftDisposition
          ? { promotional_gift_disposition: promotionalGiftDisposition }
          : {}),
      }),
    },
  );
}

export async function loadAdminVouchers({ includeTierRewards = false } = {}) {
  return adminRequest(
    `/v1/admin/vouchers${includeTierRewards ? "?include_tier_rewards=true" : ""}`,
  );
}

export async function loadAdminPromotionalAddons() {
  return adminRequest('/v1/admin/promotional-addons');
}

export async function loadAdminPromotionalAddonCatalogue() {
  return adminRequest('/v1/admin/promotional-addons/options');
}

export async function loadAdminPromotionalAddonReadiness() {
  return adminRequest('/v1/admin/promotional-addons/readiness');
}

export async function createAdminPromotionalAddon(payload) {
  return adminRequest('/v1/admin/promotional-addons', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateAdminPromotionalAddon(campaignId, payload) {
  return adminRequest(`/v1/admin/promotional-addons/${encodeURIComponent(campaignId)}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function deleteAdminPromotionalAddon(campaignId) {
  return adminRequest(`/v1/admin/promotional-addons/${encodeURIComponent(campaignId)}`, {
    method: 'DELETE',
  });
}

export async function loadAdminGiftCards({ search = '', limit = 100 } = {}) {
  const query = new URLSearchParams({ limit: String(limit) });
  if (search.trim()) query.set('q', search.trim());
  return adminRequest(`/v1/admin/gift-cards?${query}`);
}

export async function issueAdminGiftCard(payload) {
  return adminRequest('/v1/admin/gift-cards', { method: 'POST', body: JSON.stringify(payload) });
}

export async function updateAdminGiftCardStatus(giftCardId, payload) {
  return adminRequest(`/v1/admin/gift-cards/${giftCardId}/status`, { method: 'PATCH', body: JSON.stringify(payload) });
}

export async function loadAdminAuditLogs(params = {}) {
  const searchParams = new URLSearchParams();

  if (params.search) {
    searchParams.set("search", params.search);
  }
  if (params.targetType) {
    searchParams.set("target_type", params.targetType);
  }
  if (params.actionCode) {
    searchParams.set("action_code", params.actionCode);
  }
  if (
    params.selectedDate instanceof Date &&
    !Number.isNaN(params.selectedDate.getTime())
  ) {
    searchParams.set("selected_date", params.selectedDate.toISOString());
  }
  if (params.limit) {
    searchParams.set("limit", String(params.limit));
  }

  const query = searchParams.toString();
  return adminRequest(`/v1/admin/audit-logs${query ? `?${query}` : ""}`);
}

export async function loadAdminMarketingBanners(params = {}) {
  const searchParams = new URLSearchParams();

  if (params.search) {
    searchParams.set("search", params.search);
  }
  if (params.bannerType) {
    searchParams.set("banner_type", params.bannerType);
  }
  if (params.placement) {
    searchParams.set("placement", params.placement);
  }
  if (
    params.isActive !== undefined &&
    params.isActive !== null &&
    params.isActive !== ""
  ) {
    searchParams.set("is_active", params.isActive ? "1" : "0");
  }

  const query = searchParams.toString();
  return adminRequest(`/v1/admin/marketing/banners${query ? `?${query}` : ""}`);
}

export async function loadAdminMarketingDrinkUsages(params = {}) {
  const searchParams = new URLSearchParams();
  if (params.from) searchParams.set("from", params.from);
  if (params.to) searchParams.set("to", params.to);
  if (params.storeId) searchParams.set("store_id", String(params.storeId));
  if (params.purposeCode) searchParams.set("purpose_code", params.purposeCode);
  const query = searchParams.toString();
  return adminRequest(`/v1/admin/marketing-drink-usages${query ? `?${query}` : ""}`);
}

export async function reverseAdminMarketingDrinkUsage(usageId, reason) {
  return adminRequest(`/v1/admin/marketing-drink-usages/${encodeURIComponent(usageId)}/reverse`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export async function createAdminMarketingBanner(payload) {
  return adminRequest("/v1/admin/marketing/banners", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateAdminMarketingBanner(bannerId, payload) {
  return adminRequest(`/v1/admin/marketing/banners/${bannerId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function reorderAdminMarketingBanners(bannerIds) {
  return adminRequest("/v1/admin/marketing/banners/reorder", {
    method: "POST",
    body: JSON.stringify({ bannerIds }),
  });
}

export async function reorderAdminMarketingBannerSurface(surface, bannerIds) {
  return adminRequest("/v1/admin/marketing/banners/reorder-surface", {
    method: "POST",
    body: JSON.stringify({ surface, bannerIds }),
  });
}

export async function deleteAdminMarketingBanner(bannerId) {
  return adminRequest(`/v1/admin/marketing/banners/${bannerId}`, {
    method: "DELETE",
  });
}

export async function notifyAdminMarketingBanner(bannerId) {
  return adminRequest(`/v1/admin/marketing/banners/${bannerId}/notify`, {
    method: "POST",
  });
}

export async function sendAdminCustomerMessage(payload) {
  return adminRequest("/v1/admin/marketing/customer-messages", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function loadAdminCustomerMessageSchedules() {
  return adminRequest("/v1/admin/marketing/customer-message-schedules");
}

export async function createAdminCustomerMessageSchedule(payload) {
  return adminRequest("/v1/admin/marketing/customer-message-schedules", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function cancelAdminCustomerMessageSchedule(scheduleId) {
  return adminRequest(`/v1/admin/marketing/customer-message-schedules/${encodeURIComponent(scheduleId)}/cancel`, {
    method: "POST",
  });
}

export async function loadAdminPaymentServiceNotices() {
  return adminRequest("/v1/admin/marketing/payment-service-notices");
}

export async function createAdminPaymentServiceNotice(payload) {
  return adminRequest("/v1/admin/marketing/payment-service-notices", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function cancelAdminPaymentServiceNotice(noticeId) {
  return adminRequest(
    `/v1/admin/marketing/payment-service-notices/${encodeURIComponent(noticeId)}/cancel`,
    { method: "POST" },
  );
}

export async function loadAdminLoyaltyOverview(limit = 50) {
  return adminRequest(
    `/v1/admin/loyalty/overview?limit=${encodeURIComponent(limit)}`,
  );
}

export async function loadEmployeeAllowanceReport(month, limit = 250) {
  const query = new URLSearchParams({ month, limit: String(limit) });
  return adminRequest(`/v1/admin/loyalty/employee-allowances?${query}`);
}

export async function loadSubsidyPolicies() {
  return adminRequest('/v1/admin/loyalty/subsidy-policies');
}

export async function saveSubsidyPolicies(payload) {
  return adminRequest('/v1/admin/loyalty/subsidy-policies', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function adjustAdminCustomerTokens(customerId, payload) {
  return adminRequest(`/v1/admin/loyalty/customers/${customerId}/adjustment`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function loadAdminFinanceOverview({ storeId = null, month = null, fromDate = null, toDate = null } = {}) {
  const params = new URLSearchParams();
  if (storeId) params.set("store_id", String(storeId));
  if (month) params.set("month", String(month));
  if (fromDate && toDate) { params.set('from_date', fromDate); params.set('to_date', toDate); }
  const query = params.toString();
  const response = await adminRequest(`/v1/admin/finance/overview${query ? `?${query}` : ""}`);
  if (fromDate && toDate && (response?.selectedFromDate !== fromDate || response?.selectedToDate !== toDate)) throw new Error('The API does not support the selected date range.');
  return response;
}

export async function loadAdminFinanceAuditLedger({ storeId = null, month = null, fromDate = null, toDate = null, limit = 100 } = {}) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (storeId) params.set('store_id', String(storeId));
  if (month) params.set('month', String(month));
  if (fromDate && toDate) { params.set('from_date', fromDate); params.set('to_date', toDate); }
  const response = await adminRequest(`/v1/admin/finance/audit-ledger?${params.toString()}`);
  if (fromDate && toDate && (response?.selectedFromDate !== fromDate || response?.selectedToDate !== toDate)) throw new Error('The API does not support the selected date range.');
  return response;
}

export async function loadAdminTierConfigs() {
  return adminRequest("/v1/admin/loyalty/tiers");
}

export async function createAdminTier(payload) {
  return adminRequest("/v1/admin/loyalty/tiers", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateAdminTier(tierId, payload) {
  return adminRequest(`/v1/admin/loyalty/tiers/${tierId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function deleteAdminTier(tierId) {
  return adminRequest(`/v1/admin/loyalty/tiers/${tierId}`, {
    method: "DELETE",
  });
}

export async function createAdminCustomer(payload) {
  return adminRequest("/v1/admin/customers", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function importAdminCustomers(payload) {
  return adminRequest("/v1/admin/customers/import", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateAdminCustomer(customerId, payload) {
  return adminRequest(`/v1/admin/customers/${customerId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function deleteAdminCustomer(customerId, payload) {
  return adminRequest(`/v1/admin/customers/${customerId}`, {
    method: "DELETE",
    body: JSON.stringify(payload),
  });
}

export async function createAdminMenuItem(payload) {
  return adminRequest("/v1/admin/menu/items", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function createAdminMenuSubcategory(payload) {
  return adminRequest("/v1/admin/menu/subcategories", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function createAdminMenuCategory(payload) {
  return adminRequest("/v1/admin/menu/categories", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateAdminMenuCategory(categoryId, payload) {
  return adminRequest(`/v1/admin/menu/categories/${categoryId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function reorderAdminMenuCategories(categoryIds) {
  return adminRequest("/v1/admin/menu/categories/reorder", {
    method: "POST",
    body: JSON.stringify({ category_ids: categoryIds }),
  });
}

export async function updateAdminMenuSubcategory(subcategoryId, payload) {
  return adminRequest(`/v1/admin/menu/subcategories/${subcategoryId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function deleteAdminMenuCategory(categoryId, options = {}) {
  return adminRequest(`/v1/admin/menu/categories/${categoryId}`, {
    ...options,
    method: "DELETE",
  });
}

export async function deleteAdminMenuSubcategory(subcategoryId, options = {}) {
  return adminRequest(`/v1/admin/menu/subcategories/${subcategoryId}`, {
    ...options,
    method: "DELETE",
  });
}

export async function updateAdminMenuItem(menuItemId, payload) {
  return adminRequest(`/v1/admin/menu/items/${menuItemId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function deleteAdminMenuItem(menuItemId, { permanent = false } = {}) {
  const query = permanent ? '?permanent=true' : '';
  return adminRequest(`/v1/admin/menu/items/${menuItemId}${query}`, {
    method: "DELETE",
  });
}

export async function loadAdminOperationalSetup() {
  return adminRequest("/v1/admin/operational-integrations");
}

export async function loadAdminAttendance({ from, to, baristaId } = {}) {
  const query = new URLSearchParams();
  if (from) query.set("from", from);
  if (to) query.set("to", to);
  if (baristaId) query.set("barista_id", baristaId);
  return adminRequest(
    `/v1/admin/operations/attendance${query.size ? `?${query}` : ""}`,
  );
}

export async function loadAdminStore() {
  return adminRequest("/v1/admin/store");
}

export async function updateAdminStoreName(name) {
  return adminRequest("/v1/admin/store", {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });
}

export async function loadAdminMaintenance() {
  return adminRequest('/v1/admin/maintenance');
}

export async function updateAdminMaintenance(payload) {
  return adminRequest('/v1/admin/maintenance', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function loadAdminPaymentMethods() {
  return adminRequest("/v1/admin/payment-methods");
}

export async function updateAdminPaymentMethods(methods, descriptions) {
  return adminRequest("/v1/admin/payment-methods", {
    method: "PUT",
    body: JSON.stringify({ methods, descriptions }),
  });
}

export async function loadAdminStores() {
  return adminRequest("/v1/admin/stores");
}

export async function createAdminStore(payload) {
  return adminRequest("/v1/admin/stores", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateAdminStore(storeId, payload) {
  return adminRequest(`/v1/admin/stores/${storeId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function loadAdminCounterDevices() {
  return adminRequest("/v1/admin/counter-devices");
}

export async function loadAdminCounterSecurity() {
  return adminRequest("/v1/admin/counter-security");
}

export async function updateAdminCounterExitPassword(payload) {
  return adminRequest("/v1/admin/counter-security", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function createAdminCounterDevice(payload) {
  return adminRequest("/v1/admin/counter-devices", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateAdminCounterDevice(deviceId, payload) {
  return adminRequest(
    `/v1/admin/counter-devices/${encodeURIComponent(deviceId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export async function reissueAdminCounterDeviceActivation(
  deviceId,
  confirmationPassword,
) {
  return adminRequest(
    `/v1/admin/counter-devices/${encodeURIComponent(deviceId)}/rotate-token`,
    {
      method: "POST",
      body: JSON.stringify({ confirmation_password: confirmationPassword }),
    },
  );
}

export async function loadPlatformTenants() {
  return adminRequest("/v1/admin/platform/tenants");
}

export async function loadAdminAppearance() {
  return adminRequest("/v1/admin/appearance");
}

export async function updateAdminAppearance(appearance) {
  return adminRequest("/v1/admin/appearance", {
    method: "PATCH",
    body: JSON.stringify(appearance),
  });
}

export async function saveAdminWeeklySchedule(entries) {
  return adminRequest("/v1/admin/weekly-schedule", {
    method: "PUT",
    body: JSON.stringify({ entries }),
  });
}

export async function saveAdminShiftSchedule(entries, expectedRevision) {
  return adminRequest("/v1/admin/shift-schedule", {
    method: "PUT",
    body: JSON.stringify({ entries, expected_revision: expectedRevision }),
  });
}

export async function createAdminSideWorkBatch(payload) {
  return adminRequest("/v1/admin/side-work/bulk", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function createAdminOperationalIntegration(payload) {
  return adminRequest("/v1/admin/operational-integrations", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function createAdminPrinterTarget(payload) {
  return adminRequest("/v1/admin/printer-targets", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function deleteAdminPrinterTarget(printerTargetId) {
  return adminRequest(`/v1/admin/printer-targets/${printerTargetId}`, {
    method: "DELETE",
  });
}

export async function uploadAdminMenuImage(file) {
  const dataUrl = await readFileAsDataUrl(file);
  return adminRequest("/v1/admin/menu/uploads", {
    method: "POST",
    body: JSON.stringify({
      file_name: file.name,
      mime_type: file.type || "image/png",
      data_url: dataUrl,
    }),
  });
}

export async function uploadAdminMarketingPoster(
  file,
  posterKind = "standard",
) {
  const dataUrl = await readFileAsDataUrl(file);
  return adminRequest("/v1/admin/marketing/uploads", {
    method: "POST",
    body: JSON.stringify({
      file_name: file.name,
      mime_type: file.type || "image/png",
      data_url: dataUrl,
      poster_kind: posterKind,
    }),
  });
}

export async function uploadAdminVoucherImage(file) {
  const dataUrl = await readFileAsDataUrl(file);
  return adminRequest("/v1/admin/vouchers/uploads", {
    method: "POST",
    body: JSON.stringify({
      file_name: file.name,
      mime_type: file.type || "image/png",
      data_url: dataUrl,
    }),
  });
}

export async function uploadAdminTierImage(file) {
  const dataUrl = await readFileAsDataUrl(file);
  return adminRequest("/v1/admin/loyalty/tiers/uploads", {
    method: "POST",
    body: JSON.stringify({
      file_name: file.name,
      mime_type: file.type || "image/png",
      data_url: dataUrl,
    }),
  });
}

export async function uploadAdminOptionImage(file) {
  const dataUrl = await readFileAsDataUrl(file);
  return adminRequest("/v1/admin/menu/options-library/uploads", {
    method: "POST",
    body: JSON.stringify({
      file_name: file.name,
      mime_type: file.type || "image/png",
      data_url: dataUrl,
    }),
  });
}

export async function adminRequest(
  path,
  options = {},
  retryOnUnauthorized = true,
) {
  const {
    headers: optionHeaders,
    successMessage,
    suppressSuccessToast = false,
    ...requestOptions
  } = options;
  const { accessToken } = loadAdminTokens();
  const headers = {
    Accept: "application/json",
    ...(optionHeaders || {}),
  };

  const hasBody =
    requestOptions.body !== undefined && requestOptions.body !== null;
  const isFormData =
    typeof FormData !== "undefined" && requestOptions.body instanceof FormData;

  if (hasBody && !isFormData && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  if (
    accessToken &&
    shouldAttachStoredAdminAccessToken(path) &&
    !headers["Authorization"]
  ) {
    headers["Authorization"] = `Bearer ${accessToken}`;
  }

  let response;
  try {
    response = await fetch(`${getAdminApiBaseUrl()}${path}`, {
      ...requestOptions,
      headers,
      credentials: "include",
    });
  } catch {
    throw buildAdminError(
      "We could not reach the admin service. Please check your connection and try again.",
      "network_error",
      503,
    );
  }

  const isJson = response.headers
    .get("content-type")
    ?.includes("application/json");
  const body = isJson ? await response.json().catch(() => null) : null;

  if (
    shouldAttemptAdminSessionRefresh({
      path,
      status: response.status,
      retryOnUnauthorized,
    })
  ) {
    try {
      await refreshAdminSession();
      return adminRequest(path, options, false);
    } catch (refreshError) {
      if (refreshError instanceof Error) {
        throw refreshError;
      }

      throw buildAdminError(
        "Your admin session has expired. Please sign in again.",
        "invalid_refresh_token",
        401,
      );
    }
  }

  if (!response.ok) {
    const message = formatAdminErrorMessage(body, response);
    const code = body?.error?.code || "unexpected_error";
    const error = buildAdminError(message, code, response.status);
    if (code === "rate_limit_exceeded") {
      error.retryAfterSeconds = getRetryAfterSeconds(body, response);
    }
    throw error;
  }

  const method = String(requestOptions.method || "GET").toUpperCase();
  const isUiMutation =
    path.startsWith("/v1/") &&
    !path.startsWith("/v1/admin/auth/") &&
    ["POST", "PUT", "PATCH", "DELETE"].includes(method);

  if (isUiMutation && !suppressSuccessToast) {
    showAdminSuccess(successMessage || (
      method === "DELETE"
        ? "Removed successfully."
        : "Changes saved successfully."
    ));
  }

  return body;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Unable to read image file."));
    reader.readAsDataURL(file);
  });
}
