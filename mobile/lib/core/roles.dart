/// The four user roles (docs/roles-and-auth.md, TD-01).
/// [apiValue] is the value the API and database use.
enum AppRole {
  supplier('supplier', 'Supplier'),
  buyer('buyer', 'Buyer'),
  zamtelAdmin('zamtel_admin', 'Zamtel-Admin'),
  zraAdmin('zra_admin', 'ZRA-Admin');

  const AppRole(this.apiValue, this.label);

  final String apiValue;
  final String label;

  bool get isAdmin => this == zamtelAdmin || this == zraAdmin;

  static AppRole fromApi(String value) => AppRole.values.firstWhere(
        (r) => r.apiValue == value,
        orElse: () => throw FormatException('Unknown role "$value"'),
      );
}
