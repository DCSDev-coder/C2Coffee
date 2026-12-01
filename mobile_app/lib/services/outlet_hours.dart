const _dayKeys = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const _dayNames = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

class OutletDayHours {
  const OutletDayHours({
    required this.dayKey,
    required this.dayLabel,
    required this.hoursLabel,
    required this.isToday,
    required this.isClosed,
  });

  final String dayKey;
  final String dayLabel;
  final String hoursLabel;
  final bool isToday;
  final bool isClosed;
}

String? _formatOutletTime(dynamic value) {
  if (value is! String) return null;
  final match = RegExp(r'^(\d{2}):(\d{2})$').firstMatch(value);
  if (match == null) return null;
  final hour = int.parse(match.group(1)!);
  final minute = int.parse(match.group(2)!);
  if (hour > 23 || minute > 59) return null;
  return '${hour % 12 == 0 ? 12 : hour % 12}:${match.group(2)} ${hour < 12 ? 'AM' : 'PM'}';
}

String? _formatDayRange(dynamic entry) {
  if (entry is! Map) return null;
  if (entry['closed'] == true) return 'Closed';
  final open = _formatOutletTime(entry['open']);
  final close = _formatOutletTime(entry['close']);
  if (open == null || close == null || entry['open'] == entry['close']) {
    return null;
  }
  final overnight =
      (entry['close'] as String).compareTo(entry['open'] as String) < 0;
  return '$open – $close${overnight ? ' (next day)' : ''}';
}

/// Displays the regular schedule in Malaysia time, independently of live status.
String todayOutletHours(Map<String, dynamic>? hours, {DateTime? now}) {
  final malaysia =
      (now ?? DateTime.now()).toUtc().add(const Duration(hours: 8));
  final entry = hours?[_dayKeys[malaysia.weekday - 1]];
  if (entry is! Map) return 'Today’s hours unavailable';
  if (entry['closed'] == true) return 'Scheduled closed today';
  final range = _formatDayRange(entry);
  if (range == null) return 'Today’s hours unavailable';
  return 'Today’s hours: $range';
}

/// Returns the 7-day schedule ordered Monday–Sunday in Malaysia time.
List<OutletDayHours> weeklyOutletHours(
  Map<String, dynamic>? hours, {
  DateTime? now,
}) {
  final malaysia =
      (now ?? DateTime.now()).toUtc().add(const Duration(hours: 8));
  final todayIndex = malaysia.weekday - 1;
  return List.generate(_dayKeys.length, (index) {
    final key = _dayKeys[index];
    final entry = hours?[key];
    final isClosed = entry is Map && entry['closed'] == true;
    final range = _formatDayRange(entry);
    return OutletDayHours(
      dayKey: key,
      dayLabel: _dayNames[index],
      hoursLabel: range ?? 'Unavailable',
      isToday: index == todayIndex,
      isClosed: isClosed,
    );
  });
}
