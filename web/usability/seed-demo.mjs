// Fills a fresh local backend with realistic activity for manual usability testing of the
// admin web app. Uses the API only (as the mobile app would). Leaves the two seeded admin
// accounts untouched so the tester can do the first-time PIN setup.
// Usage: node seed-demo.mjs [http://localhost:4000/api/v1]

const API = process.argv[2] ?? 'http://localhost:4000/api/v1';
const PIN = '4829';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;

async function call(method, path, { token, body, headers = {} } = {}, expect) {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (expect && res.status !== expect) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 300)}`);
  return { status: res.status, data };
}

async function until(read, check, what, ms = 30000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await read();
    if (check(last)) return last;
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${what}: ${JSON.stringify(last).slice(0, 200)}`);
}

async function signUp(role, email, phone, tpin) {
  const code = (await call('POST', '/auth/email-code', { body: { email, role } }, 202)).data.dev_code;
  const st = (await call('POST', '/auth/verify-email', { body: { email, code } }, 200)).data.signup_token;
  const pc = (await call('POST', '/auth/phone-code', { token: st, body: { phone } }, 202)).data.dev_code;
  await call('POST', '/auth/verify-phone', { token: st, body: { phone, code: pc } }, 200);
  await call('POST', '/auth/business', { token: st, body: { tpin } }, 200);
  await call('POST', '/auth/business/confirm', { token: st, body: { tpin } }, 200);
  const s = (await call('POST', '/auth/pin', { token: st, body: { pin: PIN } }, 201)).data;
  console.log(`  ${role.padEnd(8)} ${email} (TPIN ${tpin})`);
  return s.access_token;
}

const addInvoice = (t, mark_id, buyer_tpin, gross_amount) => call('POST', '/invoices', { token: t, body: { mark_id, buyer_tpin, gross_amount } });
const confirm = (t, m) => call('POST', `/invoices/${m}/decision`, { token: t, body: { decision: 'confirmed', delivery_confirmed: true } }, 200);
const commit = (t, m, due_date) => call('POST', `/invoices/${m}/commitment`, { token: t, body: due_date ? { due_date } : {} }, 200);
const finance = async (t, m) => { const d = (await call('POST', '/financing', { token: t, body: { mark_id: m, accept: true, consent: true }, headers: { 'Idempotency-Key': `fin-${m}` } }, 201)).data; return { financing_id: d.financing_id ?? d.financing?.financing_id }; };
const financing = async (t, id) => (await call('GET', `/financing/${id}`, { token: t }, 200)).data;
const pay = (t, m, wallet) => call('POST', `/invoices/${m}/payment`, { token: t, body: { payer_wallet: wallet }, headers: { 'Idempotency-Key': `pay-${m}` } }, 202);

const addDays = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

console.log('Signing up suppliers and buyers (PIN 4829 for all):');
const kafue = await signUp('supplier', 'kafue@demo.test', '+260971000001', '1000000001');
const ndola = await signUp('supplier', 'ndola@demo.test', '+260971000003', '1000000003');
const lusaka = await signUp('buyer', 'lusaka@demo.test', '+260971000002', '1000000002');
const kitwe = await signUp('buyer', 'kitwe@demo.test', '+260971000004', '1000000004');
const kabwe = await signUp('buyer', 'kabwe@demo.test', '+260971000009', '1000000009');

console.log('\n1. ZRA-MK-000125 (Kafue → Lusaka, K50,000): financed, paid by the buyer, settled');
await addInvoice(kafue, 'ZRA-MK-000125', '1000000002', '50000.00');
await confirm(lusaka, 'ZRA-MK-000125');
await commit(lusaka, 'ZRA-MK-000125');
let f = await finance(kafue, 'ZRA-MK-000125');
f = await until(() => financing(kafue, f.financing_id), (x) => x.state === 'awaiting_buyer_payment', 'Day 1 for 000125');
await pay(lusaka, 'ZRA-MK-000125', 'ZM-WAL-260971000002');
await until(() => financing(kafue, f.financing_id), (x) => x.state === 'settled', '000125 settled');
n++;

console.log('2. ZRA-MK-000123 (Kafue → Lusaka, K116,000): financed, awaiting buyer payment (for the live credit-note demo)');
await addInvoice(kafue, 'ZRA-MK-000123', '1000000002', '116000.00');
await confirm(lusaka, 'ZRA-MK-000123');
await commit(lusaka, 'ZRA-MK-000123');
f = await finance(kafue, 'ZRA-MK-000123');
await until(() => financing(kafue, f.financing_id), (x) => x.state === 'awaiting_buyer_payment', 'Day 1 for 000123');
n++;

console.log('3. ZRA-MK-000124 (Ndola → Kitwe, K29,000): due in 10 days; supplier changes payout wallet → HELD; buyer pays');
await addInvoice(ndola, 'ZRA-MK-000124', '1000000004', '29000.00');
await confirm(kitwe, 'ZRA-MK-000124');
await commit(kitwe, 'ZRA-MK-000124', addDays(10));
f = await finance(ndola, 'ZRA-MK-000124');
const f124 = f.financing_id;
await until(() => financing(ndola, f124), (x) => x.state === 'awaiting_buyer_payment', 'Day 1 for 000124');
const otp = (await call('POST', '/wallets/payout/code', { token: ndola }, 202)).data.dev_code;
const changed = (await call('PUT', '/wallets/payout', { token: ndola, body: { wallet_number: '0957000333', otp } }, 200)).data;
console.log(`   payout wallet now ${changed.wallet} (${changed.status})`);
await pay(kitwe, 'ZRA-MK-000124', 'ZM-WAL-260971000004');
await until(() => financing(ndola, f124), (x) => x.payouts.some((p) => p.leg === 'lender_repayment' && p.state === 'completed'), 'lender repaid on 000124');
n++;

console.log('4. ZRA-MK-000127 (Kafue → Lusaka, K1,044,000): unusually large → flagged; financing referred');
await addInvoice(kafue, 'ZRA-MK-000127', '1000000002', '1044000.00');
await confirm(lusaka, 'ZRA-MK-000127');
await commit(lusaka, 'ZRA-MK-000127');
f = await finance(kafue, 'ZRA-MK-000127');
await until(() => financing(kafue, f.financing_id), (x) => ['referred', 'approved', 'advance_disbursed', 'awaiting_buyer_payment'].includes(x.state), 'lender answer for 000127');
n++;

console.log('5. ZRA-MK-000128 (Ndola → Kabwe, K46,400): buyer not tax compliant → financing declined');
await addInvoice(ndola, 'ZRA-MK-000128', '1000000009', '46400.00');
const kc = await call('POST', '/invoices/ZRA-MK-000128/decision', { token: kabwe, body: { decision: 'confirmed', delivery_confirmed: true } });
if (kc.status === 200) {
  await commit(kabwe, 'ZRA-MK-000128');
  f = await finance(ndola, 'ZRA-MK-000128');
  await until(() => financing(ndola, f.financing_id), (x) => ['declined', 'failed'].includes(x.state), 'decline for 000128');
} else {
  console.log(`   (buyer could not confirm: ${kc.data?.error?.code}; left as verified)`);
}
n++;

console.log('6. ZRA-MK-000126 (Kafue → Lusaka, K69,600): added; the buyer asked a question');
await addInvoice(kafue, 'ZRA-MK-000126', '1000000002', '69600.00');
await call('POST', '/invoices/ZRA-MK-000126/decision', { token: lusaka, body: { decision: 'clarification_requested', reason: 'Please send the delivery note for the second batch.' } }, 200);
n++;

console.log('7. ZRA-MK-000129: signature fails at ZRA → verification failed');
const bad = await addInvoice(kafue, 'ZRA-MK-000129', '1000000002', '23200.00');
console.log(`   → ${bad.status} ${bad.data?.error?.code ?? bad.data?.status}`);
n++;

console.log(`\nDone: ${n} scenarios. Suppliers and buyers use PIN ${PIN}. The admins have no PIN yet.`);
