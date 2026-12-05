-- The platform's Zamtel accounts (SIMULATION), matching mock-services/zamtel:
-- the lender's funding account, the escrow buyers pay into, and the lender's
-- repayment account. Supplier wallets are created when they are first used.

insert into wallets (business_id, kind, provider_wallet_ref) values
  (null, 'lender_funding',    'LENDER-FUNDING-001'),
  (null, 'zamtel_collection', 'ZM-ESCROW-001'),
  (null, 'lender_repayment',  'LENDER-REPAY-001')
on conflict (provider_wallet_ref) do nothing;
