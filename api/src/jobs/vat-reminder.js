import { money } from '../lib/notify.js';

// VAT reminder (docs/backend-design.md §5). Runs daily, and acts only from the
// reminder day (the 15th) to the 17th: every supplier with VAT still available in their
// VAT wallet (balance minus payments on their way) is reminded to pay it
// before the 18th. One reminder per supplier per month, however often it runs.

export function createVatReminderJob({ db, notifier, reminderDay = 15, today = () => new Date().toISOString().slice(0, 10) }) {
  return {
    /** @param asOf  'YYYY-MM-DD' to run as of another day (demos, tests); default today. */
    async run({ asOf = null } = {}) {
      const date = asOf ?? today();
      // From the reminder day to the 17th, so one missed run doesn't cost the month's reminder (the dedupe below keeps it to one).
      const dayOfMonth = Number(date.slice(8, 10));
      if (dayOfMonth < reminderDay || dayOfMonth > 17) return { skipped: `reminders go out from day ${reminderDay} to the 17th`, reminded: [] };
      const period = date.slice(0, 7);
      const reminded = [];
      await db.withTransaction(async (client) => {
        const { rows } = await client.query(
          `SELECT w.business_id, b.name,
                  (SELECT coalesce(sum(CASE t.direction WHEN 'credit' THEN t.amount_ngwee ELSE -t.amount_ngwee END), 0)
                     FROM wallet_transactions t WHERE t.wallet_id = w.id)
                  - (SELECT coalesce(sum(amount_ngwee), 0) FROM vat_payments p WHERE p.wallet_id = w.id AND p.status = 'pending')
                  AS available_ngwee
             FROM wallets w JOIN businesses b ON b.id = w.business_id
            WHERE w.kind = 'supplier_vat' AND w.status <> 'closed'
              AND NOT EXISTS (SELECT 1 FROM notifications n
                               WHERE n.recipient_business = w.business_id AND n.kind = 'vat_reminder' AND n.data ->> 'period' = $1)
            ORDER BY b.name`, [period]);
        for (const r of rows) {
          if (BigInt(r.available_ngwee) <= 0n) continue;
          await notifier.send(client, {
            to: { business: r.business_id }, kind: 'vat_reminder',
            title: 'Pay your VAT before the 18th',
            body: `${money(r.available_ngwee)} is set aside in your VAT wallet. Pay it from the VAT wallet screen.`,
            data: { period, available: money(r.available_ngwee) },
          });
          reminded.push(r.name);
        }
      });
      return { period, reminded };
    },
  };
}
