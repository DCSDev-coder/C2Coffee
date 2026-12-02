import 'package:shared_preferences/shared_preferences.dart';

import 'app_session_service.dart';

class MarketingPosterService {
  MarketingPosterService._();

  static const _appliedVoucherPrefix = 'marketing_poster_voucher_applied_';

  static String _key(String value) =>
      '$_appliedVoucherPrefix${AppSessionService.instance.user?.id ?? 'anonymous'}_${value.trim().toLowerCase()}';

  static Future<void> markVoucherApplied(String voucherCode) async {
    final normalized = voucherCode.trim();
    if (normalized.isEmpty) return;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_key(normalized), true);
  }

  static Future<bool> wasVoucherApplied(String voucherCode) async {
    final normalized = voucherCode.trim();
    if (normalized.isEmpty) return false;
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_key(normalized)) == true;
  }
}
