import 'dart:math' as math;

import 'package:flutter/material.dart';
import '../services/app_session_service.dart';
import '../services/cart_service.dart';
import '../services/catalog_api_service.dart';
import 'loading_order_page.dart';
import '../utils/app_colors.dart';
import '../utils/app_notification.dart';
import '../widgets/catalog_product_image.dart';
import '../widgets/special_hours_label.dart';
import '../widgets/token_price_pair.dart';
import '../widgets/edge_swipe_back.dart';

class MontBrogaPage extends StatefulWidget {
  final Map<String, dynamic> item;
  final String? initialBean;
  final int? initialEspressoShots;
  final String? initialTemperature;
  final String? initialMilk;
  final String? initialSweetness;
  final String? initialIceLevel;
  final String? initialOrderType;
  final String? initialRemarks;
  final int? initialQuantity;
  final bool isReorder;

  const MontBrogaPage({
    super.key,
    required this.item,
    this.initialBean,
    this.initialEspressoShots,
    this.initialTemperature,
    this.initialMilk,
    this.initialSweetness,
    this.initialIceLevel,
    this.initialOrderType,
    this.initialRemarks,
    this.initialQuantity,
    this.isReorder = false,
  });

  @override
  State<MontBrogaPage> createState() => _MontBrogaPageState();
}

class _MontBrogaPageState extends State<MontBrogaPage> {
  final AppSessionService _session = AppSessionService.instance;
  Color get orangeColor => AppColors.deepTeal;
  final Color bgColor = Colors.white;
  bool _showTokenPrice = false;

  String selectedBean = 'Dato Blend';
  int espressoShots = 1;
  String temperature = 'Cold';
  String milk = 'Fresh Milk';
  String sweetness = 'Regular Sweet';
  String iceLevel = 'Regular Ice';
  String orderType = 'Take Away';
  String sparklingMixer = 'Ginger Ade';
  int quantity = 1;
  final TextEditingController remarksController = TextEditingController();
  final Map<int, List<Map<String, dynamic>>> _librarySelections = {};

  List<Map<String, dynamic>> get _libraryGroups =>
      (widget.item['modifierGroups'] as List? ?? const [])
          .whereType<Map>()
          .map((group) => Map<String, dynamic>.from(group))
          .where((group) => group['source'] == 'library')
          .toList();

  bool get _usesLibraryOptions => _libraryGroups.isNotEmpty;

  bool _isTemperatureLibraryGroup(Map<String, dynamic> group) =>
      group['name']?.toString().toLowerCase().contains('temperature') ?? false;

  bool _isIceLibraryGroup(Map<String, dynamic> group) => RegExp(
        r'\bice\b',
        caseSensitive: false,
      ).hasMatch(group['name']?.toString() ?? '');

  List<Map<String, dynamic>> get _activeLibraryGroups {
    final selectedOptionIds = _librarySelections.values
        .expand((selection) => selection)
        .map((option) => (option['id'] as num?)?.toInt())
        .whereType<int>()
        .toSet();
    final temperatureGroups =
        _libraryGroups.where(_isTemperatureLibraryGroup).toList();
    final hasTemperatureSelection = temperatureGroups.any(
      (group) =>
          (_librarySelections[group['id'] as int] ?? const []).isNotEmpty,
    );
    final isCold = temperatureGroups
        .expand(
          (group) => _librarySelections[group['id'] as int] ?? const [],
        )
        .any(
          (option) => option['name']?.toString().trim().toLowerCase() == 'cold',
        );

    return _libraryGroups.where((group) {
      final hiddenWhen = (group['hiddenWhenOptionIds'] as List? ?? const [])
          .whereType<num>()
          .map((id) => id.toInt())
          .toSet();
      if (hiddenWhen.isNotEmpty) {
        if (hiddenWhen.any(selectedOptionIds.contains)) {
          return false;
        }
        final parentGroupsWithRule = _libraryGroups.where((otherGroup) {
          if (otherGroup['id'] == group['id']) return false;
          final options = (otherGroup['options'] as List? ?? const [])
              .whereType<Map>();
          return options.any(
            (opt) => hiddenWhen.contains((opt['id'] as num?)?.toInt()),
          );
        });
        for (final parentGroup in parentGroupsWithRule) {
          final parentId = parentGroup['id'] as int?;
          if (parentId != null &&
              (_librarySelections[parentId] ?? const []).isEmpty) {
            return false;
          }
        }
        return true;
      }
      // Existing outlets that have not configured a rule keep the established
      // cold-only Ice Level behaviour until an administrator adds one.
      return !_isIceLibraryGroup(group) || !hasTemperatureSelection || isCold;
    }).toList();
  }

  Iterable<Map<String, dynamic>> get _activeLibrarySelections =>
      _activeLibraryGroups.expand(
        (group) => _librarySelections[group['id'] as int] ?? const [],
      );

  List<Map<String, dynamic>> _defaultLibraryOptions(
    Map<String, dynamic> group,
    List<Map<String, dynamic>> options,
  ) {
    final maximum = (group['maxSelect'] as num?)?.toInt() ?? 1;
    final selected = options
        .where((option) => option['isDefault'] == true)
        .take(maximum)
        .toList();
    return selected;
  }

  List<String> _missingRequiredLibraryGroups() {
    return _activeLibraryGroups
        .where((group) {
          final minimum = (group['minSelect'] as num?)?.toInt() ?? 0;
          final required = group['isRequired'] == true;
          final requiredMinimum = required ? math.max(1, minimum) : minimum;
          final selected = _librarySelections[group['id'] as int]?.length ?? 0;
          return selected < requiredMinimum;
        })
        .map((group) => group['name']?.toString() ?? 'Required option')
        .toList();
  }

  @override
  void initState() {
    super.initState();
    if (widget.initialBean != null) selectedBean = widget.initialBean!;
    if (widget.initialEspressoShots != null) {
      espressoShots = widget.initialEspressoShots!;
    }
    if (widget.initialTemperature != null) {
      temperature = widget.initialTemperature!;
    } else if (_isColdOnly) {
      temperature = 'Cold';
    } else if (_isHotOnly) {
      temperature = 'Hot';
    }
    if (widget.initialMilk != null) milk = widget.initialMilk!;
    if (widget.initialSweetness != null) sweetness = widget.initialSweetness!;
    if (widget.initialIceLevel != null) iceLevel = widget.initialIceLevel!;
    if (widget.initialOrderType != null) orderType = widget.initialOrderType!;
    if (widget.initialRemarks != null && widget.initialRemarks != 'None') {
      remarksController.text = widget.initialRemarks!;
    }
    if (widget.initialQuantity != null) quantity = widget.initialQuantity!;

    if (widget.initialBean == null && !_isBeanAvailable(selectedBean)) {
      if (_isBeanAvailable('Dato Blend')) {
        selectedBean = 'Dato Blend';
      } else if (_isBeanAvailable('Datin Blend')) {
        selectedBean = 'Datin Blend';
      }
    }
    if (widget.initialMilk == null && !_isMilkAvailable(milk)) {
      if (_isMilkAvailable('Fresh Milk')) {
        milk = 'Fresh Milk';
      } else if (_isMilkAvailable('Oat Milk')) {
        milk = 'Oat Milk';
      }
    }
    if (!_isSparklingAvailable(sparklingMixer)) {
      if (_isSparklingAvailable('Ginger Ade')) {
        sparklingMixer = 'Ginger Ade';
      } else if (_isSparklingAvailable('Tonic Water')) {
        sparklingMixer = 'Tonic Water';
      }
    }

    for (final group in _libraryGroups) {
      final options = (group['options'] as List? ?? const [])
          .whereType<Map>()
          .map((option) => Map<String, dynamic>.from(option))
          .toList();
      final defaults = _defaultLibraryOptions(group, options);
      if (defaults.isNotEmpty) {
        _librarySelections[group['id'] as int] = defaults;
      }
    }

    if (widget.isReorder) {
      // Reorder customizations restored automatically
    }
  }

  double get _itemBasePrice {
    final raw = widget.item['basePriceRm']?.toString() ??
        widget.item['price']?.toString() ??
        '16.90';
    final clean = raw.replaceAll('RM', '').replaceAll(r'$', '').trim();
    final parsed = double.tryParse(clean) ?? 16.90;
    return parsed;
  }

  String get _itemName => (widget.item['name'] ?? '').toString();
  String get _itemCategory => (widget.item['category'] ?? '').toString();

  bool _flagEnabled(String key, {required bool fallback}) {
    if (widget.item.containsKey(key)) {
      final value = widget.item[key];
      if (value is bool) return value;
      if (value is num) return value.toInt() != 0;
      if (value is String) {
        final normalized = value.toLowerCase().trim();
        return normalized == 'true' || normalized == '1' || normalized == 'yes';
      }
    }
    return fallback;
  }

  bool get _isMocktail {
    final name = _itemName.toLowerCase();
    final cat = _itemCategory.toLowerCase();
    return cat.contains('sparkling') ||
        cat.contains('mocktail') ||
        name.contains('boijito') ||
        name.contains('peach') ||
        name.contains('fuji fizz') ||
        name.contains('mimosa') ||
        name.contains('onde');
  }

  bool get _isTea {
    final name = _itemName.toLowerCase();
    final cat = _itemCategory.toLowerCase();
    return cat.contains('tea') ||
        name.contains('jasmine') ||
        name.contains('solero');
  }

  bool get _isMatcha {
    final name = _itemName.toLowerCase();
    final cat = _itemCategory.toLowerCase();
    return cat.contains('matcha') || name.contains('matcha');
  }

  bool get _isChocolate {
    final name = _itemName.toLowerCase();
    final cat = _itemCategory.toLowerCase();
    return cat.contains('chocolate') || name.contains('chocolate');
  }

  bool get _isMilkshake {
    final name = _itemName.toLowerCase();
    final cat = _itemCategory.toLowerCase();
    return cat.contains('milkshake') ||
        name.contains('milkshake') ||
        name.contains('pinky blush') ||
        name.contains('paddle pop');
  }

  bool get _isColdOnly {
    if (_isMocktail || _isMilkshake) return true;
    final name = _itemName.toLowerCase();
    if (name.contains('mont broga') ||
        name.contains('shakerato') ||
        name.contains('yuzukano') ||
        name.contains('senja di broga') ||
        name.contains('espresso bomb') ||
        name.contains('blue cloud') ||
        name.contains('solero') ||
        name.contains('cloudy jasmine') ||
        name.contains('fuji fizz') ||
        name.contains('onde')) {
      return true;
    }
    return false;
  }

  bool get _isHotOnly {
    final name = _itemName.toLowerCase();
    if (name == 'espresso' || name.contains('flat white')) {
      return true;
    }
    return false;
  }

  /// Whether this drink uses coffee beans & has Choice of Beans
  bool get _hasChoiceOfBeans {
    return _flagEnabled(
      'allowChoiceOfBeans',
      fallback: !_isMocktail &&
          !_isMatcha &&
          !_isChocolate &&
          !_isMilkshake &&
          !_isTea,
    );
  }

  /// Whether this drink can add extra espresso shots
  bool get _hasEspressoShot {
    return _flagEnabled(
      'allowEspressoShot',
      fallback: !(_isMocktail ||
              _isChocolate ||
              _isMilkshake ||
              _isMatcha ||
              _isTea) &&
          !_itemName.toLowerCase().contains('v60'),
    );
  }

  /// Whether this drink has milk options (Fresh Milk, Oat Milk)
  bool get _hasChoiceOfMilk {
    return _flagEnabled(
      'allowChoiceOfMilk',
      fallback: () {
        final name = _itemName.toLowerCase();
        if (_isMocktail || _isTea) {
          return false;
        }
        if (name.contains('mont broga') ||
            name.contains('shakerato') ||
            name.contains('yuzukano') ||
            name.contains('senja di broga') ||
            name.contains('espresso bomb') ||
            name.contains('blue cloud') ||
            name.contains('v60') ||
            name == 'espresso' ||
            name.contains('solero')) {
          return false;
        }
        return true;
      }(),
    );
  }

  /// Whether this drink has temperature options (Hot / Cold)
  bool get _hasTemperatureOption => _flagEnabled(
        'allowTemperature',
        fallback: !_isColdOnly && !_isHotOnly,
      );

  /// Whether this drink shows ice level options
  bool get _hasIceOption {
    if (_hasTemperatureOption && temperature.trim().toLowerCase() != 'cold') {
      return false;
    }
    return _flagEnabled(
      'allowIceLevel',
      fallback: () {
        if (_isHotOnly) return false;
        if (_isColdOnly) return true;
        return temperature == 'Cold';
      }(),
    );
  }

  /// Espresso Bomb specific mixer selection
  bool get _hasSparklingMixerOption {
    return _flagEnabled(
      'allowSparklingMixer',
      fallback: _itemName.toLowerCase().contains('espresso bomb'),
    );
  }

  bool get _hasChoiceOfSweetness => _flagEnabled(
        'allowChoiceOfSweetness',
        fallback: !_isMocktail,
      );

  bool get _hasOrderType => _flagEnabled(
        'allowOrderType',
        fallback: true,
      );

  bool get _hasRemarks => _flagEnabled(
        'allowRemarks',
        fallback: true,
      );

  bool _isBeanAvailable(String bean) {
    final availableBeans = widget.item['available_beans'];
    if (availableBeans is List) {
      return availableBeans
          .any((b) => b.toString().toLowerCase() == bean.toLowerCase());
    }
    return true;
  }

  bool _isMilkAvailable(String milkOption) {
    final availableMilks = widget.item['available_milks'];
    if (availableMilks is List) {
      return availableMilks
          .any((m) => m.toString().toLowerCase() == milkOption.toLowerCase());
    }
    return true;
  }

  bool _isSparklingAvailable(String sparkling) {
    final availableSparkling = widget.item['available_sparkling'];
    if (availableSparkling is List) {
      return availableSparkling
          .any((s) => s.toString().toLowerCase() == sparkling.toLowerCase());
    }
    return true;
  }

  String get _itemDescription {
    if (widget.item['desc'] != null &&
        widget.item['desc'].toString().isNotEmpty) {
      return widget.item['desc'].toString();
    }
    final name = _itemName.toLowerCase();
    if (name.contains('shakerato')) {
      return 'Chilled, shaken espresso with sweet silky and refreshing cream.';
    }
    if (name.contains('mont broga')) {
      return 'Black coffee layered with orangey cold foam and orange zest.';
    }
    if (name.contains('yuzukano')) {
      return 'Aerated espresso topping the chilled yuzu puree.';
    }
    if (name.contains('senja di broga')) {
      return 'Sweet sparkling orange juice topped with espresso.';
    }
    if (name.contains('espresso bomb')) {
      return 'The trendy espresso bomb is here. Choice of sparkling ginger ade or tonic water.';
    }
    if (name.contains('pinky blush')) {
      return 'Creamy strawberry, delicate banana puree, mixed and shaken with milk.';
    }
    if (name.contains('solero fizz')) {
      return 'Bright citrus notes with sparkling soda and creamy, silky cold foam.';
    }
    if (name.contains('paddle pop')) {
      return 'Creamy strawberry, delicate banana puree, mixed and shaken with milk.';
    }
    if (name.contains('cloudy jasmine')) {
      return 'Refreshing jasmine tea soda with silky butterscotch cream foam.';
    }
    if (name.contains('boijito')) {
      return 'Sparkling mojito with hand-picked mint and calamansi flavour.';
    }
    if (name.contains('bloody peach')) {
      return 'Sparkling jasmine tea with peach flavour and topped with grenadine syrup.';
    }
    if (name.contains('fuji fizz')) {
      return 'Ginger, apple and cinnamon come together in a fizzy drink. Fruity and spiced.';
    }
    if (name.contains('spicy mimosa')) {
      return 'Hot and spicy orange juice topped with ginger ade and red berry based of grenadine syrup.';
    }
    if (name.contains('onde2pop')) {
      return 'Green apple and coconut shaken together and topped with sparkling soda.';
    }
    if (name.contains('matcha latte')) {
      return 'Ceremonial grade matcha with smooth, creamy milk.';
    }
    if (name.contains('monkey matcha')) {
      return 'Ceremonial grade matcha with ripe banana puree.';
    }
    if (name.contains('pinky promise matcha')) {
      return 'Ceremonial grade matcha with strawberry puree sweetness.';
    }
    if (name.contains('milk chocolate')) {
      return 'Rich and smooth chocolate milk drink topped with marshmallows.';
    }
    if (name.contains('nutty chocolate')) {
      return 'Chocolate drink mixed with crunchy peanut butter.';
    }
    if (name.contains('v60')) {
      return 'Hand-poured coffee revealing delicate aroma and clarity.';
    }
    if (name.contains('espresso bomb')) {
      return 'The trendy espresso bomb is here. Choice of sparkling ginger ade or tonic water.';
    }
    if (name.contains('pocco')) {
      return 'An espresso and oatmilk-small in size, rich in flavour.';
    }
    if (name.contains('butterscotch latte')) {
      return 'Smooth espresso and milk mixed with butterscotch flavour.';
    }
    if (name.contains('hazelnut latte')) {
      return 'Espresso and milk mixed with hazelnut flavour.';
    }
    if (name.contains('vanilla latte')) {
      return 'Gentle vanilla sweetness lifting smooth espresso.';
    }
    if (name.contains('flat white')) {
      return 'Espresso topped with hot milk and a thin layer of smooth foam.';
    }
    if (name.contains('cappuccino') || name.contains('cappucino')) {
      return 'Espresso topped with light and thick foam and delicate milk.';
    }
    if (name.contains('blue cloud')) {
      return 'Black coffee with coconut flavour topped with creamy light blue cold foam.';
    }
    if (name.contains('mocha')) {
      return 'Chocolate and espresso mixed with milk.';
    }
    if (name.contains('latte')) {
      return 'Espresso top with milk with layered of smooth foam.';
    }
    if (name == 'espresso' || name.contains('espresso')) {
      return 'Pure, concentrated coffee. Choose between bold taste note or lighter note';
    }
    return 'Specialty handcrafted drink prepared fresh to order.';
  }

  double get totalPrice {
    if (_usesLibraryOptions) {
      final adjustment = _activeLibrarySelections.fold<double>(
          0,
          (sum, option) =>
              sum +
              (double.tryParse(option['priceDeltaRm']?.toString() ?? '0') ??
                  0));
      return (_itemBasePrice + adjustment) * quantity;
    }
    double basePrice = _itemBasePrice;
    if (_hasEspressoShot) {
      if (espressoShots == 2) basePrice += 3.00;
      if (espressoShots == 3) basePrice += 6.00;
    }
    if (_hasChoiceOfMilk) {
      if (milk == 'Oat Milk') basePrice += 3.00;
    }
    return basePrice * quantity;
  }

  int get estimatedCalories {
    final rawBaseCalories = widget.item['baseCaloriesKcal'];
    final baseCalories = rawBaseCalories is num
        ? rawBaseCalories.toInt()
        : int.tryParse(rawBaseCalories?.toString() ?? '0') ?? 0;
    final optionCalories = _usesLibraryOptions
        ? _activeLibrarySelections.fold<int>(
            0,
            (sum, option) =>
                sum + ((option['calorieDeltaKcal'] as num?)?.toInt() ?? 0))
        : 0;
    return (baseCalories + optionCalories).clamp(0, 5000).toInt() * quantity;
  }

  int get totalTokenPrice {
    if (_usesLibraryOptions) {
      final adjustment = _activeLibrarySelections.fold<int>(
          0,
          (sum, option) =>
              sum + ((option['tokenPriceDelta'] as num?)?.toInt() ?? 0));
      return math.max(0, _baseTokenPrice + adjustment) * quantity;
    }
    final modifierTokens = _cartModifiers.fold<int>(
        0, (sum, modifier) => sum + modifier.tokenPriceDelta);
    return math.max(0, _baseTokenPrice + modifierTokens) * quantity;
  }

  int get _baseTokenPrice {
    final itemId = widget.item['id'];
    if (itemId is! int) return _itemBasePrice.round();
    final catalogItem = _session.allMenuItems.cast<dynamic>().firstWhere(
          (item) => item?.id == itemId,
          orElse: () => null,
        );
    if (catalogItem == null) return _itemBasePrice.round();
    final baseTokenPrice = catalogItem.basePriceToken as int?;
    if (baseTokenPrice != null && baseTokenPrice >= 0) return baseTokenPrice;
    return _itemBasePrice.round();
  }

  String get _rmPriceText {
    final rawPrice = widget.item['displayPriceRm']?.toString() ??
        widget.item['basePriceRm']?.toString() ??
        widget.item['price']?.toString() ??
        '16.90';
    return AppColors.formatRmPrice(rawPrice);
  }

  int get _displayStartingTokenPrice {
    final displayedTokenPrice = widget.item['displayTokenPrice'];
    if (displayedTokenPrice is num) return displayedTokenPrice.toInt();
    return _baseTokenPrice;
  }

  String get _displayTotalText {
    if (_showTokenPrice) {
      return '$totalTokenPrice tokens';
    }
    return 'RM ${totalPrice.toStringAsFixed(2)}';
  }

  Widget _buildExchangeButton() {
    return GestureDetector(
      onTap: () => setState(() => _showTokenPrice = !_showTokenPrice),
      child: Container(
        width: 34,
        height: 34,
        decoration: BoxDecoration(
          color: _showTokenPrice
              ? const Color(0xFFE5A93C)
              : const Color(0xFFFAF7F2),
          shape: BoxShape.circle,
          border: Border.all(
            color: _showTokenPrice ? const Color(0xFFE5A93C) : AppColors.border,
            width: 1,
          ),
        ),
        child: Icon(
          Icons.swap_horiz_rounded,
          size: 18,
          color: _showTokenPrice ? Colors.white : AppColors.deepTeal,
        ),
      ),
    );
  }

  List<CartModifier> get _cartModifiers {
    if (_usesLibraryOptions) {
      return _activeLibraryGroups.expand((group) {
        final selected = _librarySelections[group['id'] as int] ?? const [];
        return selected.map((option) => CartModifier(
              optionGroupId: (group['id'] as num?)?.toInt(),
              optionGroupOptionId: (option['id'] as num?)?.toInt(),
              groupName: group['name']?.toString() ?? 'Option',
              optionName: option['name']?.toString() ?? '',
              priceDeltaRm:
                  double.tryParse(option['priceDeltaRm']?.toString() ?? '0') ??
                      0,
              tokenPriceDelta:
                  (option['tokenPriceDelta'] as num?)?.toInt() ?? 0,
            ));
      }).toList();
    }
    final modifiers = <CartModifier>[];

    if (_hasChoiceOfBeans) {
      modifiers.add(
        CartModifier(
          groupName: 'Choice of Beans',
          optionName: selectedBean,
        ),
      );
    }

    if (_hasEspressoShot) {
      final priceDelta = espressoShots == 2
          ? 3.0
          : espressoShots == 3
              ? 6.0
              : 0.0;
      final tokenDelta = espressoShots == 2
          ? 3
          : espressoShots == 3
              ? 6
              : 0;
      modifiers.add(
        CartModifier(
          groupName: 'Espresso Shot',
          optionName: '$espressoShots shot${espressoShots > 1 ? 's' : ''}',
          priceDeltaRm: priceDelta,
          tokenPriceDelta: tokenDelta,
        ),
      );
    }

    if (_hasTemperatureOption) {
      modifiers.add(
        CartModifier(
          groupName: 'Choice of Temperature',
          optionName: temperature,
        ),
      );
    }

    if (_hasSparklingMixerOption) {
      modifiers.add(
        CartModifier(
          groupName: 'Choice of Sparkling',
          optionName: sparklingMixer,
        ),
      );
    }

    if (_hasChoiceOfMilk) {
      modifiers.add(
        CartModifier(
          groupName: 'Choice of Milk',
          optionName: milk,
          priceDeltaRm: milk == 'Oat Milk' ? 3.0 : 0.0,
          tokenPriceDelta: milk == 'Oat Milk' ? 3 : 0,
        ),
      );
    }

    modifiers.add(
      CartModifier(
        groupName: 'Choice of Sweetness',
        optionName: sweetness,
      ),
    );

    if (_hasIceOption) {
      modifiers.add(
        CartModifier(
          groupName: 'Ice Level',
          optionName: iceLevel,
        ),
      );
    }

    modifiers.add(
      CartModifier(
        groupName: 'Order Type',
        optionName: orderType,
      ),
    );

    return modifiers;
  }

  String get _displayDetails {
    if (_usesLibraryOptions) {
      return _activeLibraryGroups
          .expand((group) => _librarySelections[group['id'] as int] ?? const [])
          .map((option) => option['name']?.toString() ?? '')
          .where((name) => name.isNotEmpty)
          .join(' / ');
    }
    final values = <String>[];
    if (_hasTemperatureOption || _isColdOnly || _isHotOnly) {
      values.add(temperature);
    }
    values.add(sweetness);
    if (_hasIceOption) {
      values.add(iceLevel);
    }
    if (_hasChoiceOfMilk) {
      values.add(milk);
    }
    if (_hasChoiceOfBeans) {
      values.add(selectedBean);
    }
    if (_hasSparklingMixerOption) {
      values.add(sparklingMixer);
    }
    return values.join(' / ');
  }

  @override
  void dispose() {
    remarksController.dispose();
    super.dispose();
  }

  void _dismissKeyboard() {
    FocusScope.of(context).unfocus();
  }

  Widget _buildSectionTitle(String title,
      {bool required = true, String subtitle = ''}) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8.0, top: 16.0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            title,
            style: const TextStyle(
              fontFamily: 'Recoleta',
              fontSize: 16,
              fontWeight: FontWeight.w900,
              color: Colors.black,
            ),
          ),
          if (required)
            Text(
              'Pick 1 *',
              style: TextStyle(
                fontFamily: 'Afacad',
                fontSize: 12,
                color: AppColors.deepTeal,
                fontWeight: FontWeight.bold,
              ),
            )
          else if (subtitle.isNotEmpty)
            Text(
              subtitle,
              style: const TextStyle(
                fontFamily: 'Afacad',
                fontSize: 12,
                color: Colors.black54,
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildOptionCard({
    required String title,
    required String subtitle,
    required String value,
    required String groupValue,
    required Function(String) onChanged,
    required Color color,
    required Color textColor,
    Widget? icon,
    bool isGradient = false,
    List<Color>? gradientColors,
    String gradientDirection = 'diagonal',
    double? height,
    bool isExpanded = true,
  }) {
    bool isSelected = value == groupValue;
    final defaultMinHeight = icon != null ? 125.0 : 82.0;

    Widget cardChild = AnimatedContainer(
      duration: const Duration(milliseconds: 200),
      constraints: BoxConstraints(
        minHeight: height ?? defaultMinHeight,
      ),
      margin: const EdgeInsets.symmetric(horizontal: 4),
      padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 8),
      decoration: BoxDecoration(
        color: isSelected ? (isGradient ? null : color) : Colors.white,
        gradient: (isSelected && isGradient && gradientColors != null)
            ? LinearGradient(
                colors: gradientColors,
                begin: _gradientBegin(gradientDirection),
                end: _gradientEnd(gradientDirection),
              )
            : null,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(
          color: isSelected
              ? (isGradient ? gradientColors!.first : color)
              : Colors.grey.shade300,
          width: 1.5,
        ),
        boxShadow: [
          if (isSelected)
            BoxShadow(
                color: (isGradient ? gradientColors!.first : color)
                    .withValues(alpha: 0.25),
                blurRadius: 6,
                offset: const Offset(0, 3))
        ],
      ),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        mainAxisSize: MainAxisSize.min,
        children: [
          if (title.isNotEmpty)
            Text(
              title,
              textAlign: TextAlign.center,
              style: TextStyle(
                fontFamily: 'Recoleta',
                fontSize: 13.5,
                fontWeight: FontWeight.w900,
                color: isSelected ? textColor : Colors.grey.shade600,
                height: 1.1,
              ),
            ),
          if (icon != null) ...[
            const SizedBox(height: 4),
            Opacity(opacity: isSelected ? 1.0 : 0.5, child: icon),
            const SizedBox(height: 4),
          ],
          if (subtitle.isNotEmpty) ...[
            if (icon == null) const SizedBox(height: 3),
            Text(
              subtitle,
              textAlign: TextAlign.center,
              style: TextStyle(
                fontFamily: 'Afacad',
                fontSize: 11.5,
                fontWeight: FontWeight.bold,
                color: isSelected
                    ? textColor.withValues(alpha: 0.9)
                    : Colors.grey.shade400,
              ),
            ),
          ]
        ],
      ),
    );

    Widget clickableContent = GestureDetector(
      onTap: () => onChanged(value),
      child: cardChild,
    );

    return isExpanded ? Expanded(child: clickableContent) : clickableContent;
  }

  Widget _buildLibraryOptions() {
    return Column(
      children: _activeLibraryGroups.map((group) {
        final groupId = group['id'] as int;
        final options = (group['options'] as List? ?? const [])
            .whereType<Map>()
            .map((option) => Map<String, dynamic>.from(option))
            .toList();
        final selected = _librarySelections[groupId] ?? const [];
        final isMulti = group['selectionType'] == 'multi';
        final isBean = RegExp(r'\bbeans?\b', caseSensitive: false)
            .hasMatch(group['name']?.toString() ?? '');
        return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          _buildSectionTitle(group['name']?.toString() ?? 'Options',
              required: group['isRequired'] == true,
              subtitle:
                  isMulti ? 'Choose up to ${group['maxSelect'] ?? 1}' : ''),
          LayoutBuilder(
            builder: (context, constraints) {
              final hasAnyImage = options.any((option) =>
                  isSecureRemoteImageSource(option['imageUrl']?.toString()));
              final cardHeight = hasAnyImage ? 178.0 : 130.0;
              final cardWidth = ((constraints.maxWidth - 8 - 8) / 2)
                  .clamp(0.0, double.infinity);

              return Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4),
                child: Wrap(
                  alignment: WrapAlignment.center,
                  spacing: 8,
                  runSpacing: 8,
                  children: options.map((option) {
                    final isSelected =
                        selected.any((value) => value['id'] == option['id']);
                    final imageUrl = option['imageUrl']?.toString();
                    final optionName = option['name']?.toString() ?? '';
                    final beanSubtitle =
                        isBean ? _beanSubtitle(optionName) : null;
                    final price = double.tryParse(
                            option['priceDeltaRm']?.toString() ?? '0') ??
                        0;
                    final colors =
                        _choiceColors(option, options.indexOf(option));
                    final dir =
                        option['gradientDirection']?.toString() ?? 'diagonal';
                    final selectedDecoration = colors.length == 1
                        ? BoxDecoration(color: colors.first)
                        : BoxDecoration(
                            gradient: LinearGradient(
                            colors: colors,
                            begin: _gradientBegin(dir),
                            end: _gradientEnd(dir),
                          ));
                    final unselectedColor =
                        Color.lerp(colors.first, Colors.white, .88)!;
                    return SizedBox(
                      width: cardWidth,
                      height: cardHeight,
                      child: GestureDetector(
                        onTap: () => setState(() {
                          if (isMulti) {
                            final next = [...selected];
                            if (isSelected) {
                              next.removeWhere(
                                  (value) => value['id'] == option['id']);
                            } else if (next.length <
                                ((group['maxSelect'] as num?)?.toInt() ?? 1)) {
                              next.add(option);
                            }
                            _librarySelections[groupId] = next;
                          } else if (isSelected &&
                              group['isRequired'] != true &&
                              ((group['minSelect'] as num?)?.toInt() ?? 0) ==
                                  0) {
                            _librarySelections[groupId] = [];
                          } else {
                            _librarySelections[groupId] = [option];
                          }
                        }),
                        child: AnimatedContainer(
                          duration: const Duration(milliseconds: 180),
                          width: double.infinity,
                          // Keep every option group at two cards per row. Bean
                          // cards retain extra height for their image and tasting
                          // note; shorter groups still align cleanly in the grid.
                          height: double.infinity,
                          constraints: const BoxConstraints(minHeight: 118),
                          padding: const EdgeInsets.all(10),
                          decoration: (isSelected
                                  ? selectedDecoration
                                  : BoxDecoration(color: unselectedColor))
                              .copyWith(
                                  borderRadius: BorderRadius.circular(14),
                                  border: Border.all(
                                      color: isSelected
                                          ? colors.first
                                          : colors.first.withValues(alpha: .35),
                                      width: 1.5),
                                  boxShadow: isSelected
                                      ? [
                                          BoxShadow(
                                              color: colors.first
                                                  .withValues(alpha: .2),
                                              blurRadius: 7,
                                              offset: const Offset(0, 3))
                                        ]
                                      : null),
                          child: Column(
                              mainAxisAlignment: MainAxisAlignment.center,
                              children: [
                                if (isSecureRemoteImageSource(imageUrl)) ...[
                                  ClipRRect(
                                      borderRadius: BorderRadius.circular(8),
                                      child: Opacity(
                                          opacity: isSelected ? 1 : .65,
                                          child: Image.network(imageUrl!,
                                              height: 72,
                                              width: 106,
                                              fit: BoxFit.contain,
                                              errorBuilder: (_, __, ___) =>
                                                  const SizedBox(height: 42)))),
                                  const SizedBox(height: 6),
                                ],
                                Text(optionName,
                                    textAlign: TextAlign.center,
                                    style: TextStyle(
                                        fontFamily: 'Recoleta',
                                        fontSize: 13.5,
                                        fontWeight: FontWeight.w900,
                                        color: isSelected
                                            ? Colors.white
                                            : colors.first
                                                .withValues(alpha: .9))),
                                if (beanSubtitle != null) ...[
                                  const SizedBox(height: 2),
                                  SizedBox(
                                    height: 32,
                                    child: Center(
                                      child: Text(
                                        beanSubtitle,
                                        maxLines: 2,
                                        overflow: TextOverflow.ellipsis,
                                        textAlign: TextAlign.center,
                                        style: TextStyle(
                                          fontFamily: 'Afacad',
                                          fontSize: 11.5,
                                          fontWeight: FontWeight.w700,
                                          color: isSelected
                                              ? Colors.white
                                                  .withValues(alpha: .9)
                                              : colors.first
                                                  .withValues(alpha: .75),
                                        ),
                                      ),
                                    ),
                                  ),
                                ],
                                if (price != 0)
                                  Text(
                                      '${price > 0 ? '+' : ''}${price.toStringAsFixed(2)}',
                                      style: TextStyle(
                                          fontFamily: 'Afacad',
                                          fontWeight: FontWeight.bold,
                                          color: isSelected
                                              ? Colors.white
                                              : colors.first)),
                              ]),
                        ),
                      ),
                    );
                  }).toList(),
                ),
              );
            },
          ),
          const Divider(height: 24),
        ]);
      }).toList(),
    );
  }

  List<Color> _choiceColors(Map<String, dynamic> option, int index) {
    const fallback = [
      Color(0xFF2D655D),
      Color(0xFFC96A25),
      Color(0xFF5B67B7),
      Color(0xFFB34E73),
      Color(0xFF467B3F),
      Color(0xFF8C5F2E),
    ];
    Color parse(String? value, Color fallbackColor) {
      final hex = value?.trim();
      if (hex == null || !RegExp(r'^#[0-9a-fA-F]{6}$').hasMatch(hex)) {
        return fallbackColor;
      }
      return Color(int.parse(hex.substring(1), radix: 16) | 0xFF000000);
    }

    final start = parse(
        option['colorHex']?.toString(), fallback[index % fallback.length]);
    final endValue = option['gradientEndHex']?.toString();
    if (endValue == null || endValue.isEmpty) return [start];
    return [start, parse(endValue, start)];
  }

  String? _beanSubtitle(String optionName) {
    final normalizedName =
        optionName.toLowerCase().replaceAll(RegExp(r'[^a-z]+'), ' ').trim();

    switch (normalizedName) {
      case 'dato blend':
        return 'Bold and Smoky';
      case 'datin blend':
        return 'Chocolatey & Medium Acidity';
      default:
        return null;
    }
  }

  Alignment _gradientBegin(String direction) {
    switch (direction) {
      case 'horizontal':
        return Alignment.centerLeft;
      case 'vertical':
        return Alignment.topCenter;
      default:
        return Alignment.topLeft; // diagonal
    }
  }

  Alignment _gradientEnd(String direction) {
    switch (direction) {
      case 'horizontal':
        return Alignment.centerRight;
      case 'vertical':
        return Alignment.bottomCenter;
      default:
        return Alignment.bottomRight; // diagonal
    }
  }

  @override
  Widget build(BuildContext context) {
    return EdgeSwipeBack(
      onBack: () => InteractiveFillingLoader.showPop(context),
      child: Scaffold(
        backgroundColor: bgColor,
        body: GestureDetector(
          behavior: HitTestBehavior.translucent,
          onTap: _dismissKeyboard,
          child: CustomScrollView(
            keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
            slivers: [
              SliverAppBar(
                backgroundColor: bgColor,
                elevation: 0,
                pinned: true,
                leading: const SizedBox.shrink(),
                actions: [
                  IconButton(
                    tooltip: 'Close',
                    iconSize: 30,
                    constraints: const BoxConstraints.tightFor(
                      width: 48,
                      height: 48,
                    ),
                    icon: Icon(Icons.close_rounded, color: AppColors.deepTeal),
                    onPressed: () => InteractiveFillingLoader.showPop(context),
                  ),
                ],
              ),
              SliverToBoxAdapter(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Center(
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(18),
                        child: CatalogProductImage(
                          assetPath: widget.item['image']?.toString(),
                          imageUrl: widget.item['image_url']?.toString(),
                          height: 200,
                          fit: BoxFit.contain,
                          imageCornerRadius: 18,
                        ),
                      ),
                    ),
                    Padding(
                      padding: const EdgeInsets.all(20.0),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            widget.item['name']?.toString() ?? 'Mont Broga',
                            style: const TextStyle(
                              fontFamily: 'Recoleta',
                              fontSize: 22,
                              fontWeight: FontWeight.w900,
                              color: Colors.black,
                            ),
                          ),
                          if (widget.item['scheduledPriceId'] != null) ...[
                            const SizedBox(height: 8),
                            SpecialHoursLabel(name: widget.item['scheduledPriceName'] as String?),
                          ],
                          const SizedBox(height: 4),
                          Text(
                            _itemDescription,
                            style: const TextStyle(
                              fontFamily: 'Afacad',
                              fontSize: 13.5,
                              color: Colors.black87,
                            ),
                          ),
                          const SizedBox(height: 16),
                          Container(
                            padding: const EdgeInsets.symmetric(vertical: 12),
                            decoration: BoxDecoration(
                              border: Border(
                                bottom: BorderSide(
                                    color: Colors.black.withValues(alpha: 0.1)),
                              ),
                            ),
                            child: Row(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                AnimatedSwitcher(
                                  duration: const Duration(milliseconds: 200),
                                  child: _showTokenPrice
                                      ? TokenPricePair(
                                          key: const ValueKey('tokenPrice'),
                                          tokenValue:
                                              _displayStartingTokenPrice,
                                          tokenFontSize: 14,
                                          tokenColor: Colors.black87,
                                        )
                                      : Text(
                                          _rmPriceText,
                                          key: const ValueKey('rmPrice'),
                                          style: const TextStyle(
                                            fontFamily: 'Afacad',
                                            fontSize: 16,
                                            fontWeight: FontWeight.bold,
                                            color: Colors.black87,
                                          ),
                                        ),
                                ),
                                Text(
                                  '$estimatedCalories kcal',
                                  style: const TextStyle(
                                    fontFamily: 'Afacad',
                                    fontSize: 14,
                                    fontWeight: FontWeight.w600,
                                    color: Colors.black54,
                                  ),
                                ),
                                _buildExchangeButton(),
                              ],
                            ),
                          ),
                          // Admin-configured options replace the legacy defaults once available.
                          if (_usesLibraryOptions) _buildLibraryOptions(),
                          if (!_usesLibraryOptions && _hasChoiceOfBeans) ...[
                            _buildSectionTitle('Choice of Beans'),
                            Row(
                              children: [
                                if (_isBeanAvailable('Dato Blend'))
                                  _buildOptionCard(
                                    title: 'DATO\nBLEND',
                                    subtitle: 'Bold and Smoky',
                                    value: 'Dato Blend',
                                    groupValue: selectedBean,
                                    onChanged: (v) =>
                                        setState(() => selectedBean = v),
                                    color: Colors.transparent,
                                    textColor: Colors.white,
                                    isGradient: true,
                                    gradientColors: [
                                      const Color(0xFFC76B26),
                                      const Color(0xFF7A1800)
                                    ],
                                    icon: Image.asset('assets/images/dato.png',
                                        height: 28, color: Colors.white),
                                  ),
                                if (_isBeanAvailable('Datin Blend'))
                                  _buildOptionCard(
                                    title: 'DATIN\nBLEND',
                                    subtitle: 'Chocolatey & Medium Acidity',
                                    value: 'Datin Blend',
                                    groupValue: selectedBean,
                                    onChanged: (v) =>
                                        setState(() => selectedBean = v),
                                    color: Colors.transparent,
                                    textColor: Colors.white,
                                    isGradient: true,
                                    gradientColors: [
                                      const Color(0xFFE91E63),
                                      const Color(0xFF009624)
                                    ],
                                    icon: Image.asset('assets/images/datin.png',
                                        height: 28, color: Colors.white),
                                  ),
                              ],
                            ),
                            const Divider(height: 24),
                          ],
                          if (!_usesLibraryOptions && _hasEspressoShot) ...[
                            _buildSectionTitle('Espresso Shot',
                                required: false, subtitle: 'Optional'),
                            SliderTheme(
                              data: SliderThemeData(
                                activeTrackColor: orangeColor,
                                inactiveTrackColor:
                                    orangeColor.withValues(alpha: 0.2),
                                thumbColor: orangeColor,
                                trackHeight: 4.0,
                                tickMarkShape: const RoundSliderTickMarkShape(
                                    tickMarkRadius: 8.0),
                                activeTickMarkColor: orangeColor,
                                inactiveTickMarkColor:
                                    orangeColor.withValues(alpha: 0.2),
                              ),
                              child: Slider(
                                value: espressoShots.toDouble(),
                                min: 1,
                                max: 3,
                                divisions: 2,
                                onChanged: (v) =>
                                    setState(() => espressoShots = v.toInt()),
                              ),
                            ),
                            Padding(
                              padding:
                                  const EdgeInsets.symmetric(horizontal: 24.0),
                              child: Row(
                                mainAxisAlignment:
                                    MainAxisAlignment.spaceBetween,
                                children: [
                                  const Column(
                                    children: [
                                      Text(
                                        '1',
                                        style: TextStyle(
                                          fontFamily: 'Afacad',
                                          fontWeight: FontWeight.bold,
                                          color: Colors.black54,
                                        ),
                                      ),
                                      Text(
                                        '+0.00',
                                        style: TextStyle(
                                          fontFamily: 'Afacad',
                                          fontSize: 12,
                                          color: Colors.transparent,
                                        ),
                                      ),
                                    ],
                                  ),
                                  Column(
                                    children: [
                                      const Text(
                                        '2',
                                        style: TextStyle(
                                          fontFamily: 'Afacad',
                                          fontWeight: FontWeight.bold,
                                          color: Colors.black54,
                                        ),
                                      ),
                                      Text(
                                        '+3.00',
                                        style: TextStyle(
                                          fontFamily: 'Afacad',
                                          fontSize: 12,
                                          fontWeight: FontWeight.bold,
                                          color: orangeColor,
                                        ),
                                      ),
                                    ],
                                  ),
                                  Column(
                                    children: [
                                      const Text(
                                        '3',
                                        style: TextStyle(
                                          fontFamily: 'Afacad',
                                          fontWeight: FontWeight.bold,
                                          color: Colors.black54,
                                        ),
                                      ),
                                      Text(
                                        '+6.00',
                                        style: TextStyle(
                                          fontFamily: 'Afacad',
                                          fontSize: 12,
                                          fontWeight: FontWeight.bold,
                                          color: orangeColor,
                                        ),
                                      ),
                                    ],
                                  ),
                                ],
                              ),
                            ),
                            const Divider(height: 24),
                          ],
                          if (!_usesLibraryOptions &&
                              _hasTemperatureOption) ...[
                            _buildSectionTitle('Choice of Temperature'),
                            Row(
                              children: [
                                _buildOptionCard(
                                  title: 'HOT',
                                  subtitle: '+ 0.00',
                                  value: 'Hot',
                                  groupValue: temperature,
                                  onChanged: (v) =>
                                      setState(() => temperature = v),
                                  color: const Color(0xFFE63900),
                                  textColor: Colors.white,
                                ),
                                _buildOptionCard(
                                  title: 'COLD',
                                  subtitle: '+ 0.00',
                                  value: 'Cold',
                                  groupValue: temperature,
                                  onChanged: (v) =>
                                      setState(() => temperature = v),
                                  color: const Color(0xFF66C2E6),
                                  textColor: Colors.white,
                                ),
                              ],
                            ),
                            const Divider(height: 24),
                          ],
                          if (!_usesLibraryOptions &&
                              _hasSparklingMixerOption) ...[
                            _buildSectionTitle('Choice of Sparkling'),
                            Row(
                              children: [
                                if (_isSparklingAvailable('Ginger Ade'))
                                  _buildOptionCard(
                                    title: 'GINGER\nADE',
                                    subtitle: '+ 0.00',
                                    value: 'Ginger Ade',
                                    groupValue: sparklingMixer,
                                    onChanged: (v) =>
                                        setState(() => sparklingMixer = v),
                                    color: const Color(0xFFC76B26),
                                    textColor: Colors.white,
                                  ),
                                if (_isSparklingAvailable('Tonic Water'))
                                  _buildOptionCard(
                                    title: 'TONIC\nWATER',
                                    subtitle: '+ 0.00',
                                    value: 'Tonic Water',
                                    groupValue: sparklingMixer,
                                    onChanged: (v) =>
                                        setState(() => sparklingMixer = v),
                                    color: const Color(0xFF007AEC),
                                    textColor: Colors.white,
                                  ),
                              ],
                            ),
                            const Divider(height: 24),
                          ],
                          if (!_usesLibraryOptions && _hasChoiceOfMilk) ...[
                            _buildSectionTitle('Choice of Milk'),
                            Row(
                              children: [
                                if (_isMilkAvailable('Fresh Milk'))
                                  _buildOptionCard(
                                    title: 'FRESH\nMILK',
                                    subtitle: '+ 0.00',
                                    value: 'Fresh Milk',
                                    groupValue: milk,
                                    onChanged: (v) => setState(() => milk = v),
                                    color: const Color(0xFF007AEC),
                                    textColor: Colors.white,
                                  ),
                                if (_isMilkAvailable('Oat Milk'))
                                  _buildOptionCard(
                                    title: 'OAT\nMILK',
                                    subtitle: 'OATSIDE\n+ 3.00',
                                    value: 'Oat Milk',
                                    groupValue: milk,
                                    onChanged: (v) => setState(() => milk = v),
                                    color: const Color(0xFF995C00),
                                    textColor: Colors.white,
                                  ),
                              ],
                            ),
                            const Divider(height: 24),
                          ],
                          if (!_usesLibraryOptions &&
                              _hasChoiceOfSweetness) ...[
                            _buildSectionTitle('Choice of Sweetness'),
                            Row(
                              children: [
                                _buildOptionCard(
                                  title: 'NO\nSUGAR',
                                  subtitle: '+ 0.00',
                                  value: 'No Sugar',
                                  groupValue: sweetness,
                                  onChanged: (v) =>
                                      setState(() => sweetness = v),
                                  color: const Color(0xFF7BDB5C),
                                  textColor: Colors.white,
                                ),
                                _buildOptionCard(
                                  title: 'LESS\nSWEET',
                                  subtitle: '+ 0.00',
                                  value: 'Less Sweet',
                                  groupValue: sweetness,
                                  onChanged: (v) =>
                                      setState(() => sweetness = v),
                                  color: const Color(0xFFFF7A00),
                                  textColor: Colors.white,
                                ),
                              ],
                            ),
                            const SizedBox(height: 8),
                            Row(
                              mainAxisAlignment: MainAxisAlignment.center,
                              children: [
                                SizedBox(
                                  width:
                                      MediaQuery.of(context).size.width * 0.45,
                                  child: _buildOptionCard(
                                    title: 'REGULAR\nSWEET',
                                    subtitle: '+ 0.00',
                                    value: 'Regular Sweet',
                                    groupValue: sweetness,
                                    onChanged: (v) =>
                                        setState(() => sweetness = v),
                                    color: const Color(0xFFD4A017),
                                    textColor: Colors.white,
                                    isExpanded: false,
                                  ),
                                ),
                              ],
                            ),
                            const Divider(height: 24),
                          ],
                          if (!_usesLibraryOptions && _hasIceOption) ...[
                            _buildSectionTitle('Ice Level'),
                            Row(
                              children: [
                                _buildOptionCard(
                                  title: 'LESS\nICE',
                                  subtitle: '+ 0.00',
                                  value: 'Less Ice',
                                  groupValue: iceLevel,
                                  onChanged: (v) =>
                                      setState(() => iceLevel = v),
                                  color: const Color(0xFF6B3AB7),
                                  textColor: Colors.white,
                                ),
                                _buildOptionCard(
                                  title: 'REGULAR\nICE',
                                  subtitle: '+ 0.00',
                                  value: 'Regular Ice',
                                  groupValue: iceLevel,
                                  onChanged: (v) =>
                                      setState(() => iceLevel = v),
                                  color: const Color(0xFFD47A88),
                                  textColor: Colors.white,
                                ),
                              ],
                            ),
                            const Divider(height: 24),
                          ],
                          if (!_usesLibraryOptions && _hasOrderType) ...[
                            _buildSectionTitle('Order Type'),
                            Row(
                              mainAxisAlignment: MainAxisAlignment.center,
                              children: [
                                SizedBox(
                                  width:
                                      MediaQuery.of(context).size.width * 0.45,
                                  child: _buildOptionCard(
                                    title: 'TAKE\nAWAY',
                                    subtitle: '',
                                    value: 'Take Away',
                                    groupValue: orderType,
                                    onChanged: (v) =>
                                        setState(() => orderType = v),
                                    color: const Color(0xFFFF6B5C),
                                    textColor: Colors.white,
                                    isExpanded: false,
                                  ),
                                ),
                              ],
                            ),
                            const Divider(height: 24),
                          ],
                          if (_hasRemarks) ...[
                            _buildSectionTitle('Remarks', required: false),
                            TextField(
                              controller: remarksController,
                              maxLines: 4,
                              textInputAction: TextInputAction.done,
                              onSubmitted: (_) => _dismissKeyboard(),
                              onTapOutside: (_) => _dismissKeyboard(),
                              decoration: InputDecoration(
                                hintText: 'Add your remark',
                                hintStyle: const TextStyle(
                                    fontFamily: 'Afacad',
                                    color: Colors.black38),
                                filled: true,
                                fillColor: Colors.white,
                                border: OutlineInputBorder(
                                  borderRadius: BorderRadius.circular(12),
                                  borderSide: BorderSide(
                                      color:
                                          orangeColor.withValues(alpha: 0.5)),
                                ),
                                enabledBorder: OutlineInputBorder(
                                  borderRadius: BorderRadius.circular(12),
                                  borderSide: BorderSide(
                                      color:
                                          orangeColor.withValues(alpha: 0.5)),
                                ),
                                focusedBorder: OutlineInputBorder(
                                  borderRadius: BorderRadius.circular(12),
                                  borderSide: BorderSide(color: orangeColor),
                                ),
                              ),
                            ),
                            const SizedBox(height: 40),
                          ],
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
        bottomNavigationBar: Container(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
          decoration: BoxDecoration(
            color: Colors.white,
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: 0.05),
                blurRadius: 10,
                offset: const Offset(0, -4),
              ),
            ],
          ),
          child: SafeArea(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text(
                      'Total',
                      style: TextStyle(
                          fontFamily: 'Recoleta',
                          fontSize: 15,
                          fontWeight: FontWeight.bold,
                          color: Colors.black87),
                    ),
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        AnimatedSwitcher(
                          duration: const Duration(milliseconds: 200),
                          child: _showTokenPrice
                              ? TokenPricePair(
                                  key: const ValueKey('totalTokenPrice'),
                                  tokenValue: totalTokenPrice,
                                  tokenFontSize: 12,
                                  tokenColor: Colors.black87,
                                )
                              : Text(
                                  _displayTotalText,
                                  key: const ValueKey('totalRmPrice'),
                                  style: const TextStyle(
                                    fontFamily: 'Afacad',
                                    fontSize: 14,
                                    fontWeight: FontWeight.bold,
                                    color: Colors.black87,
                                  ),
                                ),
                        ),
                        Text(
                          '$estimatedCalories kcal',
                          style: const TextStyle(
                            fontFamily: 'Afacad',
                            fontSize: 13,
                            color: Colors.black54,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Container(
                      decoration: BoxDecoration(
                        border: Border.all(color: orangeColor),
                        borderRadius: BorderRadius.circular(20),
                      ),
                      child: Row(
                        children: [
                          IconButton(
                            icon: const Icon(Icons.remove, size: 18),
                            constraints: const BoxConstraints(
                                minWidth: 36, minHeight: 36),
                            padding: EdgeInsets.zero,
                            color: Colors.black54,
                            onPressed: () {
                              if (quantity > 1) {
                                setState(() => quantity--);
                              }
                            },
                          ),
                          Padding(
                            padding:
                                const EdgeInsets.symmetric(horizontal: 10.0),
                            child: Text(
                              quantity.toString(),
                              style: const TextStyle(
                                  fontFamily: 'Recoleta',
                                  fontSize: 15,
                                  fontWeight: FontWeight.bold),
                            ),
                          ),
                          IconButton(
                            icon: const Icon(Icons.add, size: 18),
                            constraints: const BoxConstraints(
                                minWidth: 36, minHeight: 36),
                            padding: EdgeInsets.zero,
                            color: Colors.black54,
                            onPressed: () {
                              setState(() => quantity++);
                            },
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: ElevatedButton(
                        onPressed: () {
                          final missingGroups = _missingRequiredLibraryGroups();
                          if (missingGroups.isNotEmpty) {
                            AppNotification.showError(
                              context,
                              'Please choose: ${missingGroups.join(', ')}',
                            );
                            return;
                          }
                          final selectedStore = _session.selectedStore;
                          if (selectedStore == null) {
                            AppNotification.showError(
                              context,
                              'Please select a store first.',
                            );
                            return;
                          }

                          CartService.instance.addItem(
                            storeId: selectedStore.id,
                            storeName: selectedStore.name,
                            item: CartItem(
                              id: '${widget.item['code'] ?? _itemName}-${DateTime.now().microsecondsSinceEpoch}',
                              menuItemId:
                                  (widget.item['id'] as num?)?.toInt() ?? 0,
                              menuItemCode:
                                  widget.item['code']?.toString() ?? _itemName,
                              name: _itemName,
                              categoryCode:
                                  widget.item['categoryCode']?.toString(),
                              categoryName: widget.item['category']?.toString(),
                              subcategoryCode:
                                  widget.item['subcategoryCode']?.toString(),
                              subcategoryName:
                                  widget.item['subcategory']?.toString(),
                              productKindCode:
                                  widget.item['productKindCode']?.toString(),
                              productKindName:
                                  widget.item['productKind']?.toString(),
                              imageAssetPath: null,
                              imageUrl: widget.item['image_url']?.toString(),
                              basePriceRm: _itemBasePrice,
                              scheduledPriceId: (widget.item['scheduledPriceId'] as num?)?.toInt(),
                              scheduledPriceName: widget.item['scheduledPriceName'] as String?,
                              tokenPrice: _baseTokenPrice,
                              quantity: quantity,
                              remarks: remarksController.text.trim().isEmpty
                                  ? null
                                  : remarksController.text.trim(),
                              displayDetails: _displayDetails,
                              modifiers: _cartModifiers,
                            ),
                          );

                          AppNotification.showSuccess(
                            context,
                            'Added $quantity x $_itemName to cart!',
                            icon: Icons.shopping_bag_outlined,
                          );
                          InteractiveFillingLoader.showPop(context);
                        },
                        style: ElevatedButton.styleFrom(
                          backgroundColor: orangeColor,
                          padding: const EdgeInsets.symmetric(vertical: 12),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(20),
                          ),
                        ),
                        child: const Text(
                          'ADD TO CART',
                          style: TextStyle(
                            fontFamily: 'Recoleta',
                            fontSize: 14.5,
                            fontWeight: FontWeight.bold,
                            color: Colors.white,
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
