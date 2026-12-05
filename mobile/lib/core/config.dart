/// App-wide configuration.
///
/// Values come from `--dart-define` at build/run time so no secrets live in Git.
/// Examples:
///   flutter run --dart-define=API_BASE_URL=http://10.0.2.2:4000/api/v1   (Android emulator)
///   flutter run --dart-define=USE_MOCK_AUTH=true                        (no backend)
class AppConfig {
  AppConfig._();

  /// When true, the app uses the in-memory mock auth API (no backend needed).
  static const bool useMockAuth =
      bool.fromEnvironment('USE_MOCK_AUTH', defaultValue: false);

  /// Base URL of the Smart-Factor API (api/ on the backend branch), including /api/v1.
  /// The default suits a desktop build or iOS simulator on the same machine as the API.
  static const String apiBaseUrl =
      String.fromEnvironment('API_BASE_URL', defaultValue: 'http://localhost:4000/api/v1');

  /// How long to wait for the API before showing a "can't reach" error.
  /// 60 s by default: the free Render server sleeps when idle and takes up to
  /// about 50 s to wake on the first request. Override with --dart-define=API_TIMEOUT_SECONDS=15.
  static const Duration apiTimeout = Duration(seconds: int.fromEnvironment('API_TIMEOUT_SECONDS', defaultValue: 60));
}
