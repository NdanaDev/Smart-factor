import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smart_factor/features/admin/presentation/admin_home.dart';
import 'package:smart_factor/features/auth/data/auth_controller.dart';
import 'package:smart_factor/features/auth/data/mock_auth_api.dart';
import 'package:smart_factor/features/auth/data/token_store.dart';
import 'package:smart_factor/features/auth/presentation/login_screen.dart';
import 'package:smart_factor/features/auth/presentation/signup_email_screen.dart';
import 'package:smart_factor/features/buyer/data/mock_buyer_service.dart';
import 'package:smart_factor/features/buyer/presentation/buyer_home.dart';
import 'package:smart_factor/features/supplier/presentation/supplier_home.dart';
import 'package:smart_factor/main.dart';

void main() {
  late MockAuthApi api;
  late AuthController auth;

  Future<void> launch(WidgetTester tester) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 2.6;
    addTearDown(tester.view.reset);
    api = MockAuthApi();
    auth = AuthController(api: api, store: MemoryTokenStore());
    await auth.restore();
    await tester.pumpWidget(SmartFactorApp(
      auth: auth,
      buyerServiceFor: (profile) => MockBuyerService(buyerTpin: profile.business?.tpin ?? ''),
    ));
    await tester.pumpAndSettle();
  }

  Future<void> typePin(WidgetTester tester, String pin) async {
    for (final d in pin.split('')) {
      await tester.tap(find.byKey(Key('key-$d')));
      await tester.pump();
    }
    await tester.pumpAndSettle();
  }

  Future<void> signUpSupplier(WidgetTester tester) async {
    expect(find.byType(SignupEmailScreen), findsOneWidget);
    await tester.enterText(find.byKey(const Key('email')), 'mwila@kafuedemo.co.zm');
    await tester.tap(find.text('Send code'));
    await tester.pumpAndSettle();

    expect(find.text('Check your email'), findsOneWidget);
    expect(find.text('Development build: your code is 123456'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('code-input')), '123456');
    await tester.pumpAndSettle();

    expect(find.text('Your phone number'), findsOneWidget);
    expect(find.text('SIMULATION'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('phone')), '0977 123 456');
    await tester.tap(find.text('Send code'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('sms-code')), '123456');
    await tester.pump();
    await tester.tap(find.text('Continue'));
    await tester.pumpAndSettle();

    expect(find.text('Your business'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('tpin')), '1000000001');
    await tester.tap(find.text('Check TPIN'));
    await tester.pumpAndSettle();
    expect(find.text('Kafue Demo Supplies Ltd'), findsOneWidget);
    expect(find.text('Is this you?'), findsOneWidget);
    await tester.tap(find.text("Yes, that's my business"));
    await tester.pumpAndSettle();

    expect(find.text('Choose a PIN'), findsOneWidget);
    await typePin(tester, '4821');
    expect(find.text('Enter the same PIN again to confirm it.'), findsOneWidget);
    await typePin(tester, '4821');

    expect(find.text("You're verified"), findsOneWidget);
    await tester.tap(find.text('Go to my dashboard'));
    await tester.pumpAndSettle();
  }

  Future<void> signOut(WidgetTester tester) async {
    await tester.tap(find.byKey(const Key('account')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('sign-out')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('confirm-sign-out')));
    await tester.pumpAndSettle();
  }

  testWidgets('a supplier signs up, lands on the supplier home, signs out and back in', (tester) async {
    await launch(tester);
    await signUpSupplier(tester);

    expect(find.byType(SupplierHome), findsOneWidget);
    expect(find.text('Kafue Demo Supplies Ltd'), findsOneWidget);
    expect(find.text('Operating wallet'), findsOneWidget);
    expect(find.text('VAT wallet'), findsOneWidget);

    await signOut(tester);
    expect(find.byType(LoginScreen), findsOneWidget);
    expect(find.text("You're signed out."), findsOneWidget);
    expect(auth.session, isNull);
    expect(api.liveSessions, 0);

    await tester.enterText(find.byKey(const Key('identifier')), '0977123456');
    await typePin(tester, '4821');
    expect(find.byType(SupplierHome), findsOneWidget);
  });

  testWidgets('PINs that do not match start the PIN over', (tester) async {
    await launch(tester);
    // An admin goes straight from the email code to the PIN.
    await tester.enterText(find.byKey(const Key('email')), 'zra.admin@smart-factor.test');
    await tester.tap(find.text('Send code'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('code-input')), '123456');
    await tester.pumpAndSettle();

    await typePin(tester, '4821');
    await typePin(tester, '4822');
    expect(find.text("The PINs don't match. Choose your PIN again."), findsOneWidget);
    expect(find.text("You'll use this 4-digit PIN to sign in."), findsOneWidget);
  });

  testWidgets('a wrong PIN shows the error and clears the dots', (tester) async {
    await launch(tester);
    await tester.tap(find.text('I already have an account'));
    await tester.pumpAndSettle();
    expect(find.text('Phone number'), findsOneWidget);   // phone first; email is an option
    await tester.tap(find.text('Use email instead'));
    await tester.pumpAndSettle();
    expect(find.text('Email'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('identifier')), 'nobody@example.test');
    await typePin(tester, '4821');
    expect(find.text('The phone number, email or PIN is wrong'), findsOneWidget);
    expect(find.byType(LoginScreen), findsOneWidget);
  });

  testWidgets('a seeded admin sets a PIN and gets the admin dashboard', (tester) async {
    await launch(tester);
    await tester.enterText(find.byKey(const Key('email')), 'zamtel.admin@smart-factor.test');
    await tester.tap(find.text('Send code'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('code-input')), '123456');
    await tester.pumpAndSettle();

    expect(find.text('Choose a PIN'), findsOneWidget);
    await typePin(tester, '7395');
    await typePin(tester, '7395');
    expect(find.text("You're all set"), findsOneWidget);
    await tester.tap(find.text('Go to my dashboard'));
    await tester.pumpAndSettle();

    expect(find.byType(AdminHome), findsOneWidget);
    // On a phone the menu, with the role name, is folded into the drawer: open it.
    await tester.tap(find.byTooltip('Open navigation menu'));
    await tester.pumpAndSettle();
    expect(find.text('Zamtel-Admin'), findsWidgets);
  });

  testWidgets('a buyer lands on the buyer home', (tester) async {
    await launch(tester);
    await tester.tap(find.text("I'm a buyer"));
    await tester.enterText(find.byKey(const Key('email')), 'chanda@lusakademo.co.zm');
    await tester.tap(find.text('Send code'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('code-input')), '123456');
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('phone')), '0966111222');
    await tester.tap(find.text('Send code'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('sms-code')), '123456');
    await tester.pump();
    await tester.tap(find.text('Continue'));
    await tester.pumpAndSettle();

    // A supplier's TPIN is refused for a buyer, with a reason.
    await tester.enterText(find.byKey(const Key('tpin')), '1000000001');
    await tester.tap(find.text('Check TPIN'));
    await tester.pumpAndSettle();
    expect(find.textContaining('ZRA has this TPIN as a supplier'), findsOneWidget);
    expect(find.text("Yes, that's my business"), findsNothing);
    await tester.tap(find.text('No, re-enter TPIN'));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('tpin')), '1000000002');
    await tester.tap(find.text('Check TPIN'));
    await tester.pumpAndSettle();
    await tester.tap(find.text("Yes, that's my business"));
    await tester.pumpAndSettle();
    await typePin(tester, '2580');
    await typePin(tester, '2580');
    await tester.tap(find.text('Go to my dashboard'));
    await tester.pumpAndSettle();

    expect(find.byType(BuyerHome), findsOneWidget);
    expect(find.text('Lusaka Demo Holdings Plc'), findsOneWidget);
  });
}
