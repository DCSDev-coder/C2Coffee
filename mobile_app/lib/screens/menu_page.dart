import 'dart:async';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:geolocator/geolocator.dart';

import '../services/app_session_service.dart';
import '../services/catalog_presentation.dart';
import '../services/cart_service.dart';
import '../services/catalog_api_service.dart';
import '../services/outlet_hours.dart';
import '../services/partner_campaign_launcher.dart';
import '../utils/app_colors.dart';
import '../utils/global_state.dart';
import '../services/customer_data_service.dart';
import '../services/secure_session_service.dart';
import '../widgets/catalog_product_image.dart';
import '../widgets/custom_bottom_nav.dart';
import '../widgets/app_page_shell.dart';
import '../widgets/floating_checkout_bar.dart';
import '../widgets/order_status_banner.dart';
import '../widgets/token_price_pair.dart';
import 'home_page.dart';
import 'loading_order_page.dart';
import 'orders_page.dart';
import 'profile_page.dart';
import 'rewards_page.dart';
import 'mont_broga_page.dart';
import 'simple_product_detail_page.dart';

class MenuPage extends StatefulWidget {
  final int initialCategoryIndex;
  final String? initialCategoryCode;
  final HomeBanner? partnerBanner;

  const MenuPage({
    super.key,
    this.initialCategoryIndex = 0,
    this.initialCategoryCode,
    this.partnerBanner,
  });

  @override
  State<MenuPage> createState() => _MenuPageState();
}

class _MenuPageState extends State<MenuPage> {
  final AppSessionService _session = AppSessionService.instance;
  final CartService _cart = CartService.instance;
  final ScrollController _scrollController = ScrollController();
  final ScrollController _sidebarScrollController = ScrollController();
  final TextEditingController _searchController = TextEditingController();
  final Map<int, GlobalKey> _sectionKeys = {};
  final PageController _voucherBannerController = PageController();

  bool _isSearching = false;
  bool _showTokenPrice = true;
  bool _showScrollToTop = false;
  bool _isAutoScrolling = false;
  String? _pendingInitialCategoryCode;
  int _selectedCategoryIndex = 0;
  int _voucherBannerIndex = 0;
  Timer? _voucherBannerTimer;
  Timer? _orderingStatusTimer;
  List<RewardVoucher> _voucherBanners = const [];
  Map<int, double> _storeDistancesKm = const {};
  bool _hasShownClosingSoonNotice = false;

  @override
  void initState() {
    super.initState();
    _selectedCategoryIndex = widget.initialCategoryIndex;
    _pendingInitialCategoryCode =
        widget.initialCategoryCode?.trim().isEmpty == true
            ? null
            : widget.initialCategoryCode?.trim();
    _scrollController.addListener(_onScroll);
    _searchController.addListener(() => setState(() {}));
    _session.addListener(_onSessionChanged);
    Future.microtask(() async {
      try {
        await _session.loadAuthenticatedState(force: true);
      } catch (_) {}
      if (!mounted) return;
      await _loadStoreDistances();
      if (!mounted) return;
      await _autoSelectNearestStoreIfNeeded();
      if (!mounted) return;
      await _loadVoucherBanners();
      if (!mounted) return;
      await _precacheMenuImages();
      if (!mounted) return;
      _ensureSectionKeys(_uiSections.length);
      if (_uiSections.isNotEmpty) {
        final categoryIndex = widget.initialCategoryCode == null
            ? -1
            : _uiSections.indexWhere(
                (section) => section.key == widget.initialCategoryCode);
        final safeIndex =
            (categoryIndex >= 0 ? categoryIndex : widget.initialCategoryIndex)
                .clamp(0, _uiSections.length - 1);
        _selectedCategoryIndex = safeIndex;
      }
      if (!mounted) return;
      await _showClosingSoonNoticeIfNeeded();
    });
    _orderingStatusTimer = Timer.periodic(const Duration(seconds: 30), (_) {
      if (mounted) setState(() {});
    });
  }

  void _onSessionChanged() {
    if (!mounted) return;
    final bannerCount = _menuVoucherBanners.length;
    if (bannerCount == 0) {
      _voucherBannerIndex = 0;
    } else if (_voucherBannerIndex >= bannerCount) {
      _voucherBannerIndex = 0;
    }
    _startVoucherBannerTimer();
    setState(() {});
  }

  @override
  void dispose() {
    _session.removeListener(_onSessionChanged);
    _scrollController
      ..removeListener(_onScroll)
      ..dispose();
    _sidebarScrollController.dispose();
    _searchController.dispose();
    _voucherBannerTimer?.cancel();
    _orderingStatusTimer?.cancel();
    _voucherBannerController.dispose();
    super.dispose();
  }

  Future<void> _loadVoucherBanners() async {
    try {
      final accessToken =
          await SecureSessionService.instance.getValidAccessToken();
      if (accessToken == null || accessToken.isEmpty) return;
      final vouchers = await CustomerDataService.instance.getRewardVouchers(
        accessToken: accessToken,
        // Menu banners must only advertise vouchers the customer can redeem.
        // History can contain expired, revoked, and retired templates.
        onlyActive: true,
      );
      if (!mounted) return;
      setState(() {
        _voucherBanners = vouchers
            .where((voucher) =>
                voucher.template.imageUrl?.trim().isNotEmpty ?? false)
            .toList();
      });
      _startVoucherBannerTimer();
    } catch (_) {
      // Menu loading must not be blocked if rewards cannot be loaded.
    }
  }

  void _startVoucherBannerTimer() {
    _voucherBannerTimer?.cancel();
    if (_menuVoucherBanners.length < 2) return;
    _voucherBannerTimer = Timer.periodic(const Duration(seconds: 5), (_) {
      if (!mounted || !_voucherBannerController.hasClients) return;
      final bannerCount = _menuVoucherBanners.length;
      if (bannerCount < 2) return;
      final nextIndex = (_voucherBannerIndex + 1) % bannerCount;
      _voucherBannerController.animateToPage(
        nextIndex,
        duration: const Duration(milliseconds: 360),
        curve: Curves.easeInOut,
      );
    });
  }

  List<_MenuVoucherBanner> get _menuVoucherBanners {
    return _voucherBanners
        .where(
            (voucher) => voucher.template.imageUrl?.trim().isNotEmpty ?? false)
        .map(_MenuVoucherBanner.fromIssuedVoucher)
        .toList();
  }

  List<_MenuSection> get _uiSections {
    final query = _searchController.text.trim().toLowerCase();
    final sections = <String, _MenuSectionBuilder>{};

    for (var categoryIndex = 0;
        categoryIndex < _session.menuCategories.length;
        categoryIndex++) {
      final category = _session.menuCategories[categoryIndex];
      for (final item in category.items.where((item) => item.isVisibleInMenu)) {
        final legacyItem = CatalogPresentation.toLegacyItem(
            item, category.code, category.name);
        if (query.isNotEmpty) {
          final name = legacyItem['name']?.toString().toLowerCase() ?? '';
          if (!name.contains(query)) {
            continue;
          }
        }
        final sectionTitle =
            CatalogPresentation.displayCategoryName(category.name);
        final sectionKey = category.code;
        final sectionSortOrder = categoryIndex * 1000;

        final builder = sections.putIfAbsent(
          sectionKey,
          () => _MenuSectionBuilder(
            key: sectionKey,
            title: sectionTitle,
            sidebarLabel: CatalogPresentation.sidebarLabel(sectionTitle),
            sortOrder: sectionSortOrder,
          ),
        );
        builder.items.add(legacyItem);
      }
    }

    return sections.values
        .where((section) => section.items.isNotEmpty)
        .map(
          (section) => _MenuSection(
            key: section.key,
            title: section.title,
            sidebarLabel: section.sidebarLabel,
            sortOrder: section.sortOrder,
            items: List.unmodifiable(section.items),
          ),
        )
        .toList()
      ..sort((a, b) => a.sortOrder.compareTo(b.sortOrder) != 0
          ? a.sortOrder.compareTo(b.sortOrder)
          : a.title.compareTo(b.title));
  }

  void _ensureSectionKeys(int length) {
    if (_sectionKeys.length == length &&
        _sectionKeys.keys.every((index) => index < length)) {
      return;
    }
    _sectionKeys.clear();
    for (var index = 0; index < length; index++) {
      _sectionKeys[index] = GlobalKey();
    }
  }

  Future<void> _precacheMenuImages() async {
    final imageUrls = _uiSections
        .expand((section) => section.items)
        .map((item) => item['image_url']?.toString())
        .toList();
    await precacheCatalogProductImages(context, imageUrls);
  }

  void _onScroll() {
    final shouldShowScrollToTop =
        _scrollController.hasClients && _scrollController.offset > 520;
    if (shouldShowScrollToTop != _showScrollToTop && mounted) {
      setState(() => _showScrollToTop = shouldShowScrollToTop);
    }

    if (_isAutoScrolling || _uiSections.isEmpty) return;

    final activationLine = MediaQuery.sizeOf(context).height * 0.66;
    var newIndex = 0;
    for (var i = 0; i < _uiSections.length; i++) {
      final key = _sectionKeys[i];
      if (key?.currentContext == null) continue;
      final box = key!.currentContext!.findRenderObject() as RenderBox?;
      if (box == null || !box.hasSize || !box.attached) continue;
      final position = box.localToGlobal(Offset.zero);
      if (position.dy <= activationLine) {
        newIndex = i;
      }
    }

    if (newIndex != _selectedCategoryIndex) {
      setState(() => _selectedCategoryIndex = newIndex);
      if (_sidebarScrollController.hasClients) {
        final targetOffset = (newIndex * 56.0) - 120;
        final clampedOffset = targetOffset.clamp(
          0.0,
          _sidebarScrollController.position.maxScrollExtent,
        );
        _sidebarScrollController.animateTo(
          clampedOffset,
          duration: const Duration(milliseconds: 200),
          curve: Curves.easeOut,
        );
      }
    }
  }

  Future<void> _scrollToCategory(int index) async {
    if (index < 0 || index >= _uiSections.length) return;
    setState(() => _selectedCategoryIndex = index);
    final key = _sectionKeys[index];
    if (key?.currentContext == null) return;

    _isAutoScrolling = true;
    await Scrollable.ensureVisible(
      key!.currentContext!,
      duration: const Duration(milliseconds: 350),
      curve: Curves.easeInOut,
      alignment: 0,
    );
    await Future<void>.delayed(const Duration(milliseconds: 100));
    _isAutoScrolling = false;
  }

  Future<void> _scrollToTop() async {
    if (!_scrollController.hasClients) return;
    setState(() => _selectedCategoryIndex = 0);
    await _scrollController.animateTo(
      0,
      duration: const Duration(milliseconds: 480),
      curve: Curves.easeOutCubic,
    );
  }

  int? _tokenPriceForItem(Map<String, dynamic> item) {
    final displayedTokenPrice = item['displayTokenPrice'];
    if (displayedTokenPrice is num) {
      return displayedTokenPrice.toInt();
    }

    final baseTokenPrice = item['basePriceToken'];
    if (baseTokenPrice is num) {
      return baseTokenPrice.toInt();
    }

    final legacyTokenPrice = item['tokenPrice'];
    if (legacyTokenPrice is num) {
      return legacyTokenPrice.toInt();
    }

    return null;
  }

  String _rmPriceForItem(Map<String, dynamic> item) {
    final rawPrice = item['displayPriceRm']?.toString() ??
        item['basePriceRm']?.toString() ??
        item['price']?.toString() ??
        '';
    if (rawPrice.isEmpty) return '';
    return AppColors.formatRmPrice(rawPrice);
  }

  int _displayTokenValueForItem(Map<String, dynamic> item) {
    final tokenPrice = _tokenPriceForItem(item);
    if (tokenPrice != null) return tokenPrice;

    final rmPrice = _rmPriceForItem(item);
    final cleanPrice = rmPrice.replaceAll('RM', '').trim();
    final parsedPrice = double.tryParse(cleanPrice);
    if (parsedPrice == null) return 0;
    return parsedPrice.floor();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: Listenable.merge([_session, _cart]),
      builder: (context, _) {
        final sections = _uiSections;
        _ensureSectionKeys(sections.length);

        return AppPageShell(
          title: 'MENU',
          onBack: () {},
          showBackButton: false,
          customHeader: SizedBox(
            height: 44,
            child: Stack(
              alignment: Alignment.center,
              children: [
                // Center Title "MENU" that fades out & scales as search expands
                AnimatedOpacity(
                  opacity: _isSearching ? 0.0 : 1.0,
                  duration: const Duration(milliseconds: 220),
                  curve: Curves.easeInOut,
                  child: AnimatedScale(
                    scale: _isSearching ? 0.85 : 1.0,
                    duration: const Duration(milliseconds: 220),
                    curve: Curves.easeInOut,
                    child: const Text(
                      'MENU',
                      style: TextStyle(
                        fontFamily: 'Recoleta',
                        fontSize: 18,
                        fontWeight: FontWeight.bold,
                        color: Colors.white,
                        letterSpacing: 1.2,
                      ),
                    ),
                  ),
                ),

                // Search Bar that morphs and expands from right side towards center
                Align(
                  alignment: Alignment.centerRight,
                  child: AnimatedContainer(
                    duration: const Duration(milliseconds: 280),
                    curve: Curves.easeOutCubic,
                    width: _isSearching
                        ? MediaQuery.sizeOf(context).width - 40
                        : 36,
                    height: 38,
                    decoration: BoxDecoration(
                      color: _isSearching
                          ? Colors.white
                          : Colors.white.withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(22),
                      boxShadow: _isSearching
                          ? [
                              BoxShadow(
                                color: Colors.black.withValues(alpha: 0.15),
                                blurRadius: 10,
                                offset: const Offset(0, 2),
                              )
                            ]
                          : null,
                    ),
                    clipBehavior: Clip.antiAlias,
                    child: _isSearching
                        ? SingleChildScrollView(
                            scrollDirection: Axis.horizontal,
                            physics: const NeverScrollableScrollPhysics(),
                            child: SizedBox(
                              width: MediaQuery.sizeOf(context).width - 40,
                              height: 38,
                              child: Row(
                                children: [
                                  const Padding(
                                    padding:
                                        EdgeInsets.only(left: 12, right: 6),
                                    child: Icon(
                                      Icons.search,
                                      color: Color(0xFF6B7280),
                                      size: 18,
                                    ),
                                  ),
                                  Expanded(
                                    child: TextField(
                                      controller: _searchController,
                                      autofocus: true,
                                      textAlignVertical:
                                          TextAlignVertical.center,
                                      style: TextStyle(
                                        fontFamily: 'Afacad',
                                        fontSize: 14.5,
                                        color: AppColors.brandText,
                                        fontWeight: FontWeight.w500,
                                      ),
                                      decoration: const InputDecoration(
                                        hintText: 'Search menu items...',
                                        hintStyle: TextStyle(
                                          fontFamily: 'Afacad',
                                          fontSize: 14,
                                          color: Color(0xFF9CA3AF),
                                        ),
                                        border: InputBorder.none,
                                        isDense: true,
                                        contentPadding: EdgeInsets.symmetric(
                                          vertical: 8,
                                        ),
                                      ),
                                    ),
                                  ),
                                  GestureDetector(
                                    onTap: () {
                                      FocusScope.of(context).unfocus();
                                      setState(() {
                                        _isSearching = false;
                                        _searchController.clear();
                                      });
                                    },
                                    behavior: HitTestBehavior.opaque,
                                    child: const Padding(
                                      padding:
                                          EdgeInsets.symmetric(horizontal: 10),
                                      child: Icon(
                                        Icons.close,
                                        color: Color(0xFF6B7280),
                                        size: 18,
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          )
                        : GestureDetector(
                            onTap: () => setState(() => _isSearching = true),
                            behavior: HitTestBehavior.opaque,
                            child: const SizedBox(
                              width: 36,
                              height: 38,
                              child: Center(
                                child: Icon(
                                  Icons.search,
                                  color: Colors.white,
                                  size: 20,
                                ),
                              ),
                            ),
                          ),
                  ),
                ),
              ],
            ),
          ),
          backgroundColor: Colors.white,
          scrollable: false,
          extendBody: true,
          resizeToAvoidBottomInset: false,
          bodyPadding: EdgeInsets.zero,
          bottomNavigationBar: CustomBottomNav(
            selectedIndex: 1,
            scrollController: _scrollController,
            onItemTapped: (index) {
              if (index == 0) {
                CustomBottomNav.switchTab(context, const HomePage());
              } else if (index == 2) {
                CustomBottomNav.switchTab(context, const OrdersPage());
              } else if (index == 3) {
                CustomBottomNav.switchTab(context, const RewardsPage());
              } else if (index == 4) {
                CustomBottomNav.switchTab(context, const ProfilePage());
              }
            },
          ),
          overlay: AnimatedBuilder(
            animation: Listenable.merge([
              globalOrderStatusVisible,
              globalActiveOrders,
              globalOrderStatusRawStatus,
            ]),
            builder: (context, _) {
              final hasOrderBanner = OrderStatusBanner.isShowing;
              final padBottom = FloatingCheckoutBar.safeBottomInset(context);
              final activeRowBottom =
                  (hasOrderBanner ? 184.0 : 90.0) + padBottom;
              final scrollToTopBottom = activeRowBottom + 3.0;
              final pressMeBottom =
                  scrollToTopBottom + (_showScrollToTop ? 60.0 : 0.0);

              return Stack(
                fit: StackFit.expand,
                children: [
                  AnimatedPositioned(
                    duration: const Duration(milliseconds: 260),
                    curve: Curves.easeOutCubic,
                    right: 24,
                    bottom: scrollToTopBottom,
                    child: AnimatedSwitcher(
                      duration: const Duration(milliseconds: 200),
                      transitionBuilder: (child, animation) => FadeTransition(
                        opacity: animation,
                        child: ScaleTransition(scale: animation, child: child),
                      ),
                      child: _showScrollToTop
                          ? Semantics(
                              key: const ValueKey('menu_scroll_to_top'),
                              button: true,
                              label: 'Back to top',
                              child: Material(
                                color: AppColors.deepTeal,
                                elevation: 5,
                                shadowColor: Colors.black26,
                                shape: const CircleBorder(),
                                child: InkWell(
                                  customBorder: const CircleBorder(),
                                  onTap: _scrollToTop,
                                  child: const SizedBox(
                                    width: 48,
                                    height: 48,
                                    child: Icon(
                                      Icons.keyboard_arrow_up_rounded,
                                      color: Colors.white,
                                      size: 30,
                                    ),
                                  ),
                                ),
                              ),
                            )
                          : const SizedBox.shrink(),
                    ),
                  ),
                  AnimatedPositioned(
                    duration: const Duration(milliseconds: 260),
                    curve: Curves.easeOutCubic,
                    right: 24,
                    bottom: pressMeBottom,
                    child: GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onTap: () {
                        setState(() => _showTokenPrice = !_showTokenPrice);
                      },
                      child: Container(
                        width: 48,
                        height: 48,
                        decoration: BoxDecoration(
                          color: _showTokenPrice
                              ? const Color(0xFFE5A93C)
                              : const Color(0xFFFAF7F2),
                          shape: BoxShape.circle,
                          border: Border.all(
                              color: _showTokenPrice
                                  ? const Color(0xFFE5A93C)
                                  : AppColors.border,
                              width: 1.5),
                          boxShadow: [
                            BoxShadow(
                              color: Colors.black.withValues(alpha: 0.16),
                              blurRadius: 10,
                              offset: const Offset(0, 3),
                            ),
                          ],
                        ),
                        child: Center(
                          child: Text(
                            'Press\nMe',
                            textAlign: TextAlign.center,
                            style: TextStyle(
                              fontFamily: 'Afacad',
                              fontSize: 11.5,
                              fontWeight: FontWeight.w800,
                              letterSpacing: 0.2,
                              color: _showTokenPrice
                                  ? Colors.white
                                  : AppColors.deepTeal,
                              height: 1.05,
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                  const FloatingCheckoutBar(hasSideButton: true),
                  OrderStatusBanner(
                    leftOffset: 16,
                    rightOffset: 16,
                    bottomOffset: 90 + padBottom,
                  ),
                ],
              );
            },
          ),
          child: Column(
            children: [
              _buildStoreBar(),
              const SizedBox(height: 10),
              Expanded(
                child: _buildBody(sections),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildVoucherBanner() {
    final banners = _menuVoucherBanners;
    return AspectRatio(
      // Voucher artwork uses the same 2:1 ratio enforced by Admin uploads.
      aspectRatio: 2 / 1,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(18),
        child: ColoredBox(
          color: AppColors.surfaceLight,
          child: Stack(
            fit: StackFit.expand,
            children: [
              PageView.builder(
                controller: _voucherBannerController,
                itemCount: banners.length,
                onPageChanged: (index) =>
                    setState(() => _voucherBannerIndex = index),
                itemBuilder: (context, index) {
                  final banner = banners[index];
                  return GestureDetector(
                    onTap: () => _openVoucherBanner(banner),
                    child: Semantics(
                      button: true,
                      label: '${banner.actionLabel}: ${banner.title}',
                      child: Stack(
                        fit: StackFit.expand,
                        children: [
                          _buildVoucherBannerArtwork(banner),
                          DecoratedBox(
                            decoration: BoxDecoration(
                              gradient: LinearGradient(
                                begin: Alignment.topCenter,
                                end: Alignment.bottomCenter,
                                colors: [
                                  Colors.transparent,
                                  Colors.black.withValues(alpha: 0.72),
                                ],
                                stops: const [0.35, 1],
                              ),
                            ),
                          ),
                          Positioned(
                            left: 14,
                            right: 14,
                            bottom: 16,
                            child: Row(
                              children: [
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Text(
                                        banner.eyebrow,
                                        style: const TextStyle(
                                          fontFamily: 'Afacad',
                                          fontSize: 11.5,
                                          fontWeight: FontWeight.w700,
                                          letterSpacing: 1.1,
                                          color: Colors.white70,
                                        ),
                                      ),
                                      const SizedBox(height: 1),
                                      Text(
                                        banner.title,
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: const TextStyle(
                                          fontFamily: 'Recoleta',
                                          fontSize: 17,
                                          fontWeight: FontWeight.bold,
                                          color: Colors.white,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                                const SizedBox(width: 12),
                                Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 10,
                                    vertical: 6,
                                  ),
                                  decoration: BoxDecoration(
                                    color: Colors.white,
                                    borderRadius: BorderRadius.circular(999),
                                  ),
                                  child: Text(
                                    banner.actionLabel,
                                    style: TextStyle(
                                      fontFamily: 'Afacad',
                                      fontSize: 13,
                                      fontWeight: FontWeight.w700,
                                      color: AppColors.deepTeal,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                  );
                },
              ),
              if (banners.length > 1)
                Positioned(
                  left: 0,
                  right: 0,
                  bottom: 8,
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: List.generate(
                      banners.length,
                      (index) => AnimatedContainer(
                        duration: const Duration(milliseconds: 180),
                        width: index == _voucherBannerIndex ? 16 : 6,
                        height: 6,
                        margin: const EdgeInsets.symmetric(horizontal: 3),
                        decoration: BoxDecoration(
                          color: Colors.white.withValues(
                            alpha: index == _voucherBannerIndex ? 0.96 : 0.52,
                          ),
                          borderRadius: BorderRadius.circular(999),
                        ),
                      ),
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildVoucherBannerArtwork(_MenuVoucherBanner banner) {
    return CatalogProductImage(
      imageUrl: resolveCatalogImageSource(banner.imageSource),
      fit: BoxFit.cover,
    );
  }

  void _openVoucherBanner(_MenuVoucherBanner banner) {
    CustomBottomNav.switchTab(context, const RewardsPage());
  }

  Widget _buildStoreBar() {
    return _buildStoreHeader();
  }

  Future<void> _showStorePicker() async {
    await _loadStoreDistances();
    if (!mounted) return;
    final stores = List<StoreSummary>.from(_session.stores)
      ..sort((a, b) {
        final aDistance = _storeDistancesKm[a.id];
        final bDistance = _storeDistancesKm[b.id];
        if (aDistance == null && bDistance == null) {
          return a.name.compareTo(b.name);
        }
        if (aDistance == null) return 1;
        if (bDistance == null) return -1;
        return aDistance.compareTo(bDistance);
      });
    final selected = await showModalBottomSheet<StoreSummary>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
      ),
      builder: (sheetContext) => SafeArea(
        top: false,
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxHeight: MediaQuery.sizeOf(sheetContext).height * 0.80,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 12, 14, 16),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Center(
                      child: Container(
                        width: 42,
                        height: 4,
                        decoration: BoxDecoration(
                          color: Colors.black.withValues(alpha: 0.14),
                          borderRadius: BorderRadius.circular(99),
                        ),
                      ),
                    ),
                    const SizedBox(height: 16),
                    Row(
                      children: [
                        Container(
                          width: 46,
                          height: 46,
                          decoration: BoxDecoration(
                            color: AppColors.surfaceLight,
                            borderRadius: BorderRadius.circular(14),
                            border: Border.all(
                              color: AppColors.primary.withValues(alpha: 0.14),
                            ),
                          ),
                          child: Icon(
                            Icons.storefront_rounded,
                            color: AppColors.primary,
                            size: 24,
                          ),
                        ),
                        const SizedBox(width: 14),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                'Choose pickup outlet',
                                style: TextStyle(
                                  fontFamily: 'Recoleta',
                                  fontSize: 20,
                                  fontWeight: FontWeight.bold,
                                  color: AppColors.brandText,
                                ),
                              ),
                              const SizedBox(height: 2),
                              const Text(
                                'Nearest outlets appear first',
                                style: TextStyle(
                                  fontFamily: 'Afacad',
                                  fontSize: 13.5,
                                  color: Colors.black54,
                                ),
                              ),
                            ],
                          ),
                        ),
                        IconButton(
                          onPressed: () => Navigator.pop(sheetContext),
                          tooltip: 'Close',
                          icon: Icon(
                            Icons.close_rounded,
                            color: Colors.black.withValues(alpha: 0.55),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              Divider(height: 1, color: Colors.black.withValues(alpha: 0.08)),
              Flexible(
                child: stores.isEmpty
                    ? const Padding(
                        padding: EdgeInsets.symmetric(
                          horizontal: 24,
                          vertical: 40,
                        ),
                        child: Text(
                          'No pickup outlets are available right now.',
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            fontFamily: 'Afacad',
                            fontSize: 14.5,
                            color: Colors.black54,
                          ),
                        ),
                      )
                    : ListView.separated(
                        shrinkWrap: true,
                        padding: const EdgeInsets.fromLTRB(20, 16, 20, 22),
                        itemCount: stores.length,
                        separatorBuilder: (_, __) => const SizedBox(height: 12),
                        itemBuilder: (context, index) {
                          final store = stores[index];
                          final isSelected =
                              store.id == _session.selectedStore?.id;
                          final isAvailable = _acceptsMobileOrders(store);
                          final distance = _distanceLabel(store)
                              .replaceFirst(' · ', '')
                              .trim();
                          return _StorePickerOption(
                            title: store.name,
                            statusLabel: _storeOrderingLabel(store),
                            distanceLabel: distance,
                            hours: todayOutletHours(store.weeklyHours),
                            weeklySchedule:
                                weeklyOutletHours(store.weeklyHours),
                            isSelected: isSelected,
                            isAvailable: isAvailable,
                            onTap: isAvailable
                                ? () => Navigator.pop(sheetContext, store)
                                : null,
                          );
                        },
                      ),
              ),
            ],
          ),
        ),
      ),
    );
    if (!mounted || selected == null) return;
    if (selected.id == _session.selectedStore?.id) {
      await _session.selectStore(selected);
      return;
    }

    if (!_cart.isEmpty && _cart.storeId != selected.id) {
      final confirmed = await showDialog<bool>(
            context: context,
            builder: (dialogContext) => AlertDialog(
              title: const Text('Change pickup outlet?'),
              content: const Text(
                  'Your bag contains items from another outlet. Changing outlet will clear the bag.'),
              actions: [
                TextButton(
                    onPressed: () => Navigator.pop(dialogContext, false),
                    child: const Text('Keep current outlet')),
                FilledButton(
                    onPressed: () => Navigator.pop(dialogContext, true),
                    child: const Text('Clear bag and change')),
              ],
            ),
          ) ??
          false;
      if (!confirmed || !mounted) return;
      _cart.clear();
    }

    await _session.selectStore(selected);
    if (!mounted) return;
    _sectionKeys.clear();
    setState(() => _selectedCategoryIndex = 0);
    if (_scrollController.hasClients) {
      _scrollController.jumpTo(0);
    }
  }

  String _distanceLabel(StoreSummary store) {
    final distance = _storeDistancesKm[store.id];
    if (distance == null) return '';
    return distance < 1
        ? ' · ${(distance * 1000).round()} m'
        : ' · ${distance.toStringAsFixed(1)} km';
  }

  String _storeOrderingLabel(StoreSummary store) {
    if (store.emergencyClosureActive) {
      final reopen = store.emergencyExpectedReopenAt;
      if (reopen == null) return 'Temporarily closed — emergency';
      return 'Emergency closure · expected ${TimeOfDay.fromDateTime(reopen).format(context)}';
    }
    final minutes = _minutesUntilMobileOrderCutoff(store);
    if (_isMobileOrderingClosingSoon(store) && minutes != null) {
      return '$minutes ${minutes == 1 ? 'minute' : 'minutes'} before closing';
    }
    if (_acceptsMobileOrders(store)) return 'Open';
    return 'Closed';
  }

  Future<void> _loadStoreDistances() async {
    try {
      if (!await Geolocator.isLocationServiceEnabled()) return;
      var permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) {
        permission = await Geolocator.requestPermission();
      }
      if (permission == LocationPermission.denied ||
          permission == LocationPermission.deniedForever) {
        return;
      }
      final position = await Geolocator.getCurrentPosition(
          locationSettings:
              const LocationSettings(accuracy: LocationAccuracy.medium));
      final distances = <int, double>{};
      for (final store in _session.stores) {
        if (store.latitude == null || store.longitude == null) continue;
        distances[store.id] = Geolocator.distanceBetween(position.latitude,
                position.longitude, store.latitude!, store.longitude!) /
            1000;
      }
      if (mounted) setState(() => _storeDistancesKm = distances);
    } catch (_) {
      // Manual outlet selection remains available if location cannot be read.
    }
  }

  Future<void> _autoSelectNearestStoreIfNeeded() async {
    if (!_cart.isEmpty || _storeDistancesKm.isEmpty) return;
    if (!await _session.shouldAutoSelectNearestStore()) return;

    StoreSummary? nearest;
    double? nearestDistance;
    for (final store in _session.stores) {
      final distance = _storeDistancesKm[store.id];
      if (distance == null) continue;
      if (nearestDistance == null || distance < nearestDistance) {
        nearest = store;
        nearestDistance = distance;
      }
    }
    if (nearest == null || nearest.id == _session.selectedStore?.id) return;

    await _session.selectStore(nearest, selectedManually: false);
    if (!mounted) return;
    _sectionKeys.clear();
    setState(() => _selectedCategoryIndex = 0);
  }

  bool _acceptsMobileOrders(StoreSummary? store) {
    if (store == null || !store.acceptsMobileOrdersNow) return false;
    final cutoff = store.mobileOrderCutoffAt;
    return cutoff == null || DateTime.now().isBefore(cutoff);
  }

  int? _minutesUntilMobileOrderCutoff(StoreSummary? store) {
    final cutoff = store?.mobileOrderCutoffAt;
    if (cutoff == null) return null;
    final seconds = cutoff.difference(DateTime.now()).inSeconds;
    if (seconds <= 0) return 0;
    return (seconds / 60).ceil();
  }

  bool _isMobileOrderingClosingSoon(StoreSummary? store) {
    final remaining = _minutesUntilMobileOrderCutoff(store);
    return _acceptsMobileOrders(store) &&
        remaining != null &&
        remaining >= 1 &&
        remaining <= 10;
  }

  Future<void> _showClosingSoonNoticeIfNeeded() async {
    if (_hasShownClosingSoonNotice) return;
    final store = _session.selectedStore;
    if (!_isMobileOrderingClosingSoon(store) || store == null) return;
    _hasShownClosingSoonNotice = true;
    final minutes = _minutesUntilMobileOrderCutoff(store)!;

    await showDialog<void>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
        icon: Icon(
          Icons.schedule_rounded,
          color: AppColors.deepTeal,
          size: 38,
        ),
        title: const Text(
          'Mobile ordering closes soon',
          textAlign: TextAlign.center,
          style: TextStyle(
            fontFamily: 'Recoleta',
            fontWeight: FontWeight.bold,
          ),
        ),
        content: Text(
          '${store.name} will stop accepting mobile orders in $minutes ${minutes == 1 ? 'minute' : 'minutes'}. Please complete your order before the cutoff.',
          textAlign: TextAlign.center,
          style: const TextStyle(fontFamily: 'Afacad', fontSize: 16),
        ),
        actionsAlignment: MainAxisAlignment.center,
        actions: [
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext),
            style: FilledButton.styleFrom(backgroundColor: AppColors.deepTeal),
            child: const Text('Continue ordering'),
          ),
        ],
      ),
    );
  }

  void _openStoreDirection() {
    final store = _session.selectedStore;
    final storeName = store?.name ?? 'C2 Coffee';
    final destination = _navigationDestination(store);
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
      ),
      builder: (sheetContext) {
        return SafeArea(
          top: false,
          child: SizedBox(
            width: double.infinity,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(20, 12, 20, 22),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Center(
                    child: Container(
                      width: 44,
                      height: 4,
                      decoration: BoxDecoration(
                        color: AppColors.border,
                        borderRadius: BorderRadius.circular(99),
                      ),
                    ),
                  ),
                  const SizedBox(height: 20),
                  Container(
                    padding: const EdgeInsets.all(18),
                    decoration: BoxDecoration(
                      gradient: AppColors.headerGradient,
                      borderRadius: BorderRadius.circular(22),
                    ),
                    child: Row(
                      children: [
                        Container(
                          width: 48,
                          height: 48,
                          decoration: BoxDecoration(
                            color: Colors.white.withValues(alpha: 0.16),
                            borderRadius: BorderRadius.circular(16),
                          ),
                          child: const Icon(
                            Icons.near_me_rounded,
                            color: Colors.white,
                            size: 25,
                          ),
                        ),
                        const SizedBox(width: 14),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              const Text(
                                'Choose your route',
                                style: TextStyle(
                                  fontFamily: 'Recoleta',
                                  fontSize: 18,
                                  fontWeight: FontWeight.bold,
                                  color: Colors.white,
                                ),
                              ),
                              const SizedBox(height: 3),
                              Text(
                                storeName,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontFamily: 'Afacad',
                                  fontSize: 13.5,
                                  color: Colors.white.withValues(alpha: 0.82),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 14),
                  Text(
                    destination,
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                      fontFamily: 'Afacad',
                      fontSize: 13.5,
                      color: Colors.black54,
                      height: 1.25,
                    ),
                  ),
                  const SizedBox(height: 18),
                  _DirectionOption(
                    icon: Icons.map_rounded,
                    iconColor: const Color(0xFF4285F4),
                    title: 'Google Maps',
                    subtitle: 'Open the exact outlet location',
                    onTap: () async {
                      Navigator.pop(sheetContext);
                      await _launchGoogleMaps(store, destination);
                    },
                  ),
                  const SizedBox(height: 12),
                  _DirectionOption(
                    icon: Icons.navigation_rounded,
                    iconColor: const Color(0xFF20B8E8),
                    title: 'Waze',
                    subtitle: 'Start turn-by-turn navigation',
                    onTap: () async {
                      Navigator.pop(sheetContext);
                      await _launchWaze(store, destination);
                    },
                  ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }

  String _navigationDestination(StoreSummary? store) {
    if (store?.code.toUpperCase() == 'C2-BROGA') {
      return '42-1, Jalan Eco Forest 6/1C, Eco Forest, 43500 Semenyih, Selangor';
    }
    if (store?.addressLabel.isNotEmpty == true) return store!.addressLabel;
    return store?.name ?? 'C2 Coffee';
  }

  String? _coordinatePair(StoreSummary? store) {
    // The legacy C2-BROGA database row can contain its former Broga pin.
    // Use the canonical Eco Forest address above until that row is corrected.
    if (store?.code.toUpperCase() == 'C2-BROGA') return null;
    if (store?.latitude == null || store?.longitude == null) return null;
    return '${store!.latitude},${store.longitude}';
  }

  Future<void> _launchGoogleMaps(
    StoreSummary? store,
    String destination,
  ) async {
    final query = _coordinatePair(store) ?? destination;
    final uri = Uri.https(
      'www.google.com',
      '/maps/search/',
      {'api': '1', 'query': query},
    );
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }

  Future<void> _launchWaze(StoreSummary? store, String destination) async {
    final coordinates = _coordinatePair(store);
    final appUri = coordinates == null
        ? Uri.parse(
            'waze://?q=${Uri.encodeComponent(destination)}&navigate=yes')
        : Uri.parse('waze://?ll=$coordinates&navigate=yes');
    final webUri = coordinates == null
        ? Uri.https('www.waze.com', '/ul', {
            'q': destination,
            'navigate': 'yes',
          })
        : Uri.https('www.waze.com', '/ul', {
            'll': coordinates,
            'navigate': 'yes',
          });

    if (await canLaunchUrl(appUri)) {
      await launchUrl(appUri, mode: LaunchMode.externalApplication);
      return;
    }
    await launchUrl(webUri, mode: LaunchMode.externalApplication);
  }

  Widget _buildStoreHeader() {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      color: Colors.white,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                InkWell(
                  onTap: _showStorePicker,
                  borderRadius: BorderRadius.circular(8),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Flexible(
                        child: Text(
                          _session.selectedStore?.name ?? 'Choose an outlet',
                          style: TextStyle(
                            fontFamily: 'Recoleta',
                            fontWeight: FontWeight.bold,
                            fontSize: 16,
                            color: AppColors.deepTeal,
                          ),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      const SizedBox(width: 3),
                      Icon(Icons.keyboard_arrow_down_rounded,
                          size: 20, color: AppColors.deepTeal),
                    ],
                  ),
                ),
                const SizedBox(height: 2),
                Row(
                  children: [
                    Container(
                      width: 7,
                      height: 7,
                      decoration: BoxDecoration(
                        color: _acceptsMobileOrders(_session.selectedStore)
                            ? const Color(0xFF10B981)
                            : Colors.grey,
                        shape: BoxShape.circle,
                      ),
                    ),
                    const SizedBox(width: 5),
                    Expanded(
                      child: Text(
                        _session.selectedStore == null
                            ? 'Choose a pickup outlet'
                            : _storeOrderingLabel(_session.selectedStore!),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        softWrap: false,
                        style: TextStyle(
                          fontFamily: 'Afacad',
                          fontSize: 13,
                          fontWeight: FontWeight.w500,
                          color: Colors.black54,
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(width: 12),
          InkWell(
            onTap: _openStoreDirection,
            borderRadius: BorderRadius.circular(20),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              decoration: BoxDecoration(
                color: AppColors.secondary.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(20),
                border: Border.all(
                  color: AppColors.secondary.withValues(alpha: 0.35),
                  width: 0.8,
                ),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    Icons.directions_outlined,
                    size: 15,
                    color: AppColors.deepTeal,
                  ),
                  const SizedBox(width: 4),
                  Text(
                    'Direction',
                    style: TextStyle(
                      fontFamily: 'Afacad',
                      fontSize: 13,
                      fontWeight: FontWeight.w700,
                      color: AppColors.deepTeal,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildBody(List<_MenuSection> sections) {
    if (_session.isBootstrapLoading && _session.user == null) {
      return _buildMenuLoadingState();
    }

    if (_session.bootstrapError != null) {
      return _buildMessageState(
        title: 'Unable to load account data',
        message: _session.bootstrapError!,
        onRetry: () => _session.loadAuthenticatedState(force: true),
      );
    }

    if (_session.isMenuLoading && sections.isEmpty) {
      return _buildMenuLoadingState();
    }

    if (_session.menuError != null && sections.isEmpty) {
      return _buildMessageState(
        title: 'Unable to load menu',
        message: _session.menuError!,
        onRetry: () => _session.loadAuthenticatedState(force: true),
      );
    }

    if (sections.isEmpty) {
      return _buildMessageState(
        title: 'No menu available',
        message: 'This store does not have live menu items yet.',
      );
    }

    final safeSelectedIndex =
        _selectedCategoryIndex.clamp(0, sections.length - 1);

    final pendingCategoryCode = _pendingInitialCategoryCode;
    if (pendingCategoryCode != null) {
      final targetIndex = sections.indexWhere(
        (section) => section.key == pendingCategoryCode,
      );
      if (targetIndex >= 0) {
        _pendingInitialCategoryCode = null;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) unawaited(_scrollToCategory(targetIndex));
        });
      }
    }

    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 96,
          color: Colors.white,
          child: ListView.builder(
            controller: _sidebarScrollController,
            padding: const EdgeInsets.only(bottom: 170),
            itemCount: sections.length,
            itemBuilder: (context, index) {
              final isSelected = index == safeSelectedIndex;
              return GestureDetector(
                onTap: () => _scrollToCategory(index),
                child: Container(
                  height: 55,
                  decoration: BoxDecoration(
                    color: isSelected ? AppColors.surfaceLight : Colors.white,
                    border: isSelected
                        ? Border(
                            left: BorderSide(
                              color: AppColors.deepTeal,
                              width: 3,
                            ),
                          )
                        : null,
                  ),
                  padding: const EdgeInsets.symmetric(horizontal: 4),
                  child: Center(
                    child: SizedBox(
                      width: 84,
                      child: FittedBox(
                        fit: BoxFit.scaleDown,
                        child: Text(
                          sections[index].sidebarLabel,
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            fontFamily: 'Afacad',
                            fontSize: 12,
                            fontWeight:
                                isSelected ? FontWeight.bold : FontWeight.w600,
                            color: isSelected
                                ? AppColors.deepTeal
                                : Colors.black87,
                            height: 1.15,
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              );
            },
          ),
        ),
        Container(width: 1, color: Colors.grey.shade300),
        Expanded(
          child: SingleChildScrollView(
            controller: _scrollController,
            padding: const EdgeInsets.only(
              left: 12,
              right: 12,
              top: 12,
              bottom: 120,
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (_menuVoucherBanners.isNotEmpty) ...[
                  _buildVoucherBanner(),
                  const SizedBox(height: 16),
                ],
                for (var index = 0; index < sections.length; index++)
                  _buildSection(sections[index], index),
              ],
            ),
          ),
        ),
      ],
    );
  }

  Widget _buildMenuLoadingState() {
    final crossAxisCount =
        MediaQuery.orientationOf(context) == Orientation.landscape ? 3 : 2;
    return Row(
      children: [
        Container(
          width: 80,
          color: Colors.white,
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 18),
          child: const Column(
            children: [
              C2ImageSkeleton(
                  height: 14,
                  borderRadius: BorderRadius.all(Radius.circular(7))),
              SizedBox(height: 26),
              C2ImageSkeleton(
                  height: 14,
                  borderRadius: BorderRadius.all(Radius.circular(7))),
              SizedBox(height: 26),
              C2ImageSkeleton(
                  height: 14,
                  borderRadius: BorderRadius.all(Radius.circular(7))),
              SizedBox(height: 26),
              C2ImageSkeleton(
                  height: 14,
                  borderRadius: BorderRadius.all(Radius.circular(7))),
            ],
          ),
        ),
        Container(width: 1, color: AppColors.border),
        Expanded(
          child: GridView.builder(
            padding: const EdgeInsets.all(12),
            itemCount: 6,
            gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
              crossAxisCount: crossAxisCount,
              crossAxisSpacing: 12,
              mainAxisSpacing: 12,
              childAspectRatio: 0.73,
            ),
            itemBuilder: (_, __) => Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(18),
                border: Border.all(color: AppColors.border),
              ),
              child: const Column(
                children: [
                  Expanded(
                    flex: 6,
                    child: C2ImageSkeleton(
                      width: double.infinity,
                      borderRadius: BorderRadius.all(Radius.circular(14)),
                    ),
                  ),
                  SizedBox(height: 14),
                  C2ImageSkeleton(
                    width: double.infinity,
                    height: 15,
                    borderRadius: BorderRadius.all(Radius.circular(8)),
                  ),
                  SizedBox(height: 8),
                  Align(
                    alignment: Alignment.centerLeft,
                    child: C2ImageSkeleton(
                      width: 50,
                      height: 12,
                      borderRadius: BorderRadius.all(Radius.circular(6)),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ],
    );
  }

  HomeBanner? _partnerBannerForSection(_MenuSection section) {
    final explicitBanner = widget.partnerBanner;
    final explicitTarget = explicitBanner?.partnerMenuCategoryCode;
    if (explicitTarget?.toLowerCase() == section.key.toLowerCase()) {
      return explicitBanner;
    }

    for (final banner in _session.homeBanners) {
      final category =
          banner.resolvePartnerMenuCategory(_session.menuCategories);
      if (category?.code.toLowerCase() == section.key.toLowerCase()) {
        return banner;
      }
    }
    return null;
  }

  Widget _buildSection(_MenuSection section, int index) {
    final crossAxisCount =
        MediaQuery.orientationOf(context) == Orientation.landscape ? 3 : 2;
    final partnerBanner = _partnerBannerForSection(section);
    final showsPartnerVisit = partnerBanner != null;
    return Column(
      key: _sectionKeys[index],
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(bottom: 8, top: 4),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  section.title,
                  style: TextStyle(
                    fontFamily: 'Recoleta',
                    fontSize: 16,
                    fontWeight: FontWeight.bold,
                    color: AppColors.deepTeal,
                  ),
                ),
              ),
              if (showsPartnerVisit) const SizedBox(width: 10),
              if (showsPartnerVisit)
                OutlinedButton.icon(
                  onPressed: () => unawaited(
                    PartnerCampaignLauncher.open(context, partnerBanner),
                  ),
                  icon: const Icon(Icons.open_in_new_rounded, size: 13.5),
                  label: const Text('Visit Us'),
                  style: OutlinedButton.styleFrom(
                    foregroundColor: AppColors.deepTeal,
                    backgroundColor:
                        AppColors.secondary.withValues(alpha: 0.12),
                    side: BorderSide(
                      color: AppColors.secondary.withValues(alpha: 0.35),
                      width: 0.8,
                    ),
                    minimumSize: const Size(0, 32),
                    padding:
                        const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                    textStyle: const TextStyle(
                      fontFamily: 'Afacad',
                      fontSize: 13,
                      fontWeight: FontWeight.w700,
                    ),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(20),
                    ),
                  ),
                ),
            ],
          ),
        ),
        GridView.builder(
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          padding: EdgeInsets.zero,
          gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: crossAxisCount,
            crossAxisSpacing: 12,
            mainAxisSpacing: 12,
            childAspectRatio: 0.73,
          ),
          itemCount: section.items.length,
          itemBuilder: (context, itemIndex) {
            final item = section.items[itemIndex];
            final soldOut = item['isSoldOut'] == true;
            return GestureDetector(
              onTap: soldOut
                  ? null
                  : () {
                      InteractiveFillingLoader.show(
                        context,
                        targetPage: _detailPageForItem(item),
                      );
                    },
              child: soldOut
                  ? Stack(
                      children: [
                        Positioned.fill(
                          child: ClipRRect(
                            borderRadius: BorderRadius.circular(18),
                            child: Opacity(
                              opacity: 0.45,
                              child: ColorFiltered(
                                colorFilter: const ColorFilter.matrix(<double>[
                                  0.2126, 0.7152, 0.0722, 0, 0,
                                  0.2126, 0.7152, 0.0722, 0, 0,
                                  0.2126, 0.7152, 0.0722, 0, 0,
                                  0,      0,      0,      1, 0,
                                ]),
                                child: _buildMenuItemCard(item),
                              ),
                            ),
                          ),
                        ),
                        Positioned(
                          top: 10,
                          left: 10,
                          child: Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 8,
                              vertical: 3,
                            ),
                            decoration: BoxDecoration(
                              color: Colors.black87,
                              borderRadius: BorderRadius.circular(999),
                            ),
                            child: const Text(
                              'Out of stock',
                              style: TextStyle(
                                color: Colors.white,
                                fontSize: 11,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                        ),
                      ],
                    )
                  : _buildMenuItemCard(item),
            );
          },
        ),
        const SizedBox(height: 16),
      ],
    );
  }

  Widget _detailPageForItem(Map<String, dynamic> item) {
    final isDrink = item['isDrink'] as bool? ?? false;
    final hasConfiguredOptions =
        (item['modifierGroups'] as List?)?.isNotEmpty ?? false;
    if (isDrink || hasConfiguredOptions) {
      return MontBrogaPage(item: item);
    }
    return SimpleProductDetailPage(item: item);
  }

  Widget _buildMenuItemCard(Map<String, dynamic> item) {
    return Container(
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: AppColors.border),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.03),
            blurRadius: 6,
            offset: const Offset(0, 2),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(10, 10, 10, 6),
              child: Center(
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(12),
                  child: CatalogProductImage(
                    assetPath: item['image'] as String?,
                    imageUrl: item['image_url'] as String?,
                    imageCornerRadius: 12,
                  ),
                ),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(10, 0, 10, 10),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                SizedBox(
                  height: 34,
                  child: Align(
                    alignment: Alignment.centerLeft,
                    child: _ResponsiveMenuItemName(
                      name: item['name']?.toString() ?? 'Item',
                    ),
                  ),
                ),
                const SizedBox(height: 6),
                AnimatedSwitcher(
                  duration: const Duration(milliseconds: 200),
                  child: _showTokenPrice
                      ? TokenPricePair(
                          key: const ValueKey('tokenPrice'),
                          tokenValue: _displayTokenValueForItem(item),
                          asBadge: true,
                        )
                      : RmPriceChip(
                          key: const ValueKey('rmPrice'),
                          price: _rmPriceForItem(item),
                        ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildMessageState({
    required String title,
    required String message,
    Future<void> Function()? onRetry,
  }) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              title,
              style: TextStyle(
                fontFamily: 'Recoleta',
                fontSize: 20,
                fontWeight: FontWeight.bold,
                color: AppColors.deepTeal,
              ),
            ),
            const SizedBox(height: 8),
            Text(
              message,
              textAlign: TextAlign.center,
              style: const TextStyle(
                fontFamily: 'Afacad',
                fontSize: 14.5,
              ),
            ),
            if (onRetry != null) ...[
              const SizedBox(height: 16),
              ElevatedButton(
                onPressed: onRetry,
                child: const Text('Retry'),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _ResponsiveMenuItemName extends StatelessWidget {
  final String name;

  const _ResponsiveMenuItemName({required this.name});

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        const sizes = <double>[14, 13.5, 13, 12.5, 12];
        final words = name.trim().split(RegExp(r'\s+'));

        for (final fontSize in sizes) {
          final style = TextStyle(
            fontFamily: 'Recoleta',
            fontSize: fontSize,
            fontWeight: FontWeight.bold,
            height: 1.12,
          );
          final fullLine = TextPainter(
            text: TextSpan(text: name, style: style),
            textDirection: TextDirection.ltr,
            maxLines: 1,
          )..layout(maxWidth: constraints.maxWidth);

          if (!fullLine.didExceedMaxLines) {
            return Text(
              name,
              maxLines: 1,
              softWrap: false,
              overflow: TextOverflow.ellipsis,
              style: style,
            );
          }

          if (words.length < 2) continue;
          var splitAfter = 0;
          for (var index = 1; index < words.length; index++) {
            final firstLine = words.take(index).join(' ');
            final painter = TextPainter(
              text: TextSpan(text: firstLine, style: style),
              textDirection: TextDirection.ltr,
              maxLines: 1,
            )..layout(maxWidth: constraints.maxWidth);
            if (painter.didExceedMaxLines) break;
            splitAfter = index;
          }

          if (splitAfter > 0) {
            final firstLine = words.take(splitAfter).join(' ');
            final secondLine = words.skip(splitAfter).join(' ');
            return Text(
              '$firstLine\n$secondLine',
              maxLines: 2,
              softWrap: false,
              overflow: TextOverflow.ellipsis,
              style: style,
            );
          }
        }

        return Text(
          name,
          maxLines: 1,
          softWrap: false,
          overflow: TextOverflow.ellipsis,
          style: const TextStyle(
            fontFamily: 'Recoleta',
            fontSize: 12,
            fontWeight: FontWeight.bold,
          ),
        );
      },
    );
  }
}

class _StorePickerOption extends StatefulWidget {
  final String title;
  final String statusLabel;
  final String distanceLabel;
  final String hours;
  final List<OutletDayHours> weeklySchedule;
  final bool isSelected;
  final bool isAvailable;
  final VoidCallback? onTap;

  const _StorePickerOption({
    required this.title,
    required this.statusLabel,
    required this.distanceLabel,
    required this.hours,
    required this.weeklySchedule,
    required this.isSelected,
    required this.isAvailable,
    required this.onTap,
  });

  @override
  State<_StorePickerOption> createState() => _StorePickerOptionState();
}

class _StorePickerOptionState extends State<_StorePickerOption> {
  bool _hoursExpanded = false;

  @override
  Widget build(BuildContext context) {
    final accentColor = widget.isAvailable ? AppColors.primary : Colors.black38;
    final statusColor =
        widget.isAvailable ? const Color(0xFF059669) : Colors.black54;
    final statusBg = widget.isAvailable
        ? const Color(0xFFECFDF5)
        : Colors.black.withValues(alpha: 0.06);

    return Opacity(
      opacity: widget.isAvailable ? 1 : 0.62,
      child: Container(
        decoration: BoxDecoration(
          color: widget.isSelected ? AppColors.surfaceLight : Colors.white,
          borderRadius: BorderRadius.circular(20),
          border: Border.all(
            color: widget.isSelected
                ? AppColors.primary
                : Colors.black.withValues(alpha: 0.10),
            width: widget.isSelected ? 1.6 : 1,
          ),
          boxShadow: [
            BoxShadow(
              color: Colors.black.withValues(alpha: 0.04),
              blurRadius: 12,
              offset: const Offset(0, 4),
            ),
          ],
        ),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(19),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              InkWell(
                onTap: widget.onTap,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 15, 14, 13),
                  child: Row(
                    children: [
                      Container(
                        width: 46,
                        height: 46,
                        decoration: BoxDecoration(
                          color: accentColor.withValues(alpha: 0.12),
                          borderRadius: BorderRadius.circular(14),
                        ),
                        child: Icon(
                          Icons.location_on_rounded,
                          color: accentColor,
                          size: 24,
                        ),
                      ),
                      const SizedBox(width: 14),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              widget.title,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontFamily: 'Afacad',
                                fontSize: 16.5,
                                fontWeight: FontWeight.w700,
                                color: AppColors.brandText,
                              ),
                            ),
                            const SizedBox(height: 5),
                            Wrap(
                              spacing: 8,
                              runSpacing: 4,
                              crossAxisAlignment: WrapCrossAlignment.center,
                              children: [
                                Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 8,
                                    vertical: 3,
                                  ),
                                  decoration: BoxDecoration(
                                    color: statusBg,
                                    borderRadius: BorderRadius.circular(999),
                                  ),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Container(
                                        width: 6,
                                        height: 6,
                                        decoration: BoxDecoration(
                                          color: statusColor,
                                          shape: BoxShape.circle,
                                        ),
                                      ),
                                      const SizedBox(width: 5),
                                      Text(
                                        widget.statusLabel,
                                        style: TextStyle(
                                          fontFamily: 'Afacad',
                                          fontSize: 12,
                                          fontWeight: FontWeight.w700,
                                          color: statusColor,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                                if (widget.distanceLabel.isNotEmpty)
                                  Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Icon(
                                        Icons.near_me_rounded,
                                        size: 13,
                                        color: Colors.black
                                            .withValues(alpha: 0.48),
                                      ),
                                      const SizedBox(width: 3),
                                      Text(
                                        widget.distanceLabel,
                                        style: const TextStyle(
                                          fontFamily: 'Afacad',
                                          fontSize: 12.5,
                                          fontWeight: FontWeight.w600,
                                          color: Colors.black54,
                                        ),
                                      ),
                                    ],
                                  ),
                              ],
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(width: 10),
                      if (widget.isSelected)
                        Icon(
                          Icons.check_circle_rounded,
                          color: AppColors.primary,
                          size: 25,
                        )
                      else if (widget.isAvailable)
                        const Icon(
                          Icons.arrow_forward_ios_rounded,
                          size: 15,
                          color: Colors.black38,
                        )
                      else
                        const Icon(
                          Icons.lock_outline_rounded,
                          size: 20,
                          color: Colors.black38,
                        ),
                    ],
                  ),
                ),
              ),
              Divider(
                height: 1,
                color: widget.isSelected
                    ? AppColors.primary.withValues(alpha: 0.14)
                    : Colors.black.withValues(alpha: 0.06),
              ),
              InkWell(
                onTap: () => setState(() => _hoursExpanded = !_hoursExpanded),
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 10, 14, 10),
                  child: Row(
                    children: [
                      Icon(
                        Icons.schedule_rounded,
                        size: 15,
                        color: Colors.black.withValues(alpha: 0.50),
                      ),
                      const SizedBox(width: 7),
                      Expanded(
                        child: Text(
                          widget.hours,
                          style: const TextStyle(
                            fontFamily: 'Afacad',
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                            color: Colors.black87,
                          ),
                        ),
                      ),
                      Text(
                        _hoursExpanded ? 'Hide' : 'All days',
                        style: TextStyle(
                          fontFamily: 'Afacad',
                          fontSize: 12.5,
                          fontWeight: FontWeight.w700,
                          color: AppColors.primary,
                        ),
                      ),
                      const SizedBox(width: 2),
                      AnimatedRotation(
                        turns: _hoursExpanded ? 0.5 : 0,
                        duration: const Duration(milliseconds: 180),
                        child: Icon(
                          Icons.keyboard_arrow_down_rounded,
                          size: 19,
                          color: AppColors.primary,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              AnimatedSize(
                duration: const Duration(milliseconds: 200),
                curve: Curves.easeOutCubic,
                child: _hoursExpanded
                    ? Container(
                        width: double.infinity,
                        padding: const EdgeInsets.fromLTRB(16, 4, 16, 14),
                        decoration: BoxDecoration(
                          color: Colors.black.withValues(alpha: 0.025),
                        ),
                        child: Column(
                          children: widget.weeklySchedule
                              .map(
                                (day) => Padding(
                                  padding:
                                      const EdgeInsets.symmetric(vertical: 3.5),
                                  child: Row(
                                    children: [
                                      SizedBox(
                                        width: 92,
                                        child: Row(
                                          children: [
                                            Text(
                                              day.dayLabel,
                                              style: TextStyle(
                                                fontFamily: 'Afacad',
                                                fontSize: 13,
                                                fontWeight: day.isToday
                                                    ? FontWeight.w700
                                                    : FontWeight.w500,
                                                color: day.isToday
                                                    ? AppColors.primary
                                                    : Colors.black54,
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                      if (day.isToday) ...[
                                        Container(
                                          margin:
                                              const EdgeInsets.only(right: 8),
                                          padding: const EdgeInsets.symmetric(
                                            horizontal: 6,
                                            vertical: 1.5,
                                          ),
                                          decoration: BoxDecoration(
                                            color: AppColors.primary
                                                .withValues(alpha: 0.12),
                                            borderRadius:
                                                BorderRadius.circular(999),
                                          ),
                                          child: Text(
                                            'Today',
                                            style: TextStyle(
                                              fontFamily: 'Afacad',
                                              fontSize: 10.5,
                                              fontWeight: FontWeight.w700,
                                              color: AppColors.primary,
                                            ),
                                          ),
                                        ),
                                      ],
                                      Expanded(
                                        child: Text(
                                          day.hoursLabel,
                                          textAlign: TextAlign.right,
                                          style: TextStyle(
                                            fontFamily: 'Afacad',
                                            fontSize: 13,
                                            fontWeight: day.isToday
                                                ? FontWeight.w700
                                                : FontWeight.w500,
                                            color: day.isClosed
                                                ? Colors.black38
                                                : day.isToday
                                                    ? AppColors.brandText
                                                    : Colors.black87,
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              )
                              .toList(),
                        ),
                      )
                    : const SizedBox.shrink(),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _DirectionOption extends StatelessWidget {
  final IconData icon;
  final Color iconColor;
  final String title;
  final String subtitle;
  final VoidCallback onTap;

  const _DirectionOption({
    required this.icon,
    required this.iconColor,
    required this.title,
    required this.subtitle,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Material(
      color: const Color(0xFFFAFAF8),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(18),
        side: BorderSide(color: AppColors.border),
      ),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(18),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 15),
          child: Row(
            children: [
              Container(
                width: 46,
                height: 46,
                decoration: BoxDecoration(
                  color: iconColor.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Icon(icon, color: iconColor, size: 25),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      style: TextStyle(
                        fontFamily: 'Afacad',
                        fontSize: 18,
                        fontWeight: FontWeight.w700,
                        color: AppColors.brandText,
                      ),
                    ),
                    Text(
                      subtitle,
                      style: const TextStyle(
                        fontFamily: 'Afacad',
                        fontSize: 14,
                        color: Colors.black54,
                      ),
                    ),
                  ],
                ),
              ),
              const Icon(
                Icons.arrow_forward_ios_rounded,
                size: 15,
                color: Colors.black38,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _MenuSection {
  final String key;
  final String title;
  final String sidebarLabel;
  final int sortOrder;
  final List<Map<String, dynamic>> items;

  const _MenuSection({
    required this.key,
    required this.title,
    required this.sidebarLabel,
    required this.sortOrder,
    required this.items,
  });
}

class _MenuVoucherBanner {
  final String imageSource;
  final RewardVoucher voucher;

  const _MenuVoucherBanner({
    required this.imageSource,
    required this.voucher,
  });

  String get eyebrow => 'YOUR AVAILABLE REWARD';

  String get title {
    final value = voucher.template.displayLabel;
    return value.trim().isEmpty ? 'View reward' : value;
  }

  String get actionLabel => 'View reward';

  factory _MenuVoucherBanner.fromIssuedVoucher(RewardVoucher voucher) {
    return _MenuVoucherBanner(
      imageSource: voucher.template.imageUrl ?? '',
      voucher: voucher,
    );
  }
}

class _MenuSectionBuilder {
  final String key;
  final String title;
  final String sidebarLabel;
  final int sortOrder;
  final List<Map<String, dynamic>> items = [];

  _MenuSectionBuilder({
    required this.key,
    required this.title,
    required this.sidebarLabel,
    required this.sortOrder,
  });
}
