-- Demo data. SYNTHETIC ONLY: no real taxpayers, people or phone numbers.
-- Businesses match mock-services/vsdc/src/data/taxpayers.json, so the sign-up
-- TPIN check and the sample invoices line up.

insert into businesses (tpin, name, tpin_status, compliance_status) values
  ('1000000001', 'Kafue Demo Supplies Ltd',        'verified', 'compliant'),
  ('1000000002', 'Lusaka Demo Holdings Plc',       'verified', 'compliant'),
  ('1000000003', 'Ndola Demo Engineering Ltd',     'verified', 'compliant'),
  ('1000000004', 'Kitwe Demo Mining Services Ltd', 'verified', 'compliant'),
  ('1000000005', 'Chipata Demo Foods Ltd',         'verified', 'compliant'),
  ('1000000006', 'Livingstone Demo Logistics Ltd', 'verified', 'compliant'),
  ('1000000007', 'Kasama Demo Hardware Ltd',       'verified', 'compliant'),
  ('1000000009', 'Kabwe Demo Traders Ltd',         'verified', 'non_compliant')
on conflict (tpin) do nothing;

-- The two admin accounts. Admins can't sign up in the app.
-- No PIN is seeded: they stay 'pending' until they set one through an email
-- code, so no PIN or hash ever sits in the repository.
insert into users (role, email, status) values
  ('zamtel_admin', 'zamtel.admin@smart-factor.test', 'pending'),
  ('zra_admin',    'zra.admin@smart-factor.test',    'pending')
on conflict (email) do nothing;
