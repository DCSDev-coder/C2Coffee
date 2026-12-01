import 'package:flutter/material.dart';
import '../services/cart_service.dart';
import '../services/customer_data_service.dart';
import '../utils/app_colors.dart';

class OrderModifierDisplayEntry {
  const OrderModifierDisplayEntry({
    required this.groupName,
    required this.optionName,
  });

  final String groupName;
  final String optionName;
}

/// Displays an order item's selected settings/modifiers as scannable pills
/// with group labels (e.g. "Bean: Dato' Blend") so values like "No" are clear.
class OrderItemModifiersView extends StatelessWidget {
  OrderItemModifiersView({
    super.key,
    required List<CustomerOrderItemModifier> modifiers,
    this.compact = false,
  }) : entries = modifiers
            .map(
              (m) => OrderModifierDisplayEntry(
                groupName: m.groupName,
                optionName: m.optionName,
              ),
            )
            .toList();

  OrderItemModifiersView.fromCartModifiers({
    super.key,
    required List<CartModifier> modifiers,
    String? displayDetails,
    this.compact = false,
  }) : entries = _cartEntries(modifiers, displayDetails);

  static List<OrderModifierDisplayEntry> _cartEntries(
    List<CartModifier> modifiers,
    String? displayDetails,
  ) {
    final entries = modifiers
        .map((m) => OrderModifierDisplayEntry(
              groupName: m.groupName,
              optionName: m.optionName,
            ))
        .toList();
    final shown = modifiers
        .map((m) => m.optionName.trim().toLowerCase())
        .where((name) => name.isNotEmpty)
        .toSet();
    for (final detail in (displayDetails ?? '').split(RegExp(r'\s+/\s+'))) {
      final value = detail.trim();
      if (value.isNotEmpty && shown.add(value.toLowerCase())) {
        entries
            .add(OrderModifierDisplayEntry(groupName: '', optionName: value));
      }
    }
    return entries;
  }

  final List<OrderModifierDisplayEntry> entries;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final visibleModifiers =
        entries.where((m) => m.optionName.trim().isNotEmpty).toList();
    if (visibleModifiers.isEmpty) return const SizedBox.shrink();

    return Padding(
      padding: EdgeInsets.only(top: compact ? 6 : 8),
      child: Wrap(
        spacing: 6,
        runSpacing: 6,
        children: visibleModifiers.map((modifier) {
          final group = modifier.groupName.trim();
          final option = modifier.optionName.trim();
          return Container(
            padding: EdgeInsets.symmetric(
              horizontal: compact ? 8 : 9,
              vertical: compact ? 3.5 : 4.5,
            ),
            decoration: BoxDecoration(
              color: AppColors.surfaceLight,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(
                color: AppColors.primary.withValues(alpha: 0.14),
              ),
            ),
            child: RichText(
              text: TextSpan(
                style: TextStyle(
                  fontFamily: 'Afacad',
                  fontSize: compact ? 12.5 : 13,
                  height: 1.25,
                ),
                children: [
                  if (group.isNotEmpty)
                    TextSpan(
                      text: '$group: ',
                      style: const TextStyle(
                        color: Colors.black54,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  TextSpan(
                    text: option,
                    style: TextStyle(
                      color: AppColors.brandText,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ],
              ),
            ),
          );
        }).toList(),
      ),
    );
  }
}
