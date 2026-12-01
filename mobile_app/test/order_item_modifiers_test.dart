import 'package:c2_coffee/services/cart_service.dart';
import 'package:c2_coffee/widgets/order_item_modifiers.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('shows fixed temperature alongside modifiers without duplicates',
      (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: OrderItemModifiersView.fromCartModifiers(
          modifiers: const [
            CartModifier(groupName: 'Sweetness', optionName: 'Less Sweet'),
            CartModifier(groupName: 'Milk', optionName: 'Oat/Almond'),
          ],
          displayDetails: 'Cold / Less Sweet / Oat/Almond',
        ),
      ),
    ));

    expect(find.text('Cold', findRichText: true), findsOneWidget);
    expect(
        find.textContaining('Less Sweet', findRichText: true), findsOneWidget);
    expect(
        find.textContaining('Oat/Almond', findRichText: true), findsOneWidget);
  });

  testWidgets('shows details when no modifiers are available', (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: OrderItemModifiersView.fromCartModifiers(
          modifiers: const [],
          displayDetails: 'Hot',
        ),
      ),
    ));
    expect(find.text('Hot', findRichText: true), findsOneWidget);
  });
}
