import 'dart:io';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../services/app_session_service.dart';
import '../services/auth_api_service.dart';
import '../services/checkout_api_service.dart';
import '../services/customer_data_service.dart';
import '../services/order_reorder_service.dart';
import '../services/secure_session_service.dart';
import '../utils/app_colors.dart';
import '../utils/app_notification.dart';
import '../utils/global_state.dart';
import '../widgets/custom_bottom_nav.dart';
import '../widgets/floating_checkout_bar.dart';
import '../widgets/order_item_modifiers.dart';
import '../widgets/order_status_banner.dart';
import 'home_page.dart';
import 'menu_page.dart';
import 'order_status_detail_page.dart';
import 'profile_page.dart';
import 'rewards_page.dart';
import '../widgets/app_page_shell.dart';

class OrdersPage extends StatefulWidget {
  final File? initialPickedImage;
  final String? initialPresetPath;
  final int initialAvatarIndex;
  final int initialTabIndex;

  const OrdersPage({
    super.key,
    this.initialPickedImage,
    this.initialPresetPath,
    this.initialAvatarIndex = 0,
    this.initialTabIndex = 0,
  });

  @override
  State<OrdersPage> createState() => _OrdersPageState();
}

class _OrdersPageState extends State<OrdersPage>
    with SingleTickerProviderStateMixin {
  late final TabController _tabController;
  final AppSessionService _session = AppSessionService.instance;
  final ScrollController _activeOrdersScrollController = ScrollController();
  final ScrollController _historyOrdersScrollController = ScrollController();
  bool _isOrdersLoading = true;
  bool _showScrollToTop = false;
  String? _ordersError;
  CustomerOrder? _activeOrder;
  List<CustomerOrder> _orders = const [];
  int _historyDisplayLimit = 10;
  int? _collectingOrderId;

  @override
  void initState() {
    super.initState();
    _tabController = TabController(
      length: 2,
      vsync: this,
      initialIndex: widget.initialTabIndex,
    );
    _activeOrdersScrollController.addListener(_handleOrdersScroll);
    _historyOrdersScrollController.addListener(_handleOrdersScroll);
    _tabController.addListener(_handleTabChanged);
    _session.addListener(_handleSessionChanged);
    globalOrderStatusRawStatus.addListener(_handleGlobalStatusChanged);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _loadOrders();
    });
  }

  void _handleGlobalStatusChanged() {
    if (mounted && _activeOrder != null) {
      if (_activeOrder!.status != globalOrderStatusRawStatus.value) {
        _loadOrders(silent: true);
      }
    } else if (mounted &&
        _activeOrder == null &&
        globalOrderStatusRawStatus.value != null) {
      _loadOrders(silent: true);
    }
  }

  @override
  void dispose() {
    _session.removeListener(_handleSessionChanged);
    globalOrderStatusRawStatus.removeListener(_handleGlobalStatusChanged);
    _activeOrdersScrollController
      ..removeListener(_handleOrdersScroll)
      ..dispose();
    _historyOrdersScrollController
      ..removeListener(_handleOrdersScroll)
      ..dispose();
    _tabController.removeListener(_handleTabChanged);
    _tabController.dispose();
    super.dispose();
  }

  void _handleSessionChanged() {
    // No-op: this page updates from explicit order refreshes only.
  }

  ScrollController get _currentOrdersScrollController =>
      _tabController.index == 0
          ? _activeOrdersScrollController
          : _historyOrdersScrollController;

  void _handleOrdersScroll() {
    final controller = _currentOrdersScrollController;
    final shouldShow = controller.hasClients && controller.offset > 520;
    if (shouldShow != _showScrollToTop && mounted) {
      setState(() => _showScrollToTop = shouldShow);
    }
  }

  void _handleTabChanged() {
    if (!_tabController.indexIsChanging) {
      _handleOrdersScroll();
    }
  }

  Future<void> _scrollToTop() async {
    final controller = _currentOrdersScrollController;
    if (!controller.hasClients) return;
    await controller.animateTo(
      0,
      duration: const Duration(milliseconds: 480),
      curve: Curves.easeOutCubic,
    );
  }

  List<CustomerOrder> get _displayActiveOrders {
    final activeOrders =
        _orders.where((order) => order.isActive).toList(growable: true);
    activeOrders.sort((a, b) {
      final createdComparison = a.createdAt.compareTo(b.createdAt);
      if (createdComparison != 0) {
        return createdComparison;
      }

      return a.id.compareTo(b.id);
    });
    return activeOrders;
  }

  List<CustomerOrder> get _displayHistoryOrders {
    final backendHistoryOrders =
        _orders.where((order) => !order.isActive).toList(growable: true);
    backendHistoryOrders.sort((a, b) => b.id.compareTo(a.id));
    return backendHistoryOrders
        .take(_historyDisplayLimit)
        .toList(growable: false);
  }

  int get _totalHistoryOrderCount {
    return _orders.where((order) => !order.isActive).length;
  }

  bool get _canLoadMoreHistory =>
      _totalHistoryOrderCount > _historyDisplayLimit;

  void _loadOlderHistory() {
    setState(() {
      _historyDisplayLimit = (_historyDisplayLimit + 10).clamp(10, 100);
    });
  }

  Future<void> _loadOrders({
    bool forceSessionReload = false,
    bool silent = false,
  }) async {
    if (silent && _isOrdersLoading) {
      return;
    }

    if (!silent) {
      setState(() {
        _isOrdersLoading = true;
        _ordersError = null;
      });
    }

    try {
      await _session.loadAuthenticatedState(force: forceSessionReload);
      final accessToken =
          await SecureSessionService.instance.getValidAccessToken();
      if (accessToken == null || accessToken.isEmpty) {
        throw ApiException(
          'Missing access token.',
          code: 'missing_access_token',
        );
      }

      final snapshot = await CustomerDataService.instance.getOrders(
        accessToken: accessToken,
        limit: 100,
      );

      _session.syncBackendOrderState(
        snapshot.orders.where((order) => order.isActive).toList(),
      );
      if (!mounted) return;
      setState(() {
        _activeOrder = snapshot.activeOrder;
        _orders = snapshot.orders;
        _historyDisplayLimit = 10;
        _isOrdersLoading = false;
      });
    } on ApiException catch (error) {
      if (!mounted) return;
      if (!silent) {
        setState(() {
          _ordersError = _friendlyMessage(error);
        });
      }
    } catch (_) {
      if (!mounted) return;
      if (!silent) {
        setState(() {
          _ordersError = 'Unable to load orders right now.';
        });
      }
    } finally {
      if (mounted && !silent) {
        setState(() {
          _isOrdersLoading = false;
        });
      }
    }
  }

  String _friendlyMessage(ApiException error) {
    switch (error.code) {
      case 'missing_access_token':
      case 'missing_bearer_token':
      case 'invalid_access_token':
      case 'session_not_found':
      case 'session_version_mismatch':
      case 'user_not_active':
        return 'Your session has expired. Please log in again.';
      default:
        return friendlyCustomerErrorMessage(
          error,
          fallback: 'Unable to load your orders right now.',
        );
    }
  }

  void _onBottomNavTapped(int index) {
    if (index == 2) return;

    Widget target;
    switch (index) {
      case 0:
        target = HomePage(
          initialPickedImage: widget.initialPickedImage,
          initialPresetPath: widget.initialPresetPath,
          initialAvatarIndex: widget.initialAvatarIndex,
        );
        break;
      case 1:
        target = const MenuPage();
        break;
      case 3:
        target = RewardsPage(
          initialPickedImage: widget.initialPickedImage,
          initialPresetPath: widget.initialPresetPath,
          initialAvatarIndex: widget.initialAvatarIndex,
        );
        break;
      case 4:
        target = ProfilePage(
          initialPickedImage: widget.initialPickedImage,
          initialPresetPath: widget.initialPresetPath,
          initialAvatarIndex: widget.initialAvatarIndex,
        );
        break;
      default:
        return;
    }

    CustomBottomNav.switchTab(context, target);
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: true,
      child: AppPageShell(
        title: 'MY ORDER',
        onBack: () {},
        showBackButton: false,
        scrollable: false,
        backgroundColor: Colors.white,
        extendBody: true,
        bodyPadding: EdgeInsets.zero,
        bottomNavigationBar: CustomBottomNav(
          selectedIndex: 2,
          onItemTapped: _onBottomNavTapped,
        ),
        overlay: Stack(
          fit: StackFit.expand,
          children: [
            AnimatedBuilder(
              animation: Listenable.merge([
                globalOrderStatusVisible,
                globalActiveOrders,
                globalOrderStatusRawStatus,
              ]),
              builder: (context, _) {
                final hasOrderBanner = OrderStatusBanner.isShowing;
                final padBottom = FloatingCheckoutBar.safeBottomInset(context);
                final scrollToTopBottom =
                    (hasOrderBanner ? 184.0 : 90.0) + 3.0 + padBottom;
                return AnimatedPositioned(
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
                            key: const ValueKey('orders_scroll_to_top'),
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
                );
              },
            ),
            FloatingCheckoutBar(hasSideButton: _showScrollToTop),
            OrderStatusBanner(
              bottomOffset: 90 + FloatingCheckoutBar.safeBottomInset(context),
            ),
          ],
        ),
        child: Column(
          children: [
            Container(
              alignment: Alignment.centerLeft,
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: TabBar(
                controller: _tabController,
                isScrollable: true,
                tabAlignment: TabAlignment.start,
                dividerColor: Colors.transparent,
                indicatorColor: AppColors.deepTeal,
                labelColor: AppColors.deepTeal,
                unselectedLabelColor: Colors.grey.shade500,
                indicatorSize: TabBarIndicatorSize.label,
                labelStyle: const TextStyle(
                  fontFamily: 'Afacad',
                  fontWeight: FontWeight.bold,
                  fontSize: 18,
                ),
                tabs: const [
                  Tab(text: 'Active Orders'),
                  Tab(text: 'Order History'),
                ],
              ),
            ),
            Expanded(
              child: TabBarView(
                controller: _tabController,
                physics: const NeverScrollableScrollPhysics(),
                children: [
                  _buildActiveOrdersTab(),
                  _buildOrderHistoryTab(),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildActiveOrdersTab() {
    if (_isOrdersLoading) {
      return _buildLoadingState('Loading your latest order...');
    }

    if (_ordersError != null) {
      return _buildMessageState(
        title: 'Unable to load orders',
        message: _ordersError!,
        actionLabel: 'Try Again',
        onPressed: () => _loadOrders(forceSessionReload: true),
      );
    }

    final activeOrders = _displayActiveOrders;
    if (activeOrders.isNotEmpty) {
      final bottomInset = MediaQuery.paddingOf(context).bottom;
      return ListView(
        controller: _activeOrdersScrollController,
        padding: EdgeInsets.only(
          left: 16,
          right: 16,
          top: 20,
          bottom: 190 + bottomInset,
        ),
        children: [
          Text(
            '${activeOrders.length} active order${activeOrders.length == 1 ? '' : 's'}',
            style: TextStyle(
              fontFamily: 'Afacad',
              fontSize: 15,
              fontWeight: FontWeight.bold,
              color: AppColors.deepTeal,
            ),
          ),
          const SizedBox(height: 12),
          for (var i = 0; i < activeOrders.length; i++) ...[
            if (i > 0) const SizedBox(height: 12),
            _buildOrderCard(activeOrders[i], isActive: true),
          ],
        ],
      );
    }

    return _buildMessageState(
      title: 'No active order right now',
      message: 'Your active order will appear here when you place one.',
    );
  }

  Widget _buildOrderHistoryTab() {
    if (_isOrdersLoading) {
      return _buildLoadingState('Loading your order history...');
    }

    if (_ordersError != null) {
      return _buildMessageState(
        title: 'Unable to load history',
        message: _ordersError!,
        actionLabel: 'Try Again',
        onPressed: () => _loadOrders(forceSessionReload: true),
      );
    }

    final historyOrders = _displayHistoryOrders;
    if (historyOrders.isNotEmpty) {
      final bottomInset = MediaQuery.paddingOf(context).bottom;
      return ListView(
        controller: _historyOrdersScrollController,
        padding: EdgeInsets.only(
          left: 16,
          right: 16,
          top: 20,
          bottom: 190 + bottomInset,
        ),
        children: [
          for (var i = 0; i < historyOrders.length; i++) ...[
            if (i > 0) const SizedBox(height: 12),
            _buildOrderCard(historyOrders[i]),
          ],
          if (_canLoadMoreHistory) ...[
            const SizedBox(height: 12),
            TextButton(
              onPressed: _loadOlderHistory,
              child: Text(
                'Load older orders (${_totalHistoryOrderCount - historyOrders.length} more)',
                style: TextStyle(
                  fontFamily: 'Afacad',
                  fontWeight: FontWeight.bold,
                  color: AppColors.deepTeal,
                ),
              ),
            ),
          ],
        ],
      );
    }

    return _buildMessageState(
      title: 'No order history available yet',
      message:
          'Past orders will appear here after you complete your first order.',
    );
  }

  Widget _buildOrderCard(CustomerOrder order, {bool isActive = false}) {
    final createdAt = _displayCreatedAt(order, isActive: isActive);
    final createdLabel = DateFormat('dd MMM yyyy, h:mm a').format(createdAt);
    final pickupAt = _displayPickupAt(order, isActive: isActive);
    final pickupLabel = DateFormat('dd MMM yyyy, h:mm a').format(pickupAt);
    final orderNumber =
        order.dailyOrderNumber > 0 ? order.dailyOrderNumber : order.id;
    final orderTitle = 'Order #$orderNumber';
    final showCollectedAction = isActive && order.status == 'ready_for_pickup';
    final progressValue = _progressForStatus(order.status);
    final progressLabel = _formatStatus(order.status);
    final progressColor = _progressColor(order.status);

    return Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppColors.border, width: 1),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.03),
            blurRadius: 8,
            offset: const Offset(0, 2),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      orderTitle,
                      style: TextStyle(
                        fontFamily: 'Recoleta',
                        fontSize: 17,
                        fontWeight: FontWeight.bold,
                        color: AppColors.deepTeal,
                      ),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      order.store.name,
                      style: const TextStyle(
                        fontFamily: 'Afacad',
                        fontSize: 13.5,
                        color: Colors.black87,
                      ),
                    ),
                  ],
                ),
              ),
              Container(
                padding:
                    const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                decoration: BoxDecoration(
                  color: isActive
                      ? AppColors.deepTeal.withValues(alpha: 0.10)
                      : AppColors.surfaceLight,
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  _formatStatus(order.status),
                  style: TextStyle(
                    fontFamily: 'Afacad',
                    fontSize: 14,
                    fontWeight: FontWeight.bold,
                    color: AppColors.deepTeal,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),
          Text(
            'Order Ref: ${order.orderRef}',
            style: const TextStyle(
              fontFamily: 'Afacad',
              fontSize: 16,
              color: Colors.black54,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            'Created: $createdLabel',
            style: const TextStyle(
              fontFamily: 'Afacad',
              fontSize: 16,
              color: Colors.black54,
            ),
          ),
          const SizedBox(height: 4),
          if (!isActive)
            Text(
              'Pickup: $pickupLabel',
              style: const TextStyle(
                fontFamily: 'Afacad',
                fontSize: 16,
                color: Colors.black54,
              ),
            ),
          const SizedBox(height: 12),
          const Divider(height: 1),
          const SizedBox(height: 12),
          Text(
            '${order.itemCount} item(s)',
            style: TextStyle(
              fontFamily: 'Afacad',
              fontSize: 16,
              fontWeight: FontWeight.bold,
              color: AppColors.deepTeal,
            ),
          ),
          const SizedBox(height: 8),
          ...order.items.take(3).map((item) {
            return Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    item.lineType == 'promotional_addon'
                        ? '🎁 Promotional gift: ${item.name}'
                        : '${item.quantity}x ${item.name}',
                    style: const TextStyle(
                      fontFamily: 'Afacad',
                      fontSize: 16,
                      fontWeight: FontWeight.w600,
                      color: Colors.black87,
                    ),
                  ),
                  OrderItemModifiersView(
                    modifiers: item.modifiers,
                    compact: true,
                  ),
                ],
              ),
            );
          }),
          if (order.items.length > 3)
            Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: Text(
                '+ ${order.items.length - 3} more item(s)',
                style: const TextStyle(
                  fontFamily: 'Afacad',
                  fontSize: 13.5,
                  color: Colors.black54,
                ),
              ),
            ),
          const SizedBox(height: 12),
          if (isActive) ...[
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  'Progress',
                  style: TextStyle(
                    fontFamily: 'Afacad',
                    fontSize: 14,
                    fontWeight: FontWeight.bold,
                    color: AppColors.deepTeal,
                  ),
                ),
                Text(
                  progressLabel,
                  style: TextStyle(
                    fontFamily: 'Afacad',
                    fontSize: 14,
                    fontWeight: FontWeight.bold,
                    color: progressColor,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 6),
            ClipRRect(
              borderRadius: BorderRadius.circular(999),
              child: LinearProgressIndicator(
                value: progressValue,
                minHeight: 8,
                backgroundColor: Colors.grey.shade200,
                valueColor: AlwaysStoppedAnimation<Color>(progressColor),
              ),
            ),
            const SizedBox(height: 12),
          ],
          if (isActive)
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  order.paymentMode == 'token'
                      ? '${order.tokenAmountCharged} tokens'
                      : 'RM ${order.finalTotalRm}',
                  style: TextStyle(
                    fontFamily: 'Recoleta',
                    fontSize: 16,
                    fontWeight: FontWeight.bold,
                    color: AppColors.gold,
                  ),
                ),
                if (order.paymentMode == 'token')
                  Text(
                    'RM ${order.finalTotalRm}',
                    style: const TextStyle(
                      fontFamily: 'Afacad',
                      fontSize: 13.5,
                      color: Colors.black54,
                    ),
                  ),
              ],
            )
          else
            Row(
              children: [
                const Spacer(),
                Text(
                  '${order.tokenAmountCharged} tokens',
                  style: TextStyle(
                    fontFamily: 'Recoleta',
                    fontSize: 16,
                    fontWeight: FontWeight.bold,
                    color: AppColors.gold,
                  ),
                ),
              ],
            ),
          if (isActive) ...[
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              child: ElevatedButton(
                onPressed: () => _openOrderStatus(order),
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppColors.deepTeal,
                  padding: const EdgeInsets.symmetric(vertical: 14),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(14),
                  ),
                ),
                child: const Text(
                  'Manage Order',
                  style: TextStyle(
                    fontFamily: 'Recoleta',
                    fontWeight: FontWeight.bold,
                    color: Colors.white,
                  ),
                ),
              ),
            ),
          ],
          if (showCollectedAction) ...[
            const SizedBox(height: 10),
            SizedBox(
              width: double.infinity,
              child: OutlinedButton(
                onPressed: _collectingOrderId == order.id
                    ? null
                    : () => _confirmCollectOrder(order),
                style: OutlinedButton.styleFrom(
                  side: BorderSide(color: AppColors.deepTeal, width: 1.5),
                  padding: const EdgeInsets.symmetric(vertical: 14),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(14),
                  ),
                  backgroundColor: AppColors.deepTeal.withValues(alpha: 0.06),
                ),
                child: Text(
                  'Collected',
                  style: TextStyle(
                    fontFamily: 'Recoleta',
                    fontWeight: FontWeight.bold,
                    color: AppColors.deepTeal,
                  ),
                ),
              ),
            ),
          ] else if (!isActive) ...[
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              child: ElevatedButton(
                onPressed: () => _reorderOrder(order),
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppColors.deepTeal,
                  padding: const EdgeInsets.symmetric(vertical: 14),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(14),
                  ),
                ),
                child: const Text(
                  'Reorder',
                  style: TextStyle(
                    fontFamily: 'Recoleta',
                    fontWeight: FontWeight.bold,
                    color: Colors.white,
                  ),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }

  DateTime _displayCreatedAt(CustomerOrder order, {required bool isActive}) {
    if (isActive) {
      return order.createdAt;
    }

    if (order.createdAt.isAfter(order.pickupSlotAt)) {
      return order.createdAt.subtract(const Duration(hours: 8));
    }

    return order.createdAt;
  }

  DateTime _displayPickupAt(CustomerOrder order, {required bool isActive}) {
    if (isActive) {
      return order.pickupSlotAt;
    }

    return order.collectedAt ?? order.pickupSlotAt;
  }

  Future<void> _reorderOrder(CustomerOrder order) async {
    await OrderReorderService.instance.reorderOrder(context, order);
  }

  Future<void> _openOrderStatus(CustomerOrder order) async {
    final result = await Navigator.of(context).push<CustomerOrder>(
      MaterialPageRoute(
        builder: (_) => OrderStatusDetailPage(order: order),
      ),
    );
    if (!mounted) return;
    if (result != null || order.isActive) {
      await _loadOrders(forceSessionReload: true, silent: true);
    }
  }

  Future<void> _confirmCollectOrder(CustomerOrder order) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
        title: Text(
          'Confirm pickup?',
          style: TextStyle(
            fontFamily: 'Recoleta',
            fontWeight: FontWeight.bold,
            color: AppColors.deepTeal,
          ),
        ),
        content: const Text(
          'Only mark this order as collected after you have received it from the counter.',
          style: TextStyle(fontFamily: 'Afacad', height: 1.35),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: Text(
              'Cancel',
              style: TextStyle(
                fontFamily: 'Afacad',
                color: AppColors.deepTeal,
              ),
            ),
          ),
          ElevatedButton(
            onPressed: () => Navigator.of(context).pop(true),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.deepTeal,
              foregroundColor: Colors.white,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(12),
              ),
            ),
            child: const Text(
              'I have collected it',
              style: TextStyle(fontFamily: 'Afacad'),
            ),
          ),
        ],
      ),
    );

    if (confirmed == true) {
      await _collectOrder(order);
    }
  }

  Future<void> _collectOrder(CustomerOrder order) async {
    if (_collectingOrderId == order.id) return;

    setState(() => _collectingOrderId = order.id);
    try {
      final accessToken =
          await SecureSessionService.instance.getValidAccessToken();
      if (accessToken == null || accessToken.isEmpty) {
        throw ApiException(
          'Missing access token.',
          code: 'missing_access_token',
        );
      }

      await CheckoutApiService.instance.collectOrder(
        accessToken: accessToken,
        orderId: order.id,
      );

      if (!mounted) return;
      await _loadOrders(forceSessionReload: true, silent: true);
    } on ApiException catch (error) {
      if (!mounted) return;
      AppNotification.showError(context, _friendlyMessage(error));
    } catch (_) {
      if (!mounted) return;
      AppNotification.showError(
        context,
        'Unable to mark the order as collected right now.',
      );
    } finally {
      if (mounted) {
        setState(() => _collectingOrderId = null);
      }
    }
  }

  String _formatStatus(String status) {
    switch (status) {
      case 'ready_for_pickup':
        return 'Ready For Pickup';
      case 'pending_payment':
        return 'Pending Payment';
      case 'payment_failed':
        return 'Payment Failed';
      default:
        return status
            .split('_')
            .map((part) => part.isEmpty
                ? part
                : '${part[0].toUpperCase()}${part.substring(1)}')
            .join(' ');
    }
  }

  double _progressForStatus(String status) {
    switch (status) {
      case 'pending_payment':
        return 0.20;
      case 'paid':
        return 0.40;
      case 'accepted':
        return 0.60;
      case 'preparing':
        return 0.78;
      case 'ready_for_pickup':
      case 'collected':
        return 1.0;
      default:
        return 0.10;
    }
  }

  Color _progressColor(String status) {
    switch (status) {
      case 'ready_for_pickup':
      case 'collected':
        return AppColors.gold;
      default:
        return AppColors.deepTeal;
    }
  }

  Widget _buildLoadingState(String label) {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          CircularProgressIndicator(color: AppColors.deepTeal),
          const SizedBox(height: 16),
          Text(
            label,
            style: TextStyle(
              fontFamily: 'Afacad',
              fontSize: 16,
              color: AppColors.deepTeal,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildMessageState({
    required String title,
    required String message,
    String? actionLabel,
    VoidCallback? onPressed,
  }) {
    return ListView(
      padding: const EdgeInsets.only(left: 16, right: 16, top: 20, bottom: 120),
      children: [
        Container(
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: AppColors.border, width: 1),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: 0.03),
                blurRadius: 8,
                offset: const Offset(0, 2),
              ),
            ],
          ),
          child: Column(
            children: [
              Icon(
                Icons.receipt_long_outlined,
                size: 42,
                color: AppColors.deepTeal,
              ),
              const SizedBox(height: 14),
              Text(
                title,
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontFamily: 'Recoleta',
                  fontSize: 24,
                  fontWeight: FontWeight.bold,
                  color: AppColors.deepTeal,
                ),
              ),
              const SizedBox(height: 10),
              Text(
                message,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontFamily: 'Afacad',
                  fontSize: 17,
                  color: Colors.black54,
                  height: 1.35,
                ),
              ),
              if (actionLabel != null && onPressed != null) ...[
                const SizedBox(height: 18),
                SizedBox(
                  width: double.infinity,
                  child: ElevatedButton(
                    onPressed: onPressed,
                    style: ElevatedButton.styleFrom(
                      backgroundColor: AppColors.deepTeal,
                      padding: const EdgeInsets.symmetric(vertical: 16),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(14),
                      ),
                    ),
                    child: Text(
                      actionLabel,
                      style: const TextStyle(
                        fontFamily: 'Recoleta',
                        fontWeight: FontWeight.bold,
                        color: Colors.white,
                      ),
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
      ],
    );
  }
}
