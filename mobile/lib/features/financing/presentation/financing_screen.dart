import 'package:flutter/material.dart';

import '../../../core/theme.dart';
import '../../../core/widgets/app_banner.dart';
import '../../../core/widgets/simulation.dart';
import '../../../core/widgets/status_chip.dart';
import '../../buyer/data/buyer_invoice.dart' show formatDate, formatKwacha;
import '../data/financing_models.dart';
import '../data/financing_service.dart';

/// "Get paid" tracking for one financing (docs/ui-mockup.html, "5 – 8"):
/// the status timeline from request to settled, then where the money went.
/// Approval is not disbursement, and the buyer paying is not yet settled.
class FinancingScreen extends StatefulWidget {
  const FinancingScreen({super.key, required this.service, required this.financingId, this.initial});

  final FinancingService service;
  final String financingId;

  /// Shown straight away (e.g. just after Accept) while the latest is fetched.
  final Financing? initial;

  @override
  State<FinancingScreen> createState() => _FinancingScreenState();
}

class _FinancingScreenState extends State<FinancingScreen> {
  Financing? _financing;
  String? _error;
  bool _loading = false;

  @override
  void initState() {
    super.initState();
    _financing = widget.initial;
    _refresh();
  }

  Future<void> _refresh() async {
    setState(() => _loading = true);
    try {
      final f = await widget.service.financing(widget.financingId);
      if (mounted) {
        setState(() {
          _financing = f;
          _error = null;
        });
      }
    } on FinancingException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final f = _financing;
    return Scaffold(
      appBar: AppBar(
        title: Text(f == null ? 'Financing' : 'Financing · ${f.markId}'),
        actions: const [SimulationAction()],
      ),
      body: f == null
          ? Center(child: _error != null ? Text(_error!) : const CircularProgressIndicator())
          : RefreshIndicator(
              onRefresh: _refresh,
              child: ListView(
                padding: const EdgeInsets.all(16),
                children: [
                  Row(children: [
                    Expanded(
                      child: Text(formatKwacha(f.invoiceTotal), style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
                    ),
                    StatusChip(f.state.label, tone: _tone(f.state)),
                  ]),
                  if (_loading) const Padding(padding: EdgeInsets.only(top: 8), child: LinearProgressIndicator(minHeight: 2)),
                  if (_error != null) ...[const SizedBox(height: 8), AppBanner.text(_error!, kind: BannerKind.bad)],
                  const SizedBox(height: 12),
                  ..._notice(f),
                  if (f.state == FinancingState.settled && f.breakdown != null)
                    _Settled(financing: f)
                  else
                    _Timeline(financing: f),
                  const SizedBox(height: 16),
                  _Offer(financing: f),
                ],
              ),
            ),
    );
  }

  List<Widget> _notice(Financing f) {
    final banner = switch (f.state) {
      FinancingState.declined => AppBanner.text(
          'The financing partner declined this request${f.decisionReason == null ? '' : ': ${f.decisionReason}'}. '
          'Nothing was paid, and you can try again later.',
          kind: BannerKind.bad),
      FinancingState.referred || FinancingState.underReview => AppBanner.text(
          'Under review${f.decisionReason == null ? '' : ': ${f.decisionReason}'}. '
          'A person is looking at this request; we\'ll update it here.',
          kind: BannerKind.info),
      FinancingState.onHold => AppBanner.text(
          'On hold for review, for example after a credit note or a change of payout wallet. '
          'Your buyer can still pay; payouts wait until the review is done.',
          kind: BannerKind.hold),
      FinancingState.failed => AppBanner.text('This request could not be completed. Nothing was paid to you.', kind: BannerKind.bad),
      FinancingState.overdue => AppBanner.text(
          'The due date has passed and the buyer hasn\'t paid in full. Nothing is taken from you automatically.',
          kind: BannerKind.warn),
      _ => null,
    };
    return banner == null ? const [] : [banner, const SizedBox(height: 12)];
  }

  static ChipTone _tone(FinancingState s) => switch (s) {
        FinancingState.settled => ChipTone.ok,
        FinancingState.declined || FinancingState.failed => ChipTone.bad,
        FinancingState.onHold => ChipTone.hold,
        FinancingState.referred || FinancingState.underReview => ChipTone.review,
        FinancingState.overdue => ChipTone.warn,
        _ => ChipTone.teal,
      };
}

/// The main path, ticked up to the current state.
class _Timeline extends StatelessWidget {
  const _Timeline({required this.financing});

  final Financing financing;

  @override
  Widget build(BuildContext context) {
    final f = financing;
    final o = f.offer;
    final steps = [
      ('Requested', null),
      ('Approved', null),
      ('Advance paid', '${formatKwacha(o.operating)} → operating · ${formatKwacha(o.vatSetAside)} → VAT wallet'),
      ('Awaiting buyer payment', 'Due ${formatDate(o.dueDate)}'),
      ('Payment received', f.collected == '0.00' ? null : '${formatKwacha(f.collected)} received'),
      ('Settling', null),
      ('Settled', null),
    ];
    final current = f.progressStep;
    return Column(children: [
      for (var i = 0; i < steps.length; i++)
        _Step(
          title: steps[i].$1,
          detail: steps[i].$2,
          done: current >= 0 && i < current || f.state == FinancingState.settled,
          current: i == current && f.state != FinancingState.settled,
          last: i == steps.length - 1,
        ),
      if (f.payouts.isNotEmpty) ...[
        const SizedBox(height: 8),
        for (final p in f.payouts)
          ListTile(
            dense: true,
            contentPadding: EdgeInsets.zero,
            title: Text(p.toSupplier ? 'To you' : 'To the financing partner'),
            subtitle: p.state == 'failed' ? const Text('Payout failed; it will be retried') : null,
            trailing: Text('${formatKwacha(p.amount)} · ${p.state}'),
          ),
      ],
    ]);
  }
}

class _Step extends StatelessWidget {
  const _Step({required this.title, required this.done, required this.current, required this.last, this.detail});

  final String title;
  final String? detail;
  final bool done;
  final bool current;
  final bool last;

  @override
  Widget build(BuildContext context) {
    final color = done ? AppColors.teal : (current ? AppColors.info : AppColors.line);
    return IntrinsicHeight(
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Column(children: [
          Icon(done ? Icons.check_circle : (current ? Icons.radio_button_checked : Icons.radio_button_unchecked), color: color, size: 20),
          if (!last) Expanded(child: Container(width: 2, color: done ? AppColors.teal : AppColors.line)),
        ]),
        const SizedBox(width: 10),
        Expanded(
          child: Padding(
            padding: const EdgeInsets.only(bottom: 14),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title, style: TextStyle(fontWeight: current ? FontWeight.w700 : FontWeight.w500, color: done || current ? AppColors.ink : AppColors.muted)),
              if (detail != null && (done || current))
                Text(detail!, style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
            ]),
          ),
        ),
      ]),
    );
  }
}

/// Settled: where the invoice money went, with the totals check from reconcile().
class _Settled extends StatelessWidget {
  const _Settled({required this.financing});

  final Financing financing;

  @override
  Widget build(BuildContext context) {
    final f = financing;
    final b = f.breakdown!;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      AppBanner.text('Settled. Your buyer paid ${formatKwacha(f.collected)} into the Zamtel escrow.', kind: BannerKind.ok),
      const SizedBox(height: 12),
      _line('Buyer paid (escrow)', formatKwacha(f.collected), strong: true),
      for (final p in f.payouts)
        _line(p.toSupplier ? '→ You' : '→ Financing partner (advance + interest)', formatKwacha(p.amount)),
      const Divider(height: 24),
      _line('Your total from this invoice', formatKwacha(b.supplierTotal), strong: true),
      _line('VAT allocation (restricted)', formatKwacha(b.vatAllocated)),
      _line('Interest', formatKwacha(b.interest)),
      const SizedBox(height: 8),
      Text(
        f.balanced
            ? '${formatKwacha(b.supplierTotal)} + ${formatKwacha(b.vatAllocated)} VAT + ${formatKwacha(b.interest)} interest '
                '= ${formatKwacha(f.invoiceTotal)} ✓'
            : 'The records don\'t add up; a Zamtel-Admin has been asked to check them.',
        style: TextStyle(color: f.balanced ? AppColors.ok : AppColors.bad, fontWeight: FontWeight.w600, fontSize: 13),
      ),
    ]);
  }

  Widget _line(String label, String value, {bool strong = false}) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Row(children: [
          Expanded(child: Text(label, style: TextStyle(fontWeight: strong ? FontWeight.w600 : FontWeight.w400))),
          Text(value, style: TextStyle(fontWeight: strong ? FontWeight.w700 : FontWeight.w500)),
        ]),
      );
}

class _Offer extends StatelessWidget {
  const _Offer({required this.financing});

  final Financing financing;

  @override
  Widget build(BuildContext context) {
    final o = financing.offer;
    TableRow row(String label, String value) => TableRow(children: [
          Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Text(label, style: const TextStyle(color: AppColors.muted))),
          Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Text(value, textAlign: TextAlign.right)),
        ]);
    return ExpansionTile(
      tilePadding: EdgeInsets.zero,
      title: const Text('Terms of this advance', style: TextStyle(fontWeight: FontWeight.w600)),
      children: [
        Table(children: [
          row('Advance', formatKwacha(o.advance)),
          row('Interest', formatKwacha(o.interest)),
          row('Repayment from the buyer\'s payment', formatKwacha(o.repayment)),
          row('Due', '${formatDate(o.dueDate)} · ${o.termDays} days'),
        ]),
        const SizedBox(height: 6),
        Align(alignment: Alignment.centerLeft, child: Text(o.termsNote, style: const TextStyle(color: AppColors.muted, fontSize: 12))),
      ],
    );
  }
}
