import 'dart:math' as math;

import 'package:flutter/foundation.dart';

class CartModifier {
  final int? optionGroupId;
  final int? optionGroupOptionId;
  final String groupName;
  final String optionName;
  final double priceDeltaRm;
  final int tokenPriceDelta;

  const CartModifier({
    this.optionGroupId,
    this.optionGroupOptionId,
    required this.groupName,
    required this.optionName,
    this.priceDeltaRm = 0,
    this.tokenPriceDelta = 0,
  });

  Map<String, dynamic> toApi() {
    return {
      'group_name': groupName,
      'option_name': optionName,
      'price_delta_rm': priceDeltaRm.toStringAsFixed(2),
      'token_price_delta': tokenPriceDelta,
      if (optionGroupOptionId != null) 'option_group_option_id': optionGroupOptionId,
      if (optionGroupId != null) 'option_group_id': optionGroupId,
    };
  }
}

class CartItem {
  final String id;
  final int menuItemId;
  final String menuItemCode;
  final String name;
  final String? categoryCode;
  final String? categoryName;
  final String? subcategoryCode;
  final String? subcategoryName;
  final String? productKindCode;
  final String? productKindName;
  final String? imageAssetPath;
  final String? imageUrl;
  final double basePriceRm;
  final int tokenPrice;
  final int? scheduledPriceId;
  final String? scheduledPriceName;
  final int quantity;
  final String? remarks;
  final String? displayDetails;
  final List<CartModifier> modifiers;

  const CartItem({
    required this.id,
    required this.menuItemId,
    required this.menuItemCode,
    required this.name,
    this.categoryCode,
    this.categoryName,
    this.subcategoryCode,
    this.subcategoryName,
    this.productKindCode,
    this.productKindName,
    required this.basePriceRm,
    required this.tokenPrice,
    this.scheduledPriceId,
    this.scheduledPriceName,
    required this.quantity,
    this.imageAssetPath,
    this.imageUrl,
    this.remarks,
    this.displayDetails,
    this.modifiers = const [],
  });

  double get modifierTotalRm =>
      modifiers.fold(0, (sum, modifier) => sum + modifier.priceDeltaRm);

  int get modifierTotalTokens =>
      modifiers.fold(0, (sum, modifier) => sum + modifier.tokenPriceDelta);

  double get unitTotalRm => basePriceRm + modifierTotalRm;

  // A token deduction can make an item free, never a negative-priced credit.
  int get unitTotalTokens => math.max(0, tokenPrice + modifierTotalTokens);

  double get lineTotalRm => unitTotalRm * quantity;

  int get lineTotalTokens => unitTotalTokens * quantity;

  bool matchesMergeKey(CartItem other) {
    return menuItemId == other.menuItemId &&
        menuItemCode == other.menuItemCode &&
        name == other.name &&
        categoryCode == other.categoryCode &&
        categoryName == other.categoryName &&
        subcategoryCode == other.subcategoryCode &&
        subcategoryName == other.subcategoryName &&
        productKindCode == other.productKindCode &&
        productKindName == other.productKindName &&
        basePriceRm == other.basePriceRm &&
        tokenPrice == other.tokenPrice &&
        scheduledPriceId == other.scheduledPriceId &&
        scheduledPriceName == other.scheduledPriceName &&
        remarks == other.remarks &&
        displayDetails == other.displayDetails &&
        _sameModifiers(modifiers, other.modifiers);
  }

  static bool _sameModifiers(
    List<CartModifier> left,
    List<CartModifier> right,
  ) {
    if (left.length != right.length) return false;
    for (var i = 0; i < left.length; i++) {
      final a = left[i];
      final b = right[i];
      if (a.groupName != b.groupName ||
          a.optionGroupId != b.optionGroupId ||
          a.optionGroupOptionId != b.optionGroupOptionId ||
          a.optionName != b.optionName ||
          a.priceDeltaRm != b.priceDeltaRm ||
          a.tokenPriceDelta != b.tokenPriceDelta) {
        return false;
      }
    }
    return true;
  }

  CartItem copyWith({
    int? quantity,
    double? basePriceRm,
    int? tokenPrice,
    int? scheduledPriceId,
    String? scheduledPriceName,
    bool clearScheduledPrice = false,
    String? remarks,
    bool clearRemarks = false,
    String? displayDetails,
    List<CartModifier>? modifiers,
  }) {
    return CartItem(
      id: id,
      menuItemId: menuItemId,
      menuItemCode: menuItemCode,
      name: name,
      categoryCode: categoryCode,
      categoryName: categoryName,
      subcategoryCode: subcategoryCode,
      subcategoryName: subcategoryName,
      productKindCode: productKindCode,
      productKindName: productKindName,
      imageAssetPath: imageAssetPath,
      imageUrl: imageUrl,
      basePriceRm: basePriceRm ?? this.basePriceRm,
      tokenPrice: tokenPrice ?? this.tokenPrice,
      scheduledPriceId: clearScheduledPrice ? null : (scheduledPriceId ?? this.scheduledPriceId),
      scheduledPriceName: clearScheduledPrice ? null : (scheduledPriceName ?? this.scheduledPriceName),
      quantity: quantity ?? this.quantity,
      remarks: clearRemarks ? null : (remarks ?? this.remarks),
      displayDetails: displayDetails ?? this.displayDetails,
      modifiers: modifiers ?? this.modifiers,
    );
  }

  Map<String, dynamic> toApi() {
    return {
      'menu_item_id': menuItemId,
      'quantity': quantity,
      'expected_base_price_rm': basePriceRm,
      'expected_base_price_token': tokenPrice,
      'expected_schedule_id': scheduledPriceId,
      'remarks': remarks,
      'modifiers': modifiers.map((modifier) => modifier.toApi()).toList(),
    };
  }
}

class CartSnapshot {
  final int storeId;
  final String storeName;
  final List<CartItem> items;

  const CartSnapshot({
    required this.storeId,
    required this.storeName,
    required this.items,
  });

  double get subtotalRm => items.fold(0, (sum, item) => sum + item.lineTotalRm);

  int get subtotalTokens =>
      items.fold(0, (sum, item) => sum + item.lineTotalTokens);

  CartSnapshot get voucherEligible => CartSnapshot(
        storeId: storeId,
        storeName: storeName,
        items: items.where((item) => item.scheduledPriceId == null).toList(),
      );
}

class CartService extends ChangeNotifier {
  CartService._();

  static final CartService instance = CartService._();

  int? _storeId;
  String? _storeName;
  final List<CartItem> _items = [];

  int? get storeId => _storeId;
  String? get storeName => _storeName;
  List<CartItem> get items => List.unmodifiable(_items);
  bool get isEmpty => _items.isEmpty;

  CartSnapshot? get snapshot {
    if (_storeId == null || _storeName == null || _items.isEmpty) {
      return null;
    }
    return CartSnapshot(
      storeId: _storeId!,
      storeName: _storeName!,
      items: List.unmodifiable(_items),
    );
  }

  void addItem({
    required int storeId,
    required String storeName,
    required CartItem item,
  }) {
    if (_storeId != null && _storeId != storeId) {
      clear();
    }

    _storeId = storeId;
    _storeName = storeName;

    final existingIndex =
        _items.indexWhere((existing) => existing.matchesMergeKey(item));
    if (existingIndex == -1) {
      _items.add(item);
    } else {
      final existing = _items[existingIndex];
      _items[existingIndex] =
          existing.copyWith(quantity: existing.quantity + item.quantity);
    }
    notifyListeners();
  }

  void updateQuantity(String itemId, int quantity) {
    final index = _items.indexWhere((item) => item.id == itemId);
    if (index == -1) return;

    if (quantity <= 0) {
      _items.removeAt(index);
    } else {
      _items[index] = _items[index].copyWith(quantity: quantity);
    }

    if (_items.isEmpty) {
      _storeId = null;
      _storeName = null;
    }
    notifyListeners();
  }

  void updateItemPrices(Map<int, ({double rm, int tokens, int? scheduleId, String? scheduleName})> prices) {
    for (var index = 0; index < _items.length; index++) {
      final price = prices[_items[index].menuItemId];
      if (price == null) continue;
      _items[index] = _items[index].copyWith(
        basePriceRm: price.rm, tokenPrice: price.tokens,
        scheduledPriceId: price.scheduleId, scheduledPriceName: price.scheduleName,
        clearScheduledPrice: price.scheduleId == null,
      );
    }
    notifyListeners();
  }

  void updateRemarks(String itemId, String? remarks) {
    final index = _items.indexWhere((item) => item.id == itemId);
    if (index == -1) return;

    final cleaned = remarks?.trim();
    _items[index] = _items[index].copyWith(
      remarks: cleaned,
      clearRemarks: cleaned == null || cleaned.isEmpty,
    );
    notifyListeners();
  }

  void removeItem(String itemId) {
    _items.removeWhere((item) => item.id == itemId);
    if (_items.isEmpty) {
      _storeId = null;
      _storeName = null;
    }
    notifyListeners();
  }

  void clear() {
    _storeId = null;
    _storeName = null;
    _items.clear();
    notifyListeners();
  }
}
