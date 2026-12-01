import 'package:c2_coffee/services/outlet_hours.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('uses Malaysia day even when the device is elsewhere', () {
    final hours = {
      'tue': {'closed': false, 'open': '06:30', 'close': '22:00'}
    };
    expect(todayOutletHours(hours, now: DateTime.utc(2026, 11, 30, 17)),
        'Today’s hours: 6:30 AM – 10:00 PM');
  });

  test('describes scheduled closed, missing and overnight hours', () {
    final monday = DateTime.utc(2026, 11, 30, 2);
    expect(
        todayOutletHours({
          'mon': {'closed': true}
        }, now: monday),
        'Scheduled closed today');
    expect(todayOutletHours(null, now: monday), 'Today’s hours unavailable');
    expect(
        todayOutletHours({
          'mon': {'open': '22:00', 'close': '02:00'}
        }, now: monday),
        'Today’s hours: 10:00 PM – 2:00 AM (next day)');
    expect(
        todayOutletHours({
          'mon': {'open': 'bad', 'close': '02:00'}
        }, now: monday),
        'Today’s hours unavailable');
  });
}
