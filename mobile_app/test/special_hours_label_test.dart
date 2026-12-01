import 'package:c2_coffee/widgets/special_hours_label.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('uses the schedule name and shows a placeholder when missing', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: Column(children: [
      SpecialHoursLabel(name: 'Afternoon Treat'),
      SpecialHoursLabel(name: '  '),
    ])));
    expect(find.text('Afternoon Treat'), findsOneWidget);
    expect(find.text('Special Hours'), findsNothing);
    expect(find.bySemanticsLabel('Loading promotion name'), findsOneWidget);
  });
}
