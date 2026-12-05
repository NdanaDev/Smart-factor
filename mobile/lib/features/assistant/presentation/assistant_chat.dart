import 'package:flutter/material.dart';

import '../../../core/api/api_client.dart';
import '../../../core/theme.dart';
import '../data/assistant_service.dart';

/// The Virtual Assistant (FR-J): questions in, plain-language answers out, with
/// buttons to the right screen. It explains; it never pays, approves or decides
/// tax. Every answer and figure comes from POST /assistant/ask.
class AssistantChat extends StatefulWidget {
  const AssistantChat({super.key, required this.service, required this.suggestions, this.onAction, this.conversation});

  final AssistantService service;

  /// Starter questions for this role, shown before the first question.
  final List<String> suggestions;

  /// Opens the screen an answer points to. Without it, no buttons are shown.
  final void Function(AssistantAction action)? onAction;

  /// Keeps the questions and answers while the chat is off screen (another tab).
  /// Without it, the conversation lasts as long as this widget.
  final AssistantConversation? conversation;

  static const supplierSuggestions = [
    'What do I need to do now?',
    'Can I get financing?',
    "What's in my VAT wallet?",
    'How much cash can I expect?',
    'How do I add an invoice?',
    'What is escrow?',
  ];

  static const buyerSuggestions = [
    'Which invoices need my confirmation?',
    'What do I need to do now?',
    'What do I owe and when?',
    'How do I pay an invoice?',
    'What is a payment commitment?',
  ];

  @override
  State<AssistantChat> createState() => _AssistantChatState();
}

/// The questions and answers so far. Held by the screen that owns the chat.
class AssistantConversation {
  final List<AssistantMessage> messages = [];
}

class AssistantMessage {
  AssistantMessage.question(this.text) : reply = null, error = null;
  AssistantMessage.reply(AssistantReply this.reply) : text = reply.answer, error = null;
  AssistantMessage.error(String this.error) : text = error, reply = null;

  final String text;
  final AssistantReply? reply;
  final String? error;

  bool get mine => reply == null && error == null;
}

class _AssistantChatState extends State<AssistantChat> {
  final _input = TextEditingController();
  final _scroll = ScrollController();
  late final AssistantConversation _conversation = widget.conversation ?? AssistantConversation();
  List<AssistantMessage> get _messages => _conversation.messages;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    if (_messages.isNotEmpty) _toBottom(animate: false);
  }

  @override
  void dispose() {
    _input.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _ask(String question) async {
    final q = question.trim();
    if (q.isEmpty || _busy) return;
    _input.clear();
    setState(() {
      _messages.add(AssistantMessage.question(q));
      _busy = true;
    });
    _toBottom();
    AssistantMessage answer;
    try {
      answer = AssistantMessage.reply(await widget.service.ask(q));
    } on ApiException catch (e) {
      answer = AssistantMessage.error(e.message);
    } catch (_) {
      answer = AssistantMessage.error('Something went wrong. Try again.');
    }
    if (!mounted) return;
    setState(() {
      _messages.add(answer);
      _busy = false;
    });
    _toBottom();
  }

  void _toBottom({bool animate = true}) => WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!_scroll.hasClients) return;
        final end = _scroll.position.maxScrollExtent;
        if (animate) {
          _scroll.animateTo(end, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
        } else {
          _scroll.jumpTo(end);
        }
      });

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        const _Notice(),
        Expanded(
          child: _messages.isEmpty
              ? _Welcome(suggestions: widget.suggestions, onAsk: _ask)
              : ListView.builder(
                  controller: _scroll,
                  padding: const EdgeInsets.fromLTRB(12, 12, 12, 4),
                  itemCount: _messages.length + (_busy ? 1 : 0),
                  itemBuilder: (context, i) {
                    if (i == _messages.length) return const _Typing();
                    final m = _messages[i];
                    if (m.mine) return _Question(m.text);
                    if (m.error != null) return _ErrorBubble(m.error!, onRetry: () => _ask(_lastQuestion()));
                    return _Answer(m.reply!, onAction: widget.onAction);
                  },
                ),
        ),
        _Composer(controller: _input, busy: _busy, onSend: () => _ask(_input.text)),
      ],
    );
  }

  String _lastQuestion() => _messages.lastWhere((m) => m.mine, orElse: () => AssistantMessage.question('')).text;
}

class _Notice extends StatelessWidget {
  const _Notice();

  @override
  Widget build(BuildContext context) => Container(
        width: double.infinity,
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
        color: AppColors.tealLight,
        child: const Row(children: [
          Icon(Icons.info_outline, size: 16, color: AppColors.tealDark),
          SizedBox(width: 8),
          Expanded(
            child: Text(
              'I explain your records and how the app works. I never pay, approve or decide your tax.',
              style: TextStyle(fontSize: 12, color: AppColors.tealDark),
            ),
          ),
        ]),
      );
}

class _Welcome extends StatelessWidget {
  const _Welcome({required this.suggestions, required this.onAsk});

  final List<String> suggestions;
  final void Function(String) onAsk;

  @override
  Widget build(BuildContext context) => ListView(
        padding: const EdgeInsets.all(20),
        children: [
          const SizedBox(height: 12),
          const Icon(Icons.chat_bubble_outline, size: 40, color: AppColors.teal),
          const SizedBox(height: 10),
          const Text('Ask the assistant',
              textAlign: TextAlign.center, style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
          const SizedBox(height: 6),
          const Text(
            'About an invoice (with its Mark ID), your cash, VAT or financing, or "how do I …".',
            textAlign: TextAlign.center,
            style: TextStyle(color: AppColors.muted),
          ),
          const SizedBox(height: 18),
          Wrap(
            alignment: WrapAlignment.center,
            spacing: 8,
            runSpacing: 8,
            children: [for (final s in suggestions) ActionChip(label: Text(s), onPressed: () => onAsk(s))],
          ),
        ],
      );
}

class _Question extends StatelessWidget {
  const _Question(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Align(
        alignment: Alignment.centerRight,
        child: Container(
          constraints: const BoxConstraints(maxWidth: 300),
          margin: const EdgeInsets.only(bottom: 10, left: 48),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: const BoxDecoration(
            color: AppColors.teal,
            borderRadius: BorderRadius.only(
              topLeft: Radius.circular(16),
              topRight: Radius.circular(16),
              bottomLeft: Radius.circular(16),
              bottomRight: Radius.circular(4),
            ),
          ),
          child: Text(text, style: const TextStyle(color: Colors.white)),
        ),
      );
}

class _Answer extends StatelessWidget {
  const _Answer(this.reply, {this.onAction});

  final AssistantReply reply;
  final void Function(AssistantAction)? onAction;

  @override
  Widget build(BuildContext context) {
    final refused = reply.refused;
    final border = refused ? const Color(0xFFFFB74D) : AppColors.line;
    final background = refused ? const Color(0xFFFFF8E1) : Colors.white;
    return Align(
      alignment: Alignment.centerLeft,
      child: Container(
        constraints: const BoxConstraints(maxWidth: 320),
        margin: const EdgeInsets.only(bottom: 10, right: 32),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: background,
          border: Border.all(color: border),
          borderRadius: const BorderRadius.only(
            topLeft: Radius.circular(16),
            topRight: Radius.circular(16),
            bottomLeft: Radius.circular(4),
            bottomRight: Radius.circular(16),
          ),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (refused)
              const Padding(
                padding: EdgeInsets.only(bottom: 6),
                child: Row(children: [
                  Icon(Icons.block, size: 16, color: Color(0xFFE65100)),
                  SizedBox(width: 6),
                  Text('Not something I can do',
                      style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: Color(0xFFE65100))),
                ]),
              ),
            Text(reply.answer),
            for (final d in reply.details)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  const Text('•  ', style: TextStyle(color: AppColors.muted)),
                  Expanded(child: Text(d, style: const TextStyle(fontSize: 13))),
                ]),
              ),
            if (reply.estimate)
              const Padding(
                padding: EdgeInsets.only(top: 8),
                child: Text('Estimate: not a guarantee or an offer.',
                    style: TextStyle(fontSize: 12, fontStyle: FontStyle.italic, color: AppColors.muted)),
              ),
            if (reply.referTo != null)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text('Who can help: ${reply.referTo}', style: const TextStyle(fontSize: 12, color: AppColors.muted)),
              ),
            if (onAction != null && reply.actions.isNotEmpty) ...[
              const SizedBox(height: 8),
              Wrap(spacing: 8, runSpacing: 4, children: [
                for (final a in reply.actions)
                  OutlinedButton(
                    style: OutlinedButton.styleFrom(
                      visualDensity: VisualDensity.compact,
                      padding: const EdgeInsets.symmetric(horizontal: 12),
                    ),
                    onPressed: () => onAction!(a),
                    child: Text(a.label),
                  ),
              ]),
            ],
          ],
        ),
      ),
    );
  }
}

class _ErrorBubble extends StatelessWidget {
  const _ErrorBubble(this.message, {required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) => Align(
        alignment: Alignment.centerLeft,
        child: Container(
          constraints: const BoxConstraints(maxWidth: 320),
          margin: const EdgeInsets.only(bottom: 10, right: 32),
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: const Color(0xFFFFEBEE),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(message),
            TextButton(onPressed: onRetry, child: const Text('Try again')),
          ]),
        ),
      );
}

class _Typing extends StatelessWidget {
  const _Typing();

  @override
  Widget build(BuildContext context) => const Align(
        alignment: Alignment.centerLeft,
        child: Padding(
          padding: EdgeInsets.all(12),
          child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)),
        ),
      );
}

class _Composer extends StatelessWidget {
  const _Composer({required this.controller, required this.busy, required this.onSend});

  final TextEditingController controller;
  final bool busy;
  final VoidCallback onSend;

  @override
  Widget build(BuildContext context) => SafeArea(
        top: false,
        child: Container(
          padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
          decoration: const BoxDecoration(border: Border(top: BorderSide(color: AppColors.line))),
          child: Row(children: [
            Expanded(
              child: TextField(
                key: const Key('assistant-input'),
                controller: controller,
                maxLength: 500,
                minLines: 1,
                maxLines: 4,
                // A plain text keyboard: Enter sends. (A multi-line one would add a new line.)
                // Long questions still wrap, up to four lines.
                keyboardType: TextInputType.text,
                textInputAction: TextInputAction.send,
                // onEditingComplete (not onSubmitted) keeps the keyboard open for the next question.
                onEditingComplete: onSend,
                decoration: const InputDecoration(
                  hintText: 'Ask a question',
                  counterText: '',
                  isDense: true,
                ),
              ),
            ),
            const SizedBox(width: 4),
            IconButton.filled(
              key: const Key('assistant-send'),
              tooltip: 'Send',
              onPressed: busy ? null : onSend,
              icon: const Icon(Icons.send),
            ),
          ]),
        ),
      );
}
