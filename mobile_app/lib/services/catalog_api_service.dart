import 'dart:convert';

import 'package:http/http.dart' as http;

import 'api_config.dart';
import 'auth_api_service.dart';
import 'secure_session_service.dart';

bool isSecureRemoteImageSource(String? source) {
  final value = source?.trim() ?? '';
  if (value.isEmpty) return false;

  final uri = Uri.tryParse(value);
  return uri != null &&
      uri.scheme == 'https' &&
      uri.host.isNotEmpty &&
      uri.userInfo.isEmpty;
}

String? resolveCatalogImageSource(String? source) {
  final value = source?.trim() ?? '';
  if (value.isEmpty) {
    return null;
  }

  if (isSecureRemoteImageSource(value)) {
    return value;
  }

  // Never allow API-provided cleartext image URLs to reach a network image
  // widget. Relative paths are resolved against the HTTPS API origin below.
  if (value.startsWith('http://') ||
      value.startsWith('data:') ||
      value.startsWith('blob:')) {
    return null;
  }

  if (value.startsWith('assets/')) {
    return value;
  }

  final baseOrigin = ApiConfig.baseUrl.replaceFirst(RegExp(r'/v1/?$'), '');
  return value.startsWith('/') ? '$baseOrigin$value' : '$baseOrigin/$value';
}

int readCatalogInt(Object? value, {int fallback = 0}) {
  if (value is num) {
    return value.toInt();
  }
  return int.tryParse(value?.toString() ?? '') ?? fallback;
}

class StoreSummary {
  final int id;
  final String code;
  final String name;
  final bool supportsPickup;
  final int pickupLeadMinutes;
  final String status;
  final String addressLine1;
  final String addressLine2;
  final String city;
  final String state;
  final String postcode;
  final double? latitude;
  final double? longitude;
  final bool isOpenNow;
  final bool acceptsMobileOrdersNow;
  final String mobileOrderingStatus;
  final DateTime? mobileOrderCutoffAt;
  final bool emergencyClosureActive;
  final DateTime? emergencyExpectedReopenAt;
  final Map<String, dynamic>? weeklyHours;

  const StoreSummary({
    required this.id,
    required this.code,
    required this.name,
    required this.supportsPickup,
    required this.pickupLeadMinutes,
    required this.status,
    this.addressLine1 = '',
    this.addressLine2 = '',
    this.city = '',
    this.state = '',
    this.postcode = '',
    this.latitude,
    this.longitude,
    this.isOpenNow = true,
    this.acceptsMobileOrdersNow = true,
    this.mobileOrderingStatus = 'open',
    this.mobileOrderCutoffAt,
    this.emergencyClosureActive = false,
    this.emergencyExpectedReopenAt,
    this.weeklyHours,
  });

  String get addressLabel => [
        addressLine1,
        addressLine2,
        [postcode, city].where((part) => part.trim().isNotEmpty).join(' '),
        state,
      ].where((part) => part.trim().isNotEmpty).join(', ');

  factory StoreSummary.fromApi(Map<String, dynamic> json) {
    return StoreSummary(
      id: (json['id'] as num).toInt(),
      code: json['code'] as String? ?? '',
      name: json['name'] as String? ?? 'Store',
      supportsPickup: json['supports_pickup'] as bool? ?? false,
      pickupLeadMinutes: (json['pickup_lead_minutes'] as num?)?.toInt() ?? 0,
      status: json['status'] as String? ?? 'active',
      addressLine1: json['address_line_1'] as String? ?? '',
      addressLine2: json['address_line_2'] as String? ?? '',
      city: json['city'] as String? ?? '',
      state: json['state'] as String? ?? '',
      postcode: json['postcode'] as String? ?? '',
      latitude: (json['latitude'] as num?)?.toDouble(),
      longitude: (json['longitude'] as num?)?.toDouble(),
      isOpenNow: json['is_open_now'] as bool? ?? true,
      acceptsMobileOrdersNow: json['accepts_mobile_orders_now'] as bool? ??
          json['is_open_now'] as bool? ??
          true,
      mobileOrderingStatus: json['mobile_ordering_status'] as String? ?? 'open',
      mobileOrderCutoffAt: DateTime.tryParse(
        json['mobile_order_cutoff_at'] as String? ?? '',
      )?.toLocal(),
      emergencyClosureActive: json['emergency_closure_active'] == true,
      weeklyHours: json['weekly_hours'] is Map
          ? Map<String, dynamic>.from(json['weekly_hours'] as Map)
          : null,
      emergencyExpectedReopenAt: DateTime.tryParse(
        json['emergency_expected_reopen_at'] as String? ?? '',
      )?.toLocal(),
    );
  }
}

class CatalogMenuItem {
  final int id;
  final String code;
  final String name;
  final String? description;
  final String basePriceRm;
  final int basePriceToken;
  final int? scheduledPriceId;
  final String? scheduledPriceName;
  final int baseCaloriesKcal;
  final String? imageUrl;
  final String? colorHex;
  final String? gradientEndHex;
  final bool isAvailable;

  /// 'available', 'sold_out' (ingredient ran out) or 'coming_soon' (stock not
  /// set up yet, so the app hides the item).
  final String availabilityStatus;
  final bool isHandcraftedDrink;
  final bool isQualifyingCup;
  bool get isSoldOut => availabilityStatus == 'sold_out';
  bool get isVisibleInMenu => availabilityStatus != 'coming_soon';
  bool get isOrderable => isAvailable && availabilityStatus == 'available';
  final bool allowChoiceOfBeans;
  final bool allowEspressoShot;
  final bool allowChoiceOfMilk;
  final bool allowChoiceOfSweetness;
  final bool allowIceLevel;
  final bool allowTemperature;
  final bool allowSparklingMixer;
  final bool allowOrderType;
  final bool allowRemarks;
  final int? subcategoryId;
  final String? subcategoryCode;
  final String? subcategoryName;
  final String productKindCode;
  final String productKindName;
  final Map<String, int> tokenPrices;
  final List<CatalogModifierGroup> modifierGroups;
  final List<String>? availableBeans;
  final List<String>? availableMilks;
  final List<String>? availableSparkling;

  const CatalogMenuItem({
    required this.id,
    required this.code,
    required this.name,
    required this.description,
    required this.basePriceRm,
    required this.basePriceToken,
    this.scheduledPriceId,
    this.scheduledPriceName,
    required this.baseCaloriesKcal,
    required this.imageUrl,
    required this.colorHex,
    required this.gradientEndHex,
    required this.isAvailable,
    this.availabilityStatus = 'available',
    required this.isHandcraftedDrink,
    required this.isQualifyingCup,
    required this.allowChoiceOfBeans,
    required this.allowEspressoShot,
    required this.allowChoiceOfMilk,
    required this.allowChoiceOfSweetness,
    required this.allowIceLevel,
    required this.allowTemperature,
    required this.allowSparklingMixer,
    required this.allowOrderType,
    required this.allowRemarks,
    required this.subcategoryId,
    required this.subcategoryCode,
    required this.subcategoryName,
    required this.productKindCode,
    required this.productKindName,
    required this.tokenPrices,
    required this.modifierGroups,
    this.availableBeans,
    this.availableMilks,
    this.availableSparkling,
  });

  factory CatalogMenuItem.fromApi(Map<String, dynamic> json) {
    final rawTokenPrices = Map<String, dynamic>.from(
      (json['token_prices'] as Map?) ?? const {},
    );
    final modifierGroups = (json['modifier_groups'] as List? ?? const [])
        .map((group) => CatalogModifierGroup.fromApi(
              Map<String, dynamic>.from(group as Map),
            ))
        .toList();
    final rawAvailableBeans = json['available_beans'] as List?;
    final rawAvailableMilks = json['available_milks'] as List?;
    final rawAvailableSparkling = json['available_sparkling'] as List?;
    return CatalogMenuItem(
      id: (json['id'] as num).toInt(),
      code: json['code'] as String? ?? '',
      name: json['name'] as String? ?? 'Menu Item',
      description: json['description'] as String?,
      basePriceRm: json['base_price_rm'] as String? ?? '0.00',
      basePriceToken: (json['base_price_token'] as num?)?.toInt() ?? 0,
      scheduledPriceId: (json['scheduled_price_id'] as num?)?.toInt(),
      scheduledPriceName: json['scheduled_price_name'] as String?,
      baseCaloriesKcal: readCatalogInt(json['base_calories_kcal']),
      imageUrl: json['image_url'] as String?,
      colorHex: json['color_hex'] as String?,
      gradientEndHex: json['gradient_end_hex'] as String?,
      isAvailable: json['is_available'] as bool? ?? true,
      availabilityStatus: json['availability_status'] as String? ?? 'available',
      isHandcraftedDrink: json['is_handcrafted_drink'] as bool? ?? false,
      isQualifyingCup: json['is_qualifying_cup'] as bool? ?? false,
      allowChoiceOfBeans: json['allow_choice_of_beans'] as bool? ?? false,
      allowEspressoShot: json['allow_espresso_shot'] as bool? ?? false,
      allowChoiceOfMilk: json['allow_choice_of_milk'] as bool? ?? false,
      allowChoiceOfSweetness:
          json['allow_choice_of_sweetness'] as bool? ?? false,
      allowIceLevel: json['allow_ice_level'] as bool? ?? false,
      allowTemperature: json['allow_temperature'] as bool? ?? false,
      allowSparklingMixer: json['allow_sparkling_mixer'] as bool? ?? false,
      allowOrderType: json['allow_order_type'] as bool? ?? false,
      allowRemarks: json['allow_remarks'] as bool? ?? false,
      subcategoryId: (json['subcategory_id'] as num?)?.toInt(),
      subcategoryCode: json['subcategory_code'] as String?,
      subcategoryName: json['subcategory_name'] as String?,
      productKindCode: json['product_kind_code'] as String? ?? 'other',
      productKindName: json['product_kind_name'] as String? ?? 'Other',
      tokenPrices: rawTokenPrices.map(
        (key, value) => MapEntry(key, (value as num).toInt()),
      ),
      modifierGroups: modifierGroups,
      availableBeans: rawAvailableBeans?.map((e) => e.toString()).toList(),
      availableMilks: rawAvailableMilks?.map((e) => e.toString()).toList(),
      availableSparkling:
          rawAvailableSparkling?.map((e) => e.toString()).toList(),
    );
  }
}

class CatalogModifierOption {
  final int id;
  final String code;
  final String name;
  final String priceDeltaRm;
  final int tokenPriceDelta;
  final int calorieDeltaKcal;
  final String? imageUrl;
  final String? colorHex;
  final String? gradientEndHex;
  final String gradientDirection;
  final bool isActive;
  final bool isDefault;
  final int sortOrder;

  const CatalogModifierOption({
    required this.id,
    required this.code,
    required this.name,
    required this.priceDeltaRm,
    required this.tokenPriceDelta,
    required this.calorieDeltaKcal,
    required this.imageUrl,
    required this.colorHex,
    required this.gradientEndHex,
    required this.gradientDirection,
    required this.isActive,
    required this.isDefault,
    required this.sortOrder,
  });

  factory CatalogModifierOption.fromApi(Map<String, dynamic> json) {
    return CatalogModifierOption(
      id: (json['id'] as num).toInt(),
      code: json['code'] as String? ?? '',
      name: json['name'] as String? ?? '',
      priceDeltaRm: json['price_delta_rm'] as String? ?? '0.00',
      tokenPriceDelta: (json['token_price_delta'] as num?)?.toInt() ?? 0,
      calorieDeltaKcal: (json['calorie_delta_kcal'] as num?)?.toInt() ?? 0,
      imageUrl: resolveCatalogImageSource(json['image_url'] as String?),
      colorHex: json['color_hex'] as String?,
      gradientEndHex: json['gradient_end_hex'] as String?,
      gradientDirection: json['gradient_direction'] as String? ?? 'diagonal',
      isActive: json['is_active'] as bool? ?? true,
      isDefault: json['is_default'] as bool? ?? false,
      sortOrder: (json['sort_order'] as num?)?.toInt() ?? 0,
    );
  }
}

class CatalogModifierGroup {
  final int id;
  final String code;
  final String name;
  final String selectionType;
  final int minSelect;
  final int maxSelect;
  final bool isRequired;
  final int sortOrder;
  final String source;
  final List<int> hiddenWhenOptionIds;
  final List<CatalogModifierOption> options;

  const CatalogModifierGroup({
    required this.id,
    required this.code,
    required this.name,
    required this.selectionType,
    required this.minSelect,
    required this.maxSelect,
    required this.isRequired,
    required this.sortOrder,
    required this.source,
    required this.hiddenWhenOptionIds,
    required this.options,
  });

  factory CatalogModifierGroup.fromApi(Map<String, dynamic> json) {
    final options = (json['options'] as List? ?? const [])
        .map((option) => CatalogModifierOption.fromApi(
              Map<String, dynamic>.from(option as Map),
            ))
        .toList();

    return CatalogModifierGroup(
      id: (json['id'] as num).toInt(),
      code: json['code'] as String? ?? '',
      name: json['name'] as String? ?? '',
      selectionType: json['selection_type'] as String? ?? 'single',
      minSelect: (json['min_select'] as num?)?.toInt() ?? 0,
      maxSelect: (json['max_select'] as num?)?.toInt() ?? 1,
      isRequired: json['is_required'] as bool? ?? false,
      sortOrder: (json['sort_order'] as num?)?.toInt() ?? 0,
      source: json['source'] as String? ?? 'item',
      hiddenWhenOptionIds: (json['hidden_when_option_ids'] as List? ?? const [])
          .whereType<num>()
          .map((id) => id.toInt())
          .toList(),
      options: options,
    );
  }
}

class MenuCategoryGroup {
  final int id;
  final String code;
  final String name;
  final String productKindCode;
  final String productKindName;
  final List<CatalogMenuItem> items;

  const MenuCategoryGroup({
    required this.id,
    required this.code,
    required this.name,
    required this.productKindCode,
    required this.productKindName,
    required this.items,
  });

  factory MenuCategoryGroup.fromApi(Map<String, dynamic> json) {
    final items = (json['items'] as List? ?? const [])
        .map((item) => CatalogMenuItem.fromApi(
              Map<String, dynamic>.from(item as Map),
            ))
        .toList();

    return MenuCategoryGroup(
      id: (json['id'] as num).toInt(),
      code: json['code'] as String? ?? '',
      name: json['name'] as String? ?? 'Category',
      productKindCode: json['product_kind_code'] as String? ?? 'other',
      productKindName: json['product_kind_name'] as String? ?? 'Other',
      items: items,
    );
  }
}

class HomeBanner {
  final int id;
  final String code;
  final String title;
  final String subtitle;
  final String imageSource;
  final String mediaType;
  final int animationDurationMs;
  final String bannerType;
  final String? partnerName;
  final bool sponsoredLabel;
  final String? ctaLabel;
  final String actionType;
  final String? actionValue;
  final String destinationType;
  final String? secondaryDestinationType;
  final String? targetValue;
  final DateTime? startsAt;
  final DateTime? endsAt;
  final String placement;
  final int sortOrder;
  final int homeSortOrder;
  final int floatingSortOrder;
  final int partnershipSortOrder;
  final bool floatingPriority;
  final DateTime? createdAt;

  const HomeBanner({
    required this.id,
    required this.code,
    required this.title,
    required this.subtitle,
    required this.imageSource,
    required this.mediaType,
    required this.animationDurationMs,
    required this.bannerType,
    required this.partnerName,
    required this.sponsoredLabel,
    required this.ctaLabel,
    required this.actionType,
    required this.actionValue,
    required this.destinationType,
    required this.secondaryDestinationType,
    required this.targetValue,
    required this.startsAt,
    required this.endsAt,
    required this.placement,
    required this.sortOrder,
    required this.homeSortOrder,
    required this.floatingSortOrder,
    required this.partnershipSortOrder,
    required this.floatingPriority,
    required this.createdAt,
  });

  bool get appearsOnProfile =>
      placement == 'profile' || placement == 'both' || placement.isEmpty;

  bool get isEventLive {
    if (bannerType != 'event' || startsAt == null || endsAt == null) {
      return false;
    }

    final now = DateTime.now().toUtc();
    return !now.isBefore(startsAt!.toUtc()) && !now.isAfter(endsAt!.toUtc());
  }

  String? get partnerMenuCategoryCode {
    if (bannerType != 'partner' || destinationType != 'menu') return null;
    final value = targetValue?.trim() ?? '';
    return value.isEmpty ? null : value;
  }

  MenuCategoryGroup? resolvePartnerMenuCategory(
      Iterable<MenuCategoryGroup> categories) {
    final targetCode = partnerMenuCategoryCode?.toLowerCase();
    if (targetCode == null) return null;

    for (final category in categories) {
      if (category.code.trim().toLowerCase() == targetCode &&
          category.items.any((item) => item.isVisibleInMenu)) {
        return category;
      }
    }
    return null;
  }

  String get routeLabel {
    switch (bannerType) {
      case 'social':
        return 'Social / entertainment link';
      case 'voucher':
        return destinationType == 'reward_section' ? 'Rewards' : 'Menu';
      case 'event':
        return isEventLive ? 'Menu during event' : 'Calendar before start';
      case 'new_item':
        return targetValue?.trim().isNotEmpty == true
            ? 'Menu · specific item'
            : 'Menu';
      default:
        return destinationType == 'reward_section'
            ? 'Rewards'
            : destinationType == 'calendar'
                ? 'Calendar'
                : 'Menu';
    }
  }

  factory HomeBanner.fromApi(Map<String, dynamic> json) {
    return HomeBanner(
      id: (json['id'] as num?)?.toInt() ?? 0,
      code: json['code'] as String? ?? '',
      title: json['title'] as String? ?? '',
      subtitle: json['subtitle'] as String? ?? '',
      imageSource: json['image_source'] as String? ?? '',
      mediaType: json['media_type'] as String? ?? 'image',
      animationDurationMs:
          (json['animation_duration_ms'] as num?)?.toInt() ?? 0,
      bannerType: json['banner_type'] as String? ?? 'general',
      partnerName: json['partner_name'] as String?,
      sponsoredLabel: readCatalogInt(json['sponsored_label'], fallback: 1) == 1,
      ctaLabel: json['cta_label'] as String?,
      actionType: json['action_type'] as String? ?? 'none',
      actionValue: json['action_value'] as String?,
      destinationType: json['destination_type'] as String? ?? 'menu',
      secondaryDestinationType: json['secondary_destination_type'] as String?,
      targetValue: json['target_value'] as String?,
      startsAt: DateTime.tryParse(json['starts_at'] as String? ?? ''),
      endsAt: DateTime.tryParse(json['ends_at'] as String? ?? ''),
      placement: json['placement'] as String? ?? 'both',
      sortOrder: (json['sort_order'] as num?)?.toInt() ?? 0,
      homeSortOrder: (json['home_sort_order'] as num?)?.toInt() ??
          (json['sort_order'] as num?)?.toInt() ??
          0,
      floatingSortOrder: (json['floating_sort_order'] as num?)?.toInt() ??
          (json['sort_order'] as num?)?.toInt() ??
          0,
      partnershipSortOrder: (json['partnership_sort_order'] as num?)?.toInt() ??
          (json['sort_order'] as num?)?.toInt() ??
          0,
      floatingPriority: (json['floating_priority'] as num?)?.toInt() == 1,
      createdAt: DateTime.tryParse(json['created_at'] as String? ?? ''),
    );
  }
}

class LoyaltyTier {
  final String code;
  final String name;
  final int minCups;
  final String? imageUrl;
  final int sortOrder;
  final bool isActive;
  final bool hasTierUnlockVoucher;
  final List<TierRewardSummary> tierRewards;
  final TierRewardSummary? tierReward;

  const LoyaltyTier({
    required this.code,
    required this.name,
    required this.minCups,
    required this.imageUrl,
    required this.sortOrder,
    required this.isActive,
    required this.hasTierUnlockVoucher,
    required this.tierRewards,
    required this.tierReward,
  });

  factory LoyaltyTier.fromApi(Map<String, dynamic> json) {
    return LoyaltyTier(
      code: json['code'] as String? ?? '',
      name: json['name'] as String? ?? '',
      minCups: (json['minCups'] as num?)?.toInt() ?? 0,
      imageUrl: resolveCatalogImageSource(json['imageUrl'] as String?),
      sortOrder: (json['sortOrder'] as num?)?.toInt() ?? 0,
      isActive: json['isActive'] as bool? ?? true,
      hasTierUnlockVoucher: json['hasTierUnlockVoucher'] as bool? ?? false,
      tierRewards: (json['tierRewards'] as List? ?? const [])
          .whereType<Map>()
          .map((reward) => TierRewardSummary.fromApi(
                Map<String, dynamic>.from(reward),
              ))
          .toList(),
      tierReward: json['tierReward'] is Map
          ? TierRewardSummary.fromApi(
              Map<String, dynamic>.from(json['tierReward'] as Map),
            )
          : null,
    );
  }
}

class TierRewardSummary {
  final int id;
  final String name;
  final String benefitLabel;
  final String description;
  final String timing;

  const TierRewardSummary({
    required this.id,
    required this.name,
    required this.benefitLabel,
    required this.description,
    required this.timing,
  });

  factory TierRewardSummary.fromApi(Map<String, dynamic> json) {
    return TierRewardSummary(
      id: (json['id'] as num?)?.toInt() ?? 0,
      name: json['name'] as String? ?? 'Tier reward',
      benefitLabel: json['benefitLabel'] as String? ?? 'Voucher reward',
      description: json['description'] as String? ?? '',
      timing: json['timing'] as String? ?? 'achievement',
    );
  }
}

class HomeFeaturedSection {
  final int groupId;
  final String title;
  final int categoryId;
  final String categoryCode;
  final String categoryName;
  final List<int> itemIds;
  final List<int> categoryIds;

  const HomeFeaturedSection({
    required this.groupId,
    required this.title,
    required this.categoryId,
    required this.categoryCode,
    required this.categoryName,
    required this.itemIds,
    required this.categoryIds,
  });

  factory HomeFeaturedSection.fromApi(Map<String, dynamic> json) {
    return HomeFeaturedSection(
      groupId: (json['group_id'] as num?)?.toInt() ?? 0,
      title: json['title'] as String? ??
          json['category_name'] as String? ??
          'Featured',
      categoryId: (json['category_id'] as num?)?.toInt() ?? 0,
      categoryCode: json['category_code'] as String? ?? '',
      categoryName: json['category_name'] as String? ?? 'Menu',
      itemIds: (json['item_ids'] as List? ?? const [])
          .whereType<num>()
          .map((value) => value.toInt())
          .toList(),
      categoryIds: (json['category_ids'] as List? ?? const [])
          .whereType<num>()
          .map((value) => value.toInt())
          .toList(),
    );
  }
}

class HomeFeaturedItems {
  final List<HomeFeaturedSection> sections;

  const HomeFeaturedItems({required this.sections});
}

class BootstrapSnapshot {
  final CurrentUserProfile user;
  final int tokenBalance;
  final int tokenReserved;
  final int tokenCap;
  final bool hasCompletedTopup;
  final String tier;
  final bool tierQualified;
  final int qualifyingOrdersRolling12m;
  final int lifetimeQualifyingOrders;
  final int tierRetentionProgress;
  final int tierRetentionTarget;
  final DateTime? tierReviewDueAt;
  final List<HomeBanner> homeBanners;
  final List<LoyaltyTier> loyaltyTiers;
  final String primaryColor;
  final String secondaryColor;
  final String textColor;
  final String backgroundColor;
  final String mutedTextColor;
  final MaintenanceSnapshot maintenance;

  const BootstrapSnapshot({
    required this.user,
    required this.tokenBalance,
    required this.tokenReserved,
    required this.tokenCap,
    required this.hasCompletedTopup,
    required this.tier,
    required this.tierQualified,
    required this.qualifyingOrdersRolling12m,
    required this.lifetimeQualifyingOrders,
    required this.tierRetentionProgress,
    required this.tierRetentionTarget,
    required this.tierReviewDueAt,
    required this.homeBanners,
    required this.loyaltyTiers,
    required this.primaryColor,
    required this.secondaryColor,
    required this.textColor,
    required this.backgroundColor,
    required this.mutedTextColor,
    required this.maintenance,
  });
}

class MaintenanceSnapshot {
  final bool enabled;
  final bool blocked;
  final String title;
  final String message;
  final DateTime? expectedEndAt;

  const MaintenanceSnapshot(
      {required this.enabled,
      required this.blocked,
      required this.title,
      required this.message,
      required this.expectedEndAt});

  factory MaintenanceSnapshot.fromApi(Map<String, dynamic> json) =>
      MaintenanceSnapshot(
        enabled: json['enabled'] as bool? ?? false,
        blocked: json['blocked'] as bool? ?? false,
        title: json['title'] as String? ?? 'C2 Coffee is under maintenance',
        message: json['message'] as String? ??
            'We are making improvements. Please check back soon.',
        expectedEndAt:
            DateTime.tryParse(json['expected_end_at'] as String? ?? '')
                ?.toLocal(),
      );
}

class CatalogApiService {
  CatalogApiService._();

  static final CatalogApiService instance = CatalogApiService._();

  final http.Client _client = http.Client();

  Future<HomeFeaturedItems> getHomeFeatured({
    required String accessToken,
    required int storeId,
  }) async {
    final response = await _get('/home/featured?store_id=$storeId',
        accessToken: accessToken);
    return HomeFeaturedItems(
      sections: (response['sections'] as List? ?? const [])
          .whereType<Map>()
          .map((section) =>
              HomeFeaturedSection.fromApi(Map<String, dynamic>.from(section)))
          .where((section) => section.groupId > 0 || section.categoryId > 0)
          .toList(),
    );
  }

  Future<BootstrapSnapshot> getBootstrap({
    required String accessToken,
  }) async {
    final response = await _get('/bootstrap', accessToken: accessToken);

    final user = CurrentUserProfile.fromApi(
      Map<String, dynamic>.from(response['user'] as Map),
    );
    final token = Map<String, dynamic>.from(response['token'] as Map);
    final loyalty = Map<String, dynamic>.from(response['loyalty'] as Map);
    final appearance = Map<String, dynamic>.from(
      response['appearance'] as Map? ?? const {},
    );
    final maintenance = MaintenanceSnapshot.fromApi(
      Map<String, dynamic>.from(response['maintenance'] as Map? ?? const {}),
    );
    final homeBanners = (response['home_banners'] as List? ?? const [])
        .map((banner) => HomeBanner.fromApi(
              Map<String, dynamic>.from(banner as Map),
            ))
        .toList()
      ..sort((a, b) {
        final sortOrderComparison = a.homeSortOrder.compareTo(b.homeSortOrder);
        if (sortOrderComparison != 0) {
          return sortOrderComparison;
        }

        return a.code.compareTo(b.code);
      });
    var loyaltyTiers = (loyalty['tiers'] as List? ?? const [])
        .map((tier) => LoyaltyTier.fromApi(
              Map<String, dynamic>.from(tier as Map),
            ))
        .toList()
      ..sort((a, b) {
        final cupsComparison = a.minCups.compareTo(b.minCups);
        if (cupsComparison != 0) return cupsComparison;
        return a.sortOrder.compareTo(b.sortOrder);
      });

    // A dedicated endpoint keeps tier visibility recoverable if an older
    // bootstrap response is temporarily served during a rolling API release.
    if (loyaltyTiers.isEmpty) {
      try {
        final tierResponse =
            await _get('/loyalty/tiers', accessToken: accessToken);
        loyaltyTiers = (tierResponse['tiers'] as List? ?? const [])
            .map((tier) => LoyaltyTier.fromApi(
                  Map<String, dynamic>.from(tier as Map),
                ))
            .toList()
          ..sort((a, b) {
            final cupsComparison = a.minCups.compareTo(b.minCups);
            if (cupsComparison != 0) return cupsComparison;
            return a.sortOrder.compareTo(b.sortOrder);
          });
      } catch (_) {
        // The normal bootstrap error state remains the user-facing fallback.
      }
    }

    return BootstrapSnapshot(
      user: user,
      tokenBalance: (token['balance_available'] as num?)?.toInt() ?? 0,
      tokenReserved: (token['balance_reserved'] as num?)?.toInt() ?? 0,
      tokenCap: (token['balance_cap'] as num?)?.toInt() ?? 0,
      hasCompletedTopup: token['has_completed_topup'] as bool? ?? false,
      tier: loyalty['tier'] as String? ?? 'unqualified',
      tierQualified: loyalty['tier_qualified'] as bool? ??
          ((loyalty['tier'] as String?)?.toLowerCase() != 'unqualified'),
      qualifyingOrdersRolling12m:
          (loyalty['qualifying_orders_rolling_12m'] as num?)?.toInt() ??
              (loyalty['qualifying_orders_last_12_months'] as num?)?.toInt() ??
              (loyalty['cups_last_180d'] as num?)?.toInt() ??
              0,
      lifetimeQualifyingOrders:
          (loyalty['lifetime_qualifying_orders'] as num?)?.toInt() ?? 0,
      tierRetentionProgress:
          (loyalty['tier_retention_progress'] as num?)?.toInt() ?? 0,
      tierRetentionTarget:
          (loyalty['tier_retention_target'] as num?)?.toInt() ?? 0,
      tierReviewDueAt:
          DateTime.tryParse(loyalty['tier_review_due_at'] as String? ?? '')
              ?.toLocal(),
      homeBanners: homeBanners,
      loyaltyTiers: loyaltyTiers,
      primaryColor: appearance['primary_color'] as String? ?? '#2E5E58',
      secondaryColor: appearance['secondary_color'] as String? ?? '#D4AF7A',
      textColor: appearance['text_color'] as String? ?? '#2C2C2C',
      backgroundColor: appearance['background_color'] as String? ?? '#FFFFFF',
      mutedTextColor: appearance['muted_text_color'] as String? ?? '#6B7280',
      maintenance: maintenance,
    );
  }

  Future<List<StoreSummary>> getStores({
    required String accessToken,
  }) async {
    final response = await _get('/stores', accessToken: accessToken);
    final stores = (response['stores'] as List? ?? const [])
        .map((store) => StoreSummary.fromApi(
              Map<String, dynamic>.from(store as Map),
            ))
        .toList();
    return stores;
  }

  Future<List<MenuCategoryGroup>> getMenu({
    required String accessToken,
    required int storeId,
  }) async {
    final response = await _get(
      '/menu?store_id=$storeId&scheduled_prices=v1',
      accessToken: accessToken,
    );
    final categories = (response['categories'] as List? ?? const [])
        .map((category) => MenuCategoryGroup.fromApi(
              Map<String, dynamic>.from(category as Map),
            ))
        .toList();
    return categories;
  }

  Future<void> recordBannerEngagement({
    required String accessToken,
    required String bannerCode,
    required String eventType,
  }) async {
    http.Response response = await _client
        .post(
          Uri.parse(
              '${ApiConfig.baseUrl}/marketing/banners/${Uri.encodeComponent(bannerCode)}/engagement'),
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer $accessToken',
          },
          body: jsonEncode({'event_type': eventType}),
        )
        .timeout(const Duration(seconds: 10));

    if (response.statusCode == 401) {
      final refreshed =
          await SecureSessionService.instance.refreshTokenSilently();
      if (refreshed != null && refreshed.isNotEmpty) {
        response = await _client
            .post(
              Uri.parse(
                  '${ApiConfig.baseUrl}/marketing/banners/${Uri.encodeComponent(bannerCode)}/engagement'),
              headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer $refreshed'
              },
              body: jsonEncode({'event_type': eventType}),
            )
            .timeout(const Duration(seconds: 10));
      }
    }
  }

  Future<Map<String, dynamic>> _get(
    String path, {
    required String accessToken,
  }) async {
    http.Response response = await _client.get(
      Uri.parse('${ApiConfig.baseUrl}$path'),
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer $accessToken',
      },
    ).timeout(const Duration(seconds: 15));

    if (response.statusCode == 401) {
      final refreshed =
          await SecureSessionService.instance.refreshTokenSilently();
      if (refreshed != null && refreshed.isNotEmpty) {
        response = await _client.get(
          Uri.parse('${ApiConfig.baseUrl}$path'),
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer $refreshed',
          },
        ).timeout(const Duration(seconds: 15));
      }
    }

    final text = utf8.decode(response.bodyBytes);
    final decoded = text.isEmpty ? <String, dynamic>{} : jsonDecode(text);

    if (response.statusCode >= 200 && response.statusCode < 300) {
      return Map<String, dynamic>.from(decoded as Map);
    }

    final body = decoded is Map
        ? Map<String, dynamic>.from(decoded)
        : <String, dynamic>{};
    final error = body['error'];
    if (error is Map<String, dynamic>) {
      throw ApiException(
        (error['message'] as String?) ?? 'Request failed.',
        code: error['code'] as String?,
      );
    }

    throw ApiException('Request failed with status ${response.statusCode}.');
  }
}
