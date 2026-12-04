/// Turns what someone typed into the API's amount format: "116000", "116,000.5"
/// and "116000.50" all become "116000.50". Formatting only: the amount itself is
/// never changed or calculated (money is calculated only by the rules engine).
/// Returns null for anything that isn't a positive amount with at most 2 decimals.
String? normaliseAmountInput(String input) {
  final v = input.trim().replaceAll(',', '').replaceAll(' ', '');
  final m = RegExp(r'^(\d{1,13})(?:\.(\d{1,2}))?$').firstMatch(v);
  if (m == null) return null;
  final whole = m.group(1)!.replaceFirst(RegExp(r'^0+(?=\d)'), '');
  final cents = (m.group(2) ?? '').padRight(2, '0');
  final amount = '$whole.$cents';
  return amount == '0.00' ? null : amount;
}
