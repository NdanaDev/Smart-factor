import 'package:flutter/material.dart';

/// Colours from docs/ui-mockup.html. Screens use these names, never raw hex.
class AppColors {
  AppColors._();

  static const teal = Color(0xFF00796B);
  static const tealDark = Color(0xFF004D40);
  static const tealLight = Color(0xFFE0F2F1);
  static const tealMid = Color(0xFFB2DFDB);

  static const ink = Color(0xFF1C1B1F);
  static const muted = Color(0xFF5F6368);
  static const line = Color(0xFFE3E3E3);
  static const background = Color(0xFFF4F6F6);
  static const fieldBorder = Color(0xFF9E9E9E);

  static const simBg = Color(0xFFFFE0B2);
  static const simBorder = Color(0xFFE65100);
  static const simText = Color(0xFFBF360C);
  static const simNoteText = Color(0xFF5D2A00);

  static const ok = Color(0xFF2E7D32);
  static const okLight = Color(0xFFE8F5E9);
  static const info = Color(0xFF1565C0);
  static const infoLight = Color(0xFFE3F2FD);
  static const warn = Color(0xFFB26A00);
  static const warnLight = Color(0xFFFFF4E0);
  static const bad = Color(0xFFC62828);
  static const badLight = Color(0xFFFFEBEE);
  static const hold = Color(0xFF6A1B9A);
  static const holdLight = Color(0xFFF3E5F5);
  static const review = Color(0xFF283593);
  static const reviewLight = Color(0xFFE8EAF6);
}

/// Material 3 with a teal seed, styled to match the mockup:
/// pill buttons, outlined fields, thin dividers.
ThemeData buildAppTheme() {
  final scheme = ColorScheme.fromSeed(
    seedColor: AppColors.teal,
    primary: AppColors.teal,
    error: AppColors.bad,
    surface: Colors.white,
  );
  const pill = StadiumBorder();
  const buttonPadding = EdgeInsets.symmetric(vertical: 14, horizontal: 20);
  const buttonText = TextStyle(fontWeight: FontWeight.w600, fontSize: 15);

  return ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    scaffoldBackgroundColor: Colors.white,
    dividerColor: AppColors.line,
    appBarTheme: const AppBarTheme(
      backgroundColor: Colors.white,
      foregroundColor: AppColors.ink,
      elevation: 0,
      scrolledUnderElevation: 0,
      titleTextStyle: TextStyle(fontSize: 18, fontWeight: FontWeight.w600, color: AppColors.ink),
      shape: Border(bottom: BorderSide(color: AppColors.line)),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        shape: pill,
        padding: buttonPadding,
        textStyle: buttonText,
        disabledBackgroundColor: const Color(0xFFE0E0E0),
        disabledForegroundColor: const Color(0xFF9E9E9E),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        shape: pill,
        padding: buttonPadding,
        textStyle: buttonText,
        foregroundColor: AppColors.teal,
        side: const BorderSide(color: Color(0xFF79747E)),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(6)),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(6),
        borderSide: const BorderSide(color: AppColors.fieldBorder),
      ),
      floatingLabelStyle: const TextStyle(color: AppColors.teal),
      hintStyle: const TextStyle(color: AppColors.fieldBorder),
    ),
    navigationBarTheme: const NavigationBarThemeData(
      backgroundColor: Color(0xFFFAFAFA),
      indicatorColor: AppColors.tealLight,
    ),
  );
}
