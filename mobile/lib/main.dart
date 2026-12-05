import 'package:flutter/material.dart';

import 'core/api/api_client.dart';
import 'core/app_services.dart';
import 'core/config.dart';
import 'core/theme.dart';
import 'features/assistant/data/assistant_service.dart';
import 'features/auth/data/auth_api.dart';
import 'features/auth/data/auth_controller.dart';
import 'features/auth/data/auth_models.dart';
import 'features/auth/data/http_auth_api.dart';
import 'features/auth/data/mock_auth_api.dart';
import 'features/auth/data/token_store.dart';
import 'features/auth/presentation/login_screen.dart';
import 'features/auth/presentation/signup_email_screen.dart';
import 'features/buyer/data/buyer_service.dart';
import 'features/buyer/data/http_buyer_service.dart';
import 'features/buyer/data/mock_buyer_service.dart';
import 'features/financing/data/financing_service.dart';
import 'features/financing/data/http_financing_service.dart';
import 'features/financing/data/mock_financing_service.dart';
import 'features/home/role_home.dart';

void main() {
  // Flutter must be started before anything uses a plugin: restore() below reads
  // secure storage. Without this the app hangs on its loading screen on a real device.
  WidgetsFlutterBinding.ensureInitialized();
  final client = ApiClient(baseUrl: AppConfig.apiBaseUrl, timeout: AppConfig.apiTimeout);
  final AuthApi api = AppConfig.useMockAuth ? MockAuthApi() : HttpAuthApi(client);
  final TokenStore store = AppConfig.useMockAuth ? MemoryTokenStore() : SecureTokenStore();
  final auth = AuthController(api: api, store: store)..restore();

  // Mock mode keeps one simulated buyer service per TPIN, so decisions last for the app run.
  final mockBuyers = <String, MockBuyerService>{};
  BuyerService buyerServiceFor(Profile profile) => AppConfig.useMockAuth
      ? mockBuyers.putIfAbsent(profile.business?.tpin ?? '', () => MockBuyerService(buyerTpin: profile.business?.tpin ?? ''))
      : HttpBuyerService(client,
          accessToken: auth.accessToken,
          // The buyer's Zamtel Money wallet (SIMULATION), like the supplier's: ZM-WAL- + phone digits.
          payerWallet: 'ZM-WAL-${(profile.user.phone ?? '').replaceAll(RegExp(r'\D'), '')}');

  // Module 3: one simulated financing service per supplier in mock mode, so an accepted offer lasts.
  final mockFinancing = <String, MockFinancingService>{};
  FinancingService financingServiceFor(Profile profile) => AppConfig.useMockAuth
      ? mockFinancing.putIfAbsent(profile.business?.tpin ?? '', MockFinancingService.new)
      : HttpFinancingService(client, accessToken: auth.accessToken);

  // The Virtual Assistant answers from the API's rules; the mock has a few canned answers.
  AssistantService assistantServiceFor(Profile profile) =>
      AppConfig.useMockAuth ? MockAssistantService() : HttpAssistantService(client, accessToken: auth.accessToken);

  runApp(SmartFactorApp(
    auth: auth,
    buyerServiceFor: buyerServiceFor,
    financingServiceFor: financingServiceFor,
    assistantServiceFor: assistantServiceFor,
  ));
}

class SmartFactorApp extends StatelessWidget {
  const SmartFactorApp({
    super.key,
    required this.auth,
    required this.buyerServiceFor,
    this.financingServiceFor,
    this.assistantServiceFor,
  });

  final AuthController auth;
  final BuyerService Function(Profile profile) buyerServiceFor;

  /// Defaults to the in-memory mock (tests).
  final FinancingService Function(Profile profile)? financingServiceFor;

  /// Defaults to the canned mock (tests).
  final AssistantService Function(Profile profile)? assistantServiceFor;

  @override
  Widget build(BuildContext context) {
    return AuthScope(
      controller: auth,
      child: AppServices(
        buyerServiceFor: buyerServiceFor,
        financingServiceFor: financingServiceFor ?? (_) => MockFinancingService(),
        assistantServiceFor: assistantServiceFor ?? (_) => MockAssistantService(),
        child: MaterialApp(
          title: 'Smart-Factor',
          debugShowCheckedModeBanner: false,
          theme: buildAppTheme(),
          home: const AuthGate(),
        ),
      ),
    );
  }
}

/// The first route. Shows the role's home when signed in; otherwise sign-up,
/// or the login screen if this person has signed in before on this run.
class AuthGate extends StatefulWidget {
  const AuthGate({super.key});

  @override
  State<AuthGate> createState() => _AuthGateState();
}

class _AuthGateState extends State<AuthGate> {
  bool _wasSignedIn = false;

  @override
  Widget build(BuildContext context) {
    final auth = AuthScope.of(context);
    switch (auth.status) {
      case AuthStatus.restoring:
        return const Scaffold(body: Center(child: CircularProgressIndicator()));
      case AuthStatus.signedIn:
        _wasSignedIn = true;
        return RoleHome(key: ValueKey(auth.session!.user.id), session: auth.session!);
      case AuthStatus.signedOut:
        return _wasSignedIn ? const LoginScreen(notice: "You're signed out.") : const SignupEmailScreen();
    }
  }
}
