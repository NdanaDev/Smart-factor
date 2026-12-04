// Smoke check of every API call the admin web app makes, through the Vite proxy
// (http://localhost:5173/api/v1), checking the fields each screen reads. Run it after
// seed-demo.mjs. Apart from sign-in it only reads.
//
// It SETS BOTH ADMIN PINs to 5827 (first-time setup), so testers can no longer try the
// "First time here? Set your PIN" flow on this database. See README.md for the reset.
// Usage: node smoke-api.mjs [http://localhost:5173/api/v1]
const API = process.argv[2] ?? 'http://localhost:5173/api/v1';
let failures = 0;
const ok = (cond, what) => {
  console.log(`${cond ? '  ✔' : '  ✖'} ${what}`);
  if (!cond) failures++;
};

async function call(method, path, { token, body } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await res.text();
  return { status: res.status, data: t ? JSON.parse(t) : null };
}

async function adminSession(email) {
  const code = (await call('POST', '/auth/email-code', { body: { email } })).data.dev_code;
  const v = (await call('POST', '/auth/verify-email', { body: { email, code } })).data;
  ok(v.role.endsWith('_admin') && v.next_step === 'pin', `${email}: email code → next_step pin`);
  const weak = await call('POST', '/auth/pin', { token: v.signup_token, body: { pin: '1234' } });
  ok(weak.status === 400 || weak.status === 422, `weak PIN 1234 refused (${weak.status} ${weak.data?.error?.code})`);
  const s = await call('POST', '/auth/pin', { token: v.signup_token, body: { pin: '5827' } });
  ok(s.status === 201 && s.data.user.role.endsWith('_admin'), 'PIN set; session issued');
  const login = await call('POST', '/auth/login', { body: { identifier: email, pin: '5827' } });
  ok(login.status === 200 && login.data.refresh_token, 'sign in with email + PIN');
  const wrong = await call('POST', '/auth/login', { body: { identifier: email, pin: '5828' } });
  ok(wrong.status === 401 && wrong.data.error.code === 'PIN_INVALID', 'wrong PIN → 401 PIN_INVALID');
  const r = await call('POST', '/auth/refresh', { body: { refresh_token: login.data.refresh_token } });
  ok(r.status === 200 && r.data.access_token, 'refresh rotates the session');
  return r.data.access_token;
}

console.log('Supplier sign-in is refused by the web app (role check):');
const sup = await call('POST', '/auth/login', { body: { identifier: 'kafue@demo.test', pin: '4829' } });
ok(sup.status === 200 && sup.data.user.role === 'supplier', 'API signs the supplier in; the app must reject role=supplier');
const supToken = sup.data.access_token;
ok((await call('GET', '/oversight', { token: supToken })).status === 403, 'supplier → GET /oversight is 403');

console.log('\nZamtel-Admin:');
const z = await adminSession('zamtel.admin@smart-factor.test');
const d = (await call('GET', '/admin/zamtel/dashboard', { token: z })).data;
ok(d.advances_outstanding && d.act_on && Array.isArray(d.recent), `dashboard: advances ${d.advances_outstanding}, interest ${d.interest_due}, escrow ${d.escrow_balance}, act_on ${JSON.stringify(d.act_on)}`);
for (const tab of ['pending', 'referred', 'approved', 'active', 'declined', 'settled']) {
  const q = (await call('GET', `/admin/lending-queue?tab=${tab}`, { token: z })).data;
  ok(Array.isArray(q.items) && q.items.every((i) => i.supplier?.name && i.advance && 'decision' in i), `lending queue [${tab}]: ${q.items.length} → ${q.items.map((i) => `${i.mark_id}:${i.state}`).join(', ')}`);
}
const col = (await call('GET', '/admin/escrow/collections', { token: z })).data;
ok(col.items.length > 0 && col.items.every((c) => Array.isArray(c.legs)), `escrow: ${col.items.length} collections → ${col.items.map((c) => `${c.mark_id} ${c.amount} [${c.legs.map((l) => `${l.leg}:${l.state}`).join(' ')}]`).join('; ')}`);
const fid = col.items[0]?.financing_id;
const st = (await call('GET', `/admin/settlements/${fid}`, { token: z })).data;
ok(st.offer && st.reconciliation && typeof st.reconciliation.balanced === 'boolean' && Array.isArray(st.collections), `settlement ${st.mark_id}: ${st.state}, reconciliation balanced=${st.reconciliation.balanced}`);
const holds = (await call('GET', '/admin/payout-holds', { token: z })).data;
ok(holds.items.length === 1 && holds.items[0].waiting, `held payouts: ${holds.items.map((h) => `${h.supplier.name} ${h.wallet} waiting legs=${h.waiting.settlement_legs.length} day1=${h.waiting.day_one.length}`).join('; ')}`);
const zf = (await call('GET', '/flags?status=open', { token: z })).data;
ok(zf.items.every((f) => f.assigned_role === 'zamtel_admin'), `payment flags (open): ${zf.items.map((f) => f.rule_code).join(', ') || 'none'}`);
ok((await call('GET', '/flags?assigned_role=zra_admin', { token: z })).status === 403, 'Zamtel-Admin asking for ZRA flags → 403');
const users = (await call('GET', '/admin/users', { token: z })).data;
ok(users.items.length >= 7, `accounts: ${users.items.length} → ${users.items.map((u) => `${u.email}:${u.status}`).join(', ')}`);
const audit = (await call('GET', '/audit?limit=5', { token: z })).data;
ok(audit.items.length === 5 && audit.items[0].hash, `audit: newest ${audit.items.map((e) => e.event_type).join(', ')}`);
const verify = (await call('GET', '/audit/verify', { token: z })).data;
ok(verify.valid === true, `audit chain valid over ${verify.checked} events`);
const zn = (await call('GET', '/notifications', { token: z })).data;
ok(Array.isArray(zn.items) && typeof zn.unread_count === 'number', `notifications: ${zn.items.length}, unread ${zn.unread_count}`);
ok((await call('GET', '/oversight', { token: z })).status === 403, 'Zamtel-Admin → GET /oversight is 403 (ZRA only)');

console.log('\nZRA-Admin:');
const r = await adminSession('zra.admin@smart-factor.test');
const o = (await call('GET', '/oversight', { token: r })).data;
ok(o.invoices && o.financing && o.vat && o.compliance && o.flags?.open_by_rule && o.audit, `oversight: invoices ${o.invoices.registered}, financed ${o.invoices.financed_value}, VAT ${o.vat.allocated}, open flags ${o.flags.open}, pending TPINs ${o.compliance.tpin_pending_review}`);
const vat = (await call('GET', '/oversight/vat', { token: r })).data;
ok(vat.totals && Array.isArray(vat.items), `VAT: ${vat.items.map((v) => `${v.name} set aside ${v.vat_allocated} paid ${v.vat_paid} late=${v.late}`).join('; ')}`);
const late = (await call('GET', '/oversight/vat?late=true&as_of=2027-02-20', { token: r })).data;
ok(Array.isArray(late.items), `VAT as of 2027-02-20, late only: ${late.items.length}`);
const biz = (await call('GET', '/admin/zra/businesses', { token: r })).data;
ok(biz.items.every((b) => b.vsdc && 'needs_review' in b), `businesses: ${biz.items.map((b) => `${b.name} ${b.tpin_status}/${b.compliance_status}${b.needs_review ? ' NEEDS REVIEW' : ''}`).join('; ')}`);
const cn = (await call('GET', '/admin/zra/credit-note-reviews', { token: r })).data;
ok(Array.isArray(cn.items), `credit-note reviews: ${cn.items.length}`);
const rf = (await call('GET', '/flags?status=open', { token: r })).data;
ok(rf.items.length > 0, `all open flags: ${rf.items.map((f) => `${f.rule_code}→${f.assigned_role}`).join(', ')}`);
const one = (await call('GET', `/flags/${rf.items[0].id}`, { token: r })).data;
ok(one.id === rf.items[0].id && one.details, `flag detail ${one.rule_code}: because=${one.details.because ?? '(none)'}`);
ok((await call('GET', '/admin/lending-queue?tab=referred', { token: r })).status === 200, 'ZRA-Admin can read the lending queue');
ok((await call('GET', '/admin/payout-holds', { token: r })).status === 403, 'ZRA-Admin → held payouts is 403 (Zamtel only)');
ok((await call('POST', '/admin/users', { token: r, body: { email: 'x@y.test', tpin: '1000000004' } })).status === 403, 'ZRA-Admin can\'t create accounts (403)');
const rn = (await call('GET', '/notifications', { token: r })).data;
ok(typeof rn.unread_count === 'number', `notifications: ${rn.items.length}, unread ${rn.unread_count} → ${rn.items.map((n) => n.title).slice(0, 3).join(' | ')}`);

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
