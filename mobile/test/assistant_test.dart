import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smart_factor/core/api/api_client.dart';
import 'package:smart_factor/core/theme.dart';
import 'package:smart_factor/features/assistant/data/assistant_service.dart';
import 'package:smart_factor/features/assistant/presentation/assistant_chat.dart';
import 'package:smart_factor/features/assistant/presentation/assistant_screen.dart';

// The Virtual Assistant (FR-J): it explains and points to the right screen; it never acts.

Widget _app(Widget body) => MaterialApp(theme: buildAppTheme(), home: Scaffold(body: body));

Future<void> _ask(WidgetTester tester, String question) async {
  await tester.enterText(find.byKey(const Key('assistant-input')), question);
  await tester.tap(find.byKey(const Key('assistant-send')));
  await tester.pumpAndSettle();
}

class _Offline implements AssistantService {
  int calls = 0;
  @override
  Future<AssistantReply> ask(String question) async {
    calls += 1;
    throw ApiException.network();
  }
}

void main() {
  test('a reply parses as the API sends it', () {
    final r = AssistantReply.fromApi({
      'intent': 'vat',
      'answer': 'Your VAT wallet has K16,000.00.',
      'details': ['The VAT wallet is a set-aside.'],
      'actions': [
        {'screen': 'vat_payment', 'label': 'Pay VAT'},
        {'screen': 'invoice', 'label': 'Invoice details', 'params': {'mark_id': 'ZRA-MK-000123'}},
      ],
      'sources': ['your VAT wallet'],
      'can_answer': true,
      'refused': false,
      'refer_to': null,
      'estimate': true,
      'disclaimer': 'I explain.',
      'simulated': true,
    });
    expect(r.answer, 'Your VAT wallet has K16,000.00.');
    expect(r.actions.map((a) => a.screen), ['vat_payment', 'invoice']);
    expect(r.actions.last.params['mark_id'], 'ZRA-MK-000123');
    expect(r.estimate, isTrue);
    expect(r.refused, isFalse);
    expect(r.referTo, isNull);
  });

  testWidgets('starts with suggestions; tapping one asks it and shows the answer', (tester) async {
    final service = MockAssistantService();
    await tester.pumpWidget(_app(AssistantChat(service: service, suggestions: AssistantChat.supplierSuggestions)));
    expect(find.text('Ask the assistant'), findsOneWidget);
    expect(find.textContaining('I never pay, approve or decide your tax'), findsOneWidget);

    await tester.tap(find.text("What's in my VAT wallet?"));
    await tester.pumpAndSettle();
    expect(service.asked, ["What's in my VAT wallet?"]);
    expect(find.textContaining('Your VAT wallet has K16,000.00'), findsOneWidget);
    expect(find.text('The VAT wallet is a set-aside, not your final VAT liability.'), findsOneWidget);
    expect(find.text('Ask the assistant'), findsNothing);
  });

  testWidgets('an answer offers its screen as a button, and marks estimates', (tester) async {
    final opened = <String>[];
    await tester.pumpWidget(_app(AssistantChat(
      service: MockAssistantService(),
      suggestions: const [],
      onAction: (a) => opened.add(a.screen),
    )));
    await _ask(tester, 'Can I get financing?');
    expect(find.textContaining('indicative advance of about K80,000.00'), findsOneWidget);
    expect(find.text('Estimate: not a guarantee or an offer.'), findsOneWidget);

    await tester.tap(find.widgetWithText(OutlinedButton, 'Financing'));
    expect(opened, ['financing']);
  });

  testWidgets('Enter on the keyboard sends the question and keeps the keyboard open', (tester) async {
    final service = MockAssistantService();
    await tester.pumpWidget(_app(AssistantChat(service: service, suggestions: const [])));
    await tester.enterText(find.byKey(const Key('assistant-input')), 'Can I get financing?');
    expect(tester.widget<TextField>(find.byKey(const Key('assistant-input'))).keyboardType, TextInputType.text);
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pumpAndSettle();
    expect(service.asked, ['Can I get financing?']);
    expect(tester.widget<TextField>(find.byKey(const Key('assistant-input'))).controller!.text, isEmpty);
    // The box keeps the keyboard, ready for the next question.
    expect(tester.testTextInput.isVisible, isTrue);
  });

  testWidgets('asked to act, it says no and who can help', (tester) async {
    await tester.pumpWidget(_app(AssistantChat(service: MockAssistantService(), suggestions: const [])));
    await _ask(tester, 'Pay my VAT now');
    expect(find.text('Not something I can do'), findsOneWidget);
    expect(find.textContaining("I can't do that for you"), findsOneWidget);
    expect(find.textContaining('Who can help: Smart-Factor support'), findsOneWidget);
  });

  testWidgets("when it can't reach the server it says so, and Try again asks again", (tester) async {
    final service = _Offline();
    await tester.pumpWidget(_app(AssistantChat(service: service, suggestions: const [])));
    await _ask(tester, 'Where is ZRA-MK-000123?');
    expect(find.textContaining("Can't reach Smart-Factor"), findsOneWidget);

    await tester.tap(find.text('Try again'));
    await tester.pumpAndSettle();
    expect(service.calls, 2);
  });

  testWidgets('the conversation survives leaving the chat and coming back', (tester) async {
    final service = MockAssistantService();
    final conversation = AssistantConversation();
    Widget chat() => _app(AssistantChat(service: service, suggestions: const ['Hello'], conversation: conversation));

    await tester.pumpWidget(chat());
    await _ask(tester, "What's in my VAT wallet?");
    await tester.pumpWidget(_app(const Text('another tab')));
    await tester.pumpWidget(chat());
    await tester.pumpAndSettle();
    expect(find.text("What's in my VAT wallet?"), findsOneWidget);
    expect(find.textContaining('Your VAT wallet has K16,000.00'), findsOneWidget);
  });

  testWidgets('buyer: the app-bar button opens the assistant; an answer button leads back', (tester) async {
    await tester.pumpWidget(MaterialApp(
      theme: buildAppTheme(),
      home: Scaffold(appBar: AppBar(actions: [AssistantButton(service: MockAssistantService())])),
    ));
    await tester.tap(find.byTooltip('Assistant'));
    await tester.pumpAndSettle();
    expect(find.byType(AssistantScreen), findsOneWidget);
    expect(find.text('Which invoices need my confirmation?'), findsOneWidget);

    await _ask(tester, 'Pay ZRA-MK-000123 for me');
    await tester.tap(find.widgetWithText(OutlinedButton, 'Home'));
    await tester.pumpAndSettle();
    expect(find.byType(AssistantScreen), findsNothing);
  });
}
