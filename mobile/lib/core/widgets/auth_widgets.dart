import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../theme.dart';

/// Sign-up progress: five segments (email, code, phone, business, PIN).
class StepBar extends StatelessWidget {
  const StepBar({super.key, required this.done, this.total = 5});

  final int done;
  final int total;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      label: 'Step $done of $total',
      child: Row(
        children: [
          for (var i = 0; i < total; i++) ...[
            if (i > 0) const SizedBox(width: 4),
            Expanded(
              child: Container(
                height: 4,
                decoration: BoxDecoration(
                  color: i < done ? AppColors.teal : AppColors.line,
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// Muted explanatory text.
class SubText extends StatelessWidget {
  const SubText(this.text, {super.key, this.align});

  final String text;
  final TextAlign? align;

  @override
  Widget build(BuildContext context) =>
      Text(text, textAlign: align, style: const TextStyle(color: AppColors.muted, fontSize: 14, height: 1.45));
}

class ErrorText extends StatelessWidget {
  const ErrorText(this.text, {super.key, this.align});

  final String? text;
  final TextAlign? align;

  @override
  Widget build(BuildContext context) {
    if (text == null) return const SizedBox.shrink();
    return Text(text!,
        textAlign: align,
        style: const TextStyle(color: AppColors.bad, fontSize: 13),
        semanticsLabel: 'Error: $text');
  }
}

/// Dev-only hint when the API returns the code (AUTH_DEV_CODES=true). Never shown in production,
/// because the production API never sends `dev_code`.
class DevCodeHint extends StatelessWidget {
  const DevCodeHint(this.code, {super.key});

  final String? code;

  @override
  Widget build(BuildContext context) {
    if (code == null) return const SizedBox.shrink();
    return Text('Development build: your code is $code',
        textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted, fontSize: 12));
  }
}

/// A body that scrolls on small screens but keeps the buttons at the bottom
/// (the mockup's `.push` area) when there is room.
class AuthBody extends StatelessWidget {
  const AuthBody({super.key, required this.children, required this.actions});

  final List<Widget> children;
  final List<Widget> actions;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: LayoutBuilder(
        builder: (context, constraints) => SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: ConstrainedBox(
            constraints: BoxConstraints(minHeight: constraints.maxHeight - 40),
            child: IntrinsicHeight(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  ...children.expand((w) => [w, const SizedBox(height: 14)]),
                  const Spacer(),
                  ...actions.expand((w) => [w, const SizedBox(height: 10)]),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Six boxes for a one-time code, backed by one hidden text field so paste and
/// autofill work. Calls [onCompleted] when all six digits are in.
class CodeBoxes extends StatefulWidget {
  const CodeBoxes({super.key, required this.controller, this.onCompleted, this.length = 6, this.autofocus = true, this.hasError = false});

  final TextEditingController controller;
  final ValueChanged<String>? onCompleted;
  final int length;
  final bool autofocus;
  final bool hasError;

  @override
  State<CodeBoxes> createState() => _CodeBoxesState();
}

class _CodeBoxesState extends State<CodeBoxes> {
  final _focus = FocusNode();

  @override
  void initState() {
    super.initState();
    widget.controller.addListener(_changed);
    _focus.addListener(_changed);
  }

  @override
  void dispose() {
    widget.controller.removeListener(_changed);
    _focus.dispose();
    super.dispose();
  }

  void _changed() {
    setState(() {});
    final code = widget.controller.text;
    if (code.length == widget.length) widget.onCompleted?.call(code);
  }

  @override
  Widget build(BuildContext context) {
    final code = widget.controller.text;
    return GestureDetector(
      onTap: () => _focus.requestFocus(),
      child: Stack(
        alignment: Alignment.center,
        children: [
          // The real input: invisible, but it gets the keyboard, paste and autofill.
          Opacity(
            opacity: 0,
            child: TextField(
              key: const Key('code-input'),
              controller: widget.controller,
              focusNode: _focus,
              autofocus: widget.autofocus,
              keyboardType: TextInputType.number,
              autofillHints: const [AutofillHints.oneTimeCode],
              inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(widget.length)],
              showCursor: false,
            ),
          ),
          IgnorePointer(
            child: Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                for (var i = 0; i < widget.length; i++)
                  Container(
                    width: 44,
                    height: 52,
                    margin: const EdgeInsets.symmetric(horizontal: 3),
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: Colors.white,
                      borderRadius: BorderRadius.circular(6),
                      border: Border.all(
                        color: widget.hasError
                            ? AppColors.bad
                            : (_focus.hasFocus && i == code.length.clamp(0, widget.length - 1))
                                ? AppColors.teal
                                : AppColors.fieldBorder,
                        width: (_focus.hasFocus && i == code.length.clamp(0, widget.length - 1)) ? 2 : 1,
                      ),
                    ),
                    child: Text(i < code.length ? code[i] : '',
                        style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w600)),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// Four PIN dots, filled as digits are entered.
class PinDots extends StatelessWidget {
  const PinDots({super.key, required this.filled, this.length = 4, this.hasError = false});

  final int filled;
  final int length;
  final bool hasError;

  @override
  Widget build(BuildContext context) {
    final colour = hasError ? AppColors.bad : AppColors.teal;
    return Semantics(
      label: '$filled of $length digits entered',
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          for (var i = 0; i < length; i++)
            Container(
              width: 16,
              height: 16,
              margin: const EdgeInsets.symmetric(horizontal: 9),
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: i < filled ? colour : Colors.transparent,
                border: Border.all(color: colour, width: 2),
              ),
            ),
        ],
      ),
    );
  }
}

/// On-screen number pad for the PIN. The PIN never goes in a text field,
/// so the keyboard can't learn or suggest it.
class PinKeypad extends StatelessWidget {
  const PinKeypad({super.key, required this.onDigit, required this.onBackspace, this.enabled = true});

  final ValueChanged<String> onDigit;
  final VoidCallback onBackspace;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    Widget key(String label, {VoidCallback? onTap, Widget? child, String? semantics}) => Expanded(
          child: Padding(
            padding: const EdgeInsets.all(4),
            child: Material(
              color: label.isEmpty && child == null ? Colors.transparent : const Color(0xFFF5F5F5),
              borderRadius: BorderRadius.circular(10),
              child: InkWell(
                key: label.isEmpty ? null : Key('key-$label'),
                borderRadius: BorderRadius.circular(10),
                onTap: enabled ? onTap : null,
                child: SizedBox(
                  height: 54,
                  child: Center(
                    child: child ??
                        Text(label, semanticsLabel: semantics, style: const TextStyle(fontSize: 22, color: AppColors.ink)),
                  ),
                ),
              ),
            ),
          ),
        );

    Widget digit(String d) => key(d, onTap: () => onDigit(d));

    return Column(
      children: [
        Row(children: [digit('1'), digit('2'), digit('3')]),
        Row(children: [digit('4'), digit('5'), digit('6')]),
        Row(children: [digit('7'), digit('8'), digit('9')]),
        Row(children: [
          key(''),
          digit('0'),
          key('back',
              onTap: onBackspace,
              child: const Icon(Icons.backspace_outlined, color: AppColors.ink, semanticLabel: 'Delete')),
        ]),
      ],
    );
  }
}

/// Logo block used on the first sign-up screen and the login screen.
class BrandHeader extends StatelessWidget {
  const BrandHeader({super.key, required this.title, this.subtitle});

  final String title;
  final String? subtitle;

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        const SizedBox(height: 16),
        Container(
          width: 64,
          height: 64,
          decoration: BoxDecoration(color: AppColors.tealLight, borderRadius: BorderRadius.circular(18)),
          child: const Icon(Icons.receipt_long, size: 34, color: AppColors.tealDark),
        ),
        const SizedBox(height: 12),
        Text(title, textAlign: TextAlign.center, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w600)),
        if (subtitle != null) ...[
          const SizedBox(height: 4),
          SubText(subtitle!, align: TextAlign.center),
        ],
      ],
    );
  }
}
