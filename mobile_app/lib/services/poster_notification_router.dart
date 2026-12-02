import 'dart:async';

import 'package:flutter/material.dart';

import '../screens/menu_page.dart';
import '../screens/my_rewards_page.dart';
import '../screens/profile_page.dart';
import '../screens/rewards_page.dart';
import '../widgets/custom_bottom_nav.dart';
import '../widgets/poster_popup.dart';
import 'app_session_service.dart';
import 'catalog_api_service.dart';
import 'partner_campaign_launcher.dart';
import 'secure_session_service.dart';

class PosterNotificationRouter {
  const PosterNotificationRouter._();

  static HomeBanner? findBanner({
    String? bannerId,
    String? bannerCode,
  }) {
    final banners = AppSessionService.instance.homeBanners;
    final trimmedId = bannerId?.trim() ?? '';
    final parsedId = int.tryParse(trimmedId);
    if (parsedId != null && parsedId > 0) {
      for (final banner in banners) {
        if (banner.id == parsedId) return banner;
      }
    }
    final trimmedCode = bannerCode?.trim() ?? '';
    if (trimmedCode.isNotEmpty) {
      for (final banner in banners) {
        if (banner.code.trim() == trimmedCode) return banner;
      }
    }
    return null;
  }

  /// Returns true when the poster has an explicit link or dedicated destination
  /// rather than being a regular informational poster.
  static bool hasDedicatedLinkOrDestination(HomeBanner banner) {
    final hasActionLink = banner.actionType != 'none' &&
        (banner.actionValue?.trim().isNotEmpty ?? false);
    if (hasActionLink) return true;

    if (banner.bannerType == 'partner') {
      return banner.resolvePartnerMenuCategory(
            AppSessionService.instance.menuCategories,
          ) !=
          null;
    }
    if (banner.bannerType == 'social') return true;
    if (banner.bannerType == 'voucher') return true;
    if (banner.bannerType == 'event') return true;
    if (banner.bannerType == 'new_item') return true;
    if (banner.destinationType == 'reward_section' ||
        banner.destinationType == 'calendar') {
      return true;
    }
    return false;
  }

  /// Opens the poster's linked destination when it has a link/action, or pops
  /// up the poster directly for regular posters so the user can view & close it.
  /// Returns `true` if a matching live poster was handled.
  static Future<bool> openFromNotification(
    BuildContext context, {
    String? bannerId,
    String? bannerCode,
  }) async {
    var banner = findBanner(bannerId: bannerId, bannerCode: bannerCode);
    if (banner == null) {
      try {
        await AppSessionService.instance.loadAuthenticatedState(force: true);
      } catch (_) {
        // Fall through to lookup with whatever banners are cached.
      }
      if (!context.mounted) return false;
      banner = findBanner(bannerId: bannerId, bannerCode: bannerCode);
    }
    if (banner == null || !context.mounted) return false;

    if (!hasDedicatedLinkOrDestination(banner)) {
      await showDialog<void>(
        context: context,
        barrierDismissible: true,
        barrierColor: Colors.transparent,
        useSafeArea: false,
        builder: (_) => PosterPopup(banner: banner),
      );
      return true;
    }

    await _navigateToBanner(context, banner);
    return true;
  }

  static Future<void> _recordEngagement(
    HomeBanner banner,
    String eventType,
  ) async {
    try {
      final token = await SecureSessionService.instance.getValidAccessToken();
      if (token == null || token.isEmpty) return;
      await CatalogApiService.instance.recordBannerEngagement(
        accessToken: token,
        bannerCode: banner.code,
        eventType: eventType,
      );
    } catch (_) {
      // Analytics must never block customer navigation.
    }
  }

  static Future<void> _navigateToBanner(
    BuildContext context,
    HomeBanner banner,
  ) async {
    final hasExplicitAction = banner.actionType != 'none' &&
        (banner.actionValue?.trim().isNotEmpty ?? false);

    // An explicit poster action always takes precedence over the poster's
    // in-app destination, regardless of the poster type. This keeps notified
    // linked posters consistent with the Home carousel and prevents a linked
    // poster from unexpectedly opening the default Menu route.
    if (hasExplicitAction &&
        banner.bannerType != 'partner' &&
        banner.bannerType != 'social') {
      unawaited(_recordEngagement(banner, 'click'));
      final opened = await PartnerCampaignLauncher.open(context, banner);
      if (opened || !context.mounted) return;
      await showDialog<void>(
        context: context,
        barrierDismissible: true,
        barrierColor: Colors.transparent,
        useSafeArea: false,
        builder: (_) => PosterPopup(banner: banner),
      );
      return;
    }

    if (banner.bannerType == 'partner') {
      final category = banner.resolvePartnerMenuCategory(
        AppSessionService.instance.menuCategories,
      );
      unawaited(_recordEngagement(banner, 'click'));
      if (category != null) {
        if (!context.mounted) return;
        CustomBottomNav.switchTab(
          context,
          MenuPage(
            initialCategoryCode: category.code,
            partnerBanner: banner,
          ),
        );
        return;
      }
      final opened = await PartnerCampaignLauncher.open(context, banner);
      if (!opened && context.mounted) {
        await showDialog<void>(
          context: context,
          barrierDismissible: true,
          barrierColor: Colors.transparent,
          useSafeArea: false,
          builder: (_) => PosterPopup(banner: banner),
        );
      }
      return;
    }

    if (banner.bannerType == 'social') {
      unawaited(_recordEngagement(banner, 'click'));
      final opened = await PartnerCampaignLauncher.open(context, banner);
      if (!opened && context.mounted) {
        await showDialog<void>(
          context: context,
          barrierDismissible: true,
          barrierColor: Colors.transparent,
          useSafeArea: false,
          builder: (_) => PosterPopup(banner: banner),
        );
      }
      return;
    }

    if (banner.bannerType == 'event') {
      if (banner.isEventLive) {
        CustomBottomNav.switchTab(context, const MenuPage());
      } else {
        CustomBottomNav.switchTab(
          context,
          const ProfilePage(initialScrollToCalendar: true),
        );
      }
      return;
    }

    if (banner.bannerType == 'voucher') {
      final voucherCode = banner.targetValue?.trim() ?? '';
      if (voucherCode.isNotEmpty) {
        Navigator.push(
          context,
          MaterialPageRoute(
            builder: (_) => MyRewardsPage(focusVoucherCode: voucherCode),
          ),
        );
        return;
      }
      if (banner.destinationType == 'reward_section') {
        CustomBottomNav.switchTab(context, const RewardsPage());
      } else {
        CustomBottomNav.switchTab(context, const MenuPage());
      }
      return;
    }

    if (banner.bannerType == 'new_item') {
      CustomBottomNav.switchTab(context, const MenuPage());
      return;
    }

    switch (banner.destinationType) {
      case 'reward_section':
        CustomBottomNav.switchTab(context, const RewardsPage());
        break;
      case 'calendar':
        CustomBottomNav.switchTab(
          context,
          const ProfilePage(initialScrollToCalendar: true),
        );
        break;
      case 'menu':
      default:
        CustomBottomNav.switchTab(context, const MenuPage());
        break;
    }
  }
}
