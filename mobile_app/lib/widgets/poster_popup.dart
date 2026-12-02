import 'dart:ui' as dart_ui;
import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../services/catalog_api_service.dart';
import '../services/marketing_poster_service.dart';
import '../utils/app_colors.dart';
import 'catalog_product_image.dart';

class PosterPopup extends StatefulWidget {
  final HomeBanner? banner;
  final VoidCallback? onClose;
  final VoidCallback? onTap;

  const PosterPopup({super.key, this.banner, this.onClose, this.onTap});

  @override
  State<PosterPopup> createState() => _PosterPopupState();
}

class _PosterPopupState extends State<PosterPopup>
    with SingleTickerProviderStateMixin {
  late AnimationController _animationController;
  late Animation<double> _scaleAnimation;
  late Animation<double> _fadeAnimation;
  bool _dontShowAgain = false;
  Future<void> _pendingPreferenceSave = Future.value();

  String get _dismissPreferenceKey {
    final code = (widget.banner?.code ?? '').trim();
    if (code.isEmpty) {
      return 'hide_menu_ad_popup_expiry';
    }
    return 'hide_menu_ad_popup_expiry_$code';
  }

  @override
  void initState() {
    super.initState();
    _animationController = AnimationController(
      duration: const Duration(milliseconds: 400),
      vsync: this,
    );

    _scaleAnimation = Tween<double>(begin: 0.8, end: 1.0).animate(
      CurvedAnimation(parent: _animationController, curve: Curves.easeOutCubic),
    );

    _fadeAnimation = Tween<double>(begin: 0.0, end: 1.0).animate(
      CurvedAnimation(parent: _animationController, curve: Curves.easeOut),
    );

    _animationController.forward();
  }

  Future<void> _saveDontShowAgainState(bool value) async {
    final prefs = await SharedPreferences.getInstance();
    if (value) {
      final expiry = DateTime.now().add(const Duration(days: 30));
      await prefs.setString(_dismissPreferenceKey, expiry.toIso8601String());
    } else {
      await prefs.remove(_dismissPreferenceKey);
    }
  }

  @override
  void dispose() {
    _animationController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final banner = widget.banner;

    return AnimatedBuilder(
      animation: _animationController,
      builder: (context, child) {
        return Material(
          color: Colors.transparent,
          child: Stack(
            children: [
              // Dark overlay — fades only, no scale
              Positioned.fill(
                child: FadeTransition(
                  opacity: _fadeAnimation,
                  child: GestureDetector(
                    onTap: _closePopup,
                    child: BackdropFilter(
                      filter: dart_ui.ImageFilter.blur(sigmaX: 5, sigmaY: 5),
                      child: Container(
                        color: Colors.black.withValues(alpha: 0.25),
                      ),
                    ),
                  ),
                ),
              ),
              // Card — fades + scales
              Center(
                child: FadeTransition(
                  opacity: _fadeAnimation,
                  child: ScaleTransition(
                    scale: _scaleAnimation,
                    child: Container(
                      width: MediaQuery.of(context).size.width * 0.85,
                      constraints: const BoxConstraints(maxWidth: 420),
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(24),
                        boxShadow: [
                          BoxShadow(
                            color: Colors.black.withValues(alpha: 0.3),
                            blurRadius: 30,
                            offset: const Offset(0, 10),
                          ),
                        ],
                      ),
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(24),
                        child: Stack(
                          children: [
                            AspectRatio(
                              aspectRatio: 4 / 5,
                              child: Stack(
                                fit: StackFit.expand,
                                children: [
                                  GestureDetector(
                                    behavior: HitTestBehavior.opaque,
                                    onTap: widget.onTap == null
                                        ? null
                                        : () => _closePopup(
                                            afterClose: widget.onTap),
                                    child: _buildPosterImage(banner),
                                  ),
                                  Positioned(
                                    left: 14,
                                    bottom: 14,
                                    child: GestureDetector(
                                      behavior: HitTestBehavior.opaque,
                                      onTap: () {
                                        final newVal = !_dontShowAgain;
                                        setState(() {
                                          _dontShowAgain = newVal;
                                        });
                                        _pendingPreferenceSave =
                                            _pendingPreferenceSave.then((_) =>
                                                _saveDontShowAgainState(
                                                    newVal));
                                      },
                                      child: AnimatedContainer(
                                        duration:
                                            const Duration(milliseconds: 180),
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 12,
                                          vertical: 9,
                                        ),
                                        decoration: BoxDecoration(
                                          color: Colors.black.withValues(
                                            alpha: 0.42,
                                          ),
                                          borderRadius:
                                              BorderRadius.circular(999),
                                          border: Border.all(
                                            color: Colors.white.withValues(
                                              alpha: 0.18,
                                            ),
                                          ),
                                        ),
                                        child: Row(
                                          mainAxisSize: MainAxisSize.min,
                                          children: [
                                            AnimatedContainer(
                                              duration: const Duration(
                                                milliseconds: 180,
                                              ),
                                              width: 18,
                                              height: 18,
                                              decoration: BoxDecoration(
                                                color: _dontShowAgain
                                                    ? AppColors.deepTeal
                                                    : Colors.transparent,
                                                borderRadius:
                                                    BorderRadius.circular(5),
                                                border: Border.all(
                                                  color: Colors.white,
                                                  width: 1.5,
                                                ),
                                              ),
                                              child: _dontShowAgain
                                                  ? const Icon(
                                                      Icons.check,
                                                      size: 12,
                                                      color: Colors.white,
                                                    )
                                                  : null,
                                            ),
                                            const SizedBox(width: 8),
                                            const Text(
                                              'Hide',
                                              style: TextStyle(
                                                fontFamily: 'Afacad',
                                                fontSize: 14,
                                                fontWeight: FontWeight.w700,
                                                color: Colors.white,
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                            Positioned(
                              top: 12,
                              right: 12,
                              child: GestureDetector(
                                onTap: _closePopup,
                                child: Container(
                                  width: 36,
                                  height: 36,
                                  decoration: BoxDecoration(
                                    color: AppColors.deepTeal
                                        .withValues(alpha: 0.85),
                                    shape: BoxShape.circle,
                                    boxShadow: [
                                      BoxShadow(
                                        color: Colors.black
                                            .withValues(alpha: 0.25),
                                        blurRadius: 8,
                                        offset: const Offset(0, 2),
                                      ),
                                    ],
                                  ),
                                  child: const Icon(
                                    Icons.close,
                                    color: Colors.white,
                                    size: 18,
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildPosterImage(HomeBanner? banner) {
    final resolvedSource = resolveCatalogImageSource(banner?.imageSource);
    if (resolvedSource == null) {
      return Container(
        color: const Color(0xFFF3F4F6),
        alignment: Alignment.center,
        child: const Text(
          'Poster unavailable',
          style: TextStyle(
            fontFamily: 'Afacad',
            fontSize: 16,
            fontWeight: FontWeight.w700,
            color: Color(0xFF6B7280),
          ),
        ),
      );
    }

    if (isSecureRemoteImageSource(resolvedSource)) {
      return CachedNetworkImage(
        imageUrl: resolvedSource,
        width: double.infinity,
        fit: BoxFit.cover,
        maxWidthDiskCache: 1600,
        memCacheWidth: 1200,
        fadeInDuration: const Duration(milliseconds: 120),
        placeholder: (_, __) => const C2ImageSkeleton(),
        errorWidget: (_, __, ___) => _buildPosterFallback(),
      );
    }

    return Image.asset(
      resolvedSource,
      width: double.infinity,
      fit: BoxFit.cover,
      errorBuilder: (context, error, stackTrace) => _buildPosterFallback(),
    );
  }

  Widget _buildPosterFallback() {
    return Container(
      color: const Color(0xFFF3F4F6),
      alignment: Alignment.center,
      child: Image.asset(
        'assets/images/c2_logo.png',
        width: 84,
        height: 84,
        fit: BoxFit.contain,
      ),
    );
  }

  Future<void> _closePopup({VoidCallback? afterClose}) async {
    try {
      await Future.wait(
          [_animationController.reverse(), _pendingPreferenceSave]);
    } catch (_) {
      // Storage errors must not trap the customer in the popup.
    }
    if (mounted) {
      Navigator.of(context).pop();
      widget.onClose?.call();
      afterClose?.call();
    }
  }
}

Future<bool> _waitUntilOwningRouteIsCurrent(BuildContext context) async {
  while (true) {
    if (!context.mounted) return false;
    final route = ModalRoute.of(context);
    if (route == null || route.isCurrent) return true;
    await Future<void>.delayed(const Duration(milliseconds: 100));
  }
}

// Marketing posters are deliberately lower priority than an existing dialog.
// Waiting for the owning page route prevents a poster from covering a payment
// maintenance notice, tutorial, or another decision that requires user input.
Future<void> showPosterPopup(BuildContext context,
    {HomeBanner? banner, VoidCallback? onClose, VoidCallback? onTap}) async {
  if (banner == null) {
    onClose?.call();
    return;
  }

  if (banner.bannerType == 'voucher' &&
      await MarketingPosterService.wasVoucherApplied(
          banner.targetValue ?? '')) {
    onClose?.call();
    return;
  }

  final prefs = await SharedPreferences.getInstance();
  final code = banner.code.trim();
  final dismissKey = code.isEmpty
      ? 'hide_menu_ad_popup_expiry'
      : 'hide_menu_ad_popup_expiry_$code';
  final expiryString = prefs.getString(dismissKey);
  if (expiryString != null) {
    final expiryDate = DateTime.tryParse(expiryString);
    if (expiryDate != null && DateTime.now().isBefore(expiryDate)) {
      onClose?.call();
      return;
    }
  }

  if (!context.mounted) return;
  final routeIsReady = await _waitUntilOwningRouteIsCurrent(context);
  if (!routeIsReady) return;
  if (!context.mounted) return;

  // Another popup can have saved a dismissal while this one was waiting.
  final latestExpiry = DateTime.tryParse(prefs.getString(dismissKey) ?? '');
  if (latestExpiry != null && DateTime.now().isBefore(latestExpiry)) {
    onClose?.call();
    return;
  }

  await showDialog<void>(
    context: context,
    barrierDismissible: false,
    barrierColor: Colors.transparent,
    useSafeArea: false,
    builder: (context) => PosterPopup(
      banner: banner,
      onClose: onClose,
      onTap: onTap,
    ),
  );
}
