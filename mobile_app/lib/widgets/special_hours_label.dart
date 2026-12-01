import 'package:flutter/material.dart';

class SpecialHoursLabel extends StatelessWidget {
  const SpecialHoursLabel({super.key, this.name});

  final String? name;

  @override
  Widget build(BuildContext context) {
    final label = name?.trim();
    if (label == null || label.isEmpty) {
      return Semantics(
        label: 'Loading promotion name',
        child: Container(
          width: 112,
          height: 28,
          decoration: BoxDecoration(
            color: const Color(0xFFE8E8E8),
            borderRadius: BorderRadius.circular(10),
          ),
        ),
      );
    }
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: const Color(0xFFFFF3DF),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Text(
        label,
        style: const TextStyle(
          fontFamily: 'Afacad',
          fontSize: 12.5,
          fontWeight: FontWeight.w700,
          color: Color(0xFF785016),
        ),
      ),
    );
  }
}
