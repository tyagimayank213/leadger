-- FamilyFlow: proposed database design (PostgreSQL 16). DESIGN DRAFT FOR REVIEW, not a migration.
-- Rules that matter most:
--  * every financial row belongs to exactly one space (a family's, or one person's)
--  * money is numeric(19,4), never floating point; + is a debit, - is a credit
--  * a transaction can only become 'posted' if its entries sum to zero; after that it is frozen
--  * a movement between two spaces is two balanced transactions joined by a transfers row

-- ===== Identity and access =====
create table users (
  id uuid primary key default gen_random_uuid(), email text unique, mobile text unique,
  password_hash text not null, full_name text not null, locale text not null default 'en-IN',
  is_super_admin boolean not null default false,
  status text not null default 'active' check (status in ('active','suspended','deletion_requested')),
  mfa_secret_encrypted bytea, mfa_enabled_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (email is not null or mobile is not null));
create table user_sessions (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references users,
  family_token uuid not null, refresh_token_hash text not null unique, device_name text,
  expires_at timestamptz not null, rotated_at timestamptz, revoked_at timestamptz,
  created_at timestamptz not null default now());
create table user_devices (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references users,
  platform text not null check (platform in ('android','ios','web')), push_token text unique,
  created_at timestamptz not null default now());
create table families (
  id uuid primary key default gen_random_uuid(), name text not null, currency char(3) not null default 'INR',
  timezone text not null default 'Asia/Kolkata', month_start_day int not null default 1 check (month_start_day between 1 and 28),
  status text not null default 'active', created_by uuid not null references users, created_at timestamptz not null default now());
create table roles (
  id uuid primary key default gen_random_uuid(), family_id uuid references families, -- null = built-in role
  name text not null, unique nulls not distinct (family_id, name));
create table permissions (code text primary key, description text not null);
create table role_permissions (
  role_id uuid not null references roles, permission_code text not null references permissions, primary key (role_id, permission_code));
create table family_members (
  id uuid primary key default gen_random_uuid(), family_id uuid not null references families,
  user_id uuid references users,  -- null = managed profile for someone without a login
  display_name text not null, role_id uuid not null references roles,
  status text not null default 'active' check (status in ('active','left')), joined_at timestamptz not null default now(),
  unique (family_id, user_id));
create table member_permission_overrides (
  member_id uuid not null references family_members, permission_code text not null references permissions,
  allowed boolean not null, primary key (member_id, permission_code));
create table family_invitations (
  id uuid primary key default gen_random_uuid(), family_id uuid not null references families,
  contact text not null, role_id uuid not null references roles, member_id uuid references family_members,
  token_hash text not null unique, expires_at timestamptz not null, accepted_at timestamptz, invited_by uuid not null references users);

-- ===== Spaces and privacy =====
create table spaces (
  id uuid primary key default gen_random_uuid(), kind text not null check (kind in ('family','personal')),
  family_id uuid unique references families, owner_user_id uuid unique references users,
  currency char(3) not null default 'INR',
  check ((kind='family' and family_id is not null and owner_user_id is null) or (kind='personal' and owner_user_id is not null and family_id is null)));
create table sharing_grants (  -- a person chooses to share; revocable at any time
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces,
  family_id uuid not null references families, member_id uuid references family_members, -- null = whole family
  level text not null check (level in ('totals','full_read')), granted_at timestamptz not null default now(), revoked_at timestamptz);
create table support_access_grants (  -- super admin access: owner approves, time limited, audited
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, admin_user_id uuid not null references users,
  reason text not null, approved_by uuid references users, approved_at timestamptz, expires_at timestamptz not null, revoked_at timestamptz);

-- ===== Accounts and ledger =====
create table ledger_accounts (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces,
  code text not null, name text not null, class text not null check (class in ('asset','liability','equity','income','expense')),
  currency char(3) not null default 'INR', unique (id, space_id), unique (space_id, code));
create table accounts (  -- what people see: cash, bank, card, wallet
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces,
  ledger_account_id uuid not null unique, name text not null,
  type text not null check (type in ('cash','savings','current','credit_card','wallet','investment','other')),
  institution text, last4 char(4), currency char(3) not null default 'INR',
  custodian_member_id uuid references family_members,  -- who physically holds family cash
  status text not null default 'active' check (status in ('active','closed')), opened_on date not null, created_at timestamptz not null default now(),
  unique (id, space_id), foreign key (ledger_account_id, space_id) references ledger_accounts (id, space_id));
create table account_ownership (  -- named or joint holders; does not decide visibility
  account_id uuid not null, space_id uuid not null, member_id uuid references family_members, user_id uuid references users,
  holder_type text not null check (holder_type in ('primary','joint')), id uuid primary key default gen_random_uuid(),
  foreign key (account_id, space_id) references accounts (id, space_id));
create table account_balances (
  ledger_account_id uuid primary key, space_id uuid not null, balance numeric(19,4) not null default 0, updated_at timestamptz not null default now(),
  foreign key (ledger_account_id, space_id) references ledger_accounts (id, space_id));
create table transaction_categories (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, parent_id uuid references transaction_categories,
  name text not null, kind text not null check (kind in ('income','expense')), archived_at timestamptz, unique (id, space_id));
create table contacts (  -- people outside the app who lend, borrow or join a committee
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, name text not null, ledger_account_id uuid references ledger_accounts);
create table transactions (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, number bigint generated always as identity unique,
  type text not null check (type in ('opening','income','expense','transfer','card_payment','loan_payment','committee','held_money','adjustment','reversal')),
  status text not null default 'draft' check (status in ('draft','pending_approval','posted','rejected')),
  occurred_at timestamptz not null, description text not null, notes text, currency char(3) not null default 'INR',
  amount numeric(19,4) not null check (amount > 0), reverses_id uuid unique references transactions,
  created_by uuid not null references users, updated_by uuid references users, posted_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique (id, space_id));
create index on transactions (space_id, occurred_at desc);
create table transaction_entries (
  id uuid primary key default gen_random_uuid(), transaction_id uuid not null, space_id uuid not null, ledger_account_id uuid not null,
  category_id uuid, amount numeric(19,4) not null check (amount <> 0),
  foreign key (transaction_id, space_id) references transactions (id, space_id),
  foreign key (ledger_account_id, space_id) references ledger_accounts (id, space_id),
  foreign key (category_id, space_id) references transaction_categories (id, space_id));
create index on transaction_entries (ledger_account_id); create index on transaction_entries (transaction_id);
create table transfers (  -- joins the two sides when money crosses between spaces
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('contribution','allotment','held_money_set_aside','held_money_spend','held_money_settle','advance','advance_return','reimbursement')),
  from_space_id uuid not null references spaces, to_space_id uuid not null references spaces, amount numeric(19,4) not null check (amount > 0),
  from_transaction_id uuid unique references transactions, to_transaction_id uuid unique references transactions,
  status text not null check (status in ('awaiting_approval','awaiting_recipient','complete','rejected')), created_at timestamptz not null default now(),
  check (from_space_id <> to_space_id));
create table held_money_receipts (  -- family money sitting with a member; visible to the family
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, member_id uuid not null references family_members,
  transaction_id uuid not null references transactions, received_on date not null, source text not null, amount numeric(19,4) not null check (amount > 0),
  location_label text, notes text);  -- the member decides what the label says, e.g. "Bank"
create table held_money_movements (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, receipt_id uuid not null references held_money_receipts,
  transaction_id uuid not null references transactions, kind text not null check (kind in ('family_expense','transfer_to_family','returned')), amount numeric(19,4) not null check (amount > 0));
create table account_reconciliations (  -- app balance compared with the real bank or cash balance
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, account_id uuid not null references accounts,
  as_of date not null, ledger_balance numeric(19,4) not null, actual_balance numeric(19,4) not null,
  adjustment_transaction_id uuid references transactions, reconciled_by uuid not null references users);
create table idempotency_keys (
  user_id uuid not null references users, key text not null, request_hash text not null, response jsonb, created_at timestamptz not null default now(), primary key (user_id, key));

-- ===== Income, budgets, savings =====
create table income_records (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, transaction_id uuid not null unique references transactions,
  kind text not null check (kind in ('salary','other')), period_month date, payer text);
create table allocation_templates (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, name text not null, lines jsonb not null);
create table savings_goals (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, name text not null,
  type text not null check (type in ('cash','bank','emergency','short_term','long_term','goal')), target_amount numeric(19,4), target_date date, low_balance_alert numeric(19,4), status text not null default 'active');
create table savings_movements (  -- append only; earmarks money inside an account
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, goal_id uuid not null references savings_goals,
  account_id uuid not null references accounts, kind text not null check (kind in ('deposit','withdrawal','return','correction')),
  amount numeric(19,4) not null check (amount <> 0), reason text, returns_movement_id uuid references savings_movements, transaction_id uuid references transactions,
  created_by uuid not null references users, created_at timestamptz not null default now(), check (kind <> 'withdrawal' or (amount < 0 and reason is not null)));
create table budgets (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, name text not null,
  period text not null check (period in ('weekly','monthly','custom')), starts_on date not null, ends_on date not null, check (ends_on >= starts_on));
create table budget_categories (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, budget_id uuid not null references budgets,
  category_id uuid not null references transaction_categories, amount numeric(19,4) not null check (amount >= 0),
  rollover text not null default 'none' check (rollover in ('none','unspent','unspent_and_overspent')), alert_percent int not null default 80, unique (budget_id, category_id));

-- ===== Commitments =====
create table loans (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, ledger_account_id uuid not null references ledger_accounts,
  name text not null, lender text, borrower_member_id uuid references family_members,
  kind text not null check (kind in ('interest_loan','fixed_instalments')), principal numeric(19,4) not null, annual_rate numeric(7,4),
  start_date date not null, tenure_count int not null, emi_amount numeric(19,4) not null, frequency text not null default 'monthly', payment_day int,
  pay_from_account_id uuid references accounts, status text not null default 'active' check (status in ('active','closed')),
  check (kind = 'fixed_instalments' or annual_rate is not null));
create table loan_installments (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, loan_id uuid not null references loans, sequence int not null, due_on date not null,
  principal_due numeric(19,4) not null, interest_due numeric(19,4) not null default 0, unique (loan_id, sequence));
create table loan_payments (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, installment_id uuid not null references loan_installments,
  transaction_id uuid not null references transactions, principal numeric(19,4) not null, interest numeric(19,4) not null, late_fee numeric(19,4) not null default 0);
create table credit_cards (
  account_id uuid primary key references accounts, space_id uuid not null references spaces, holder_member_id uuid references family_members,
  credit_limit numeric(19,4) not null, statement_day int not null check (statement_day between 1 and 31), due_days_after int not null, autopay_account_id uuid references accounts);
create table credit_card_statements (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, card_account_id uuid not null references credit_cards,
  period_start date not null, period_end date not null, due_on date not null, total_due numeric(19,4) not null, minimum_due numeric(19,4), unique (card_account_id, period_end));
create table credit_card_transactions (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, card_account_id uuid not null references credit_cards,
  transaction_id uuid not null references transactions, statement_id uuid references credit_card_statements,
  kind text not null check (kind in ('purchase','refund','payment','fee','interest')), for_family boolean not null default false, loan_id uuid references loans); -- loan_id: purchase turned into EMI
create table committees (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, name text not null,
  contribution_type text not null check (contribution_type in ('fixed','variable')), base_contribution numeric(19,4) not null, member_count int not null,
  frequency text not null default 'monthly', starts_on date not null, ends_on date not null, managed_by_us boolean not null default false,
  receivable_ledger_id uuid not null references ledger_accounts, payable_ledger_id uuid not null references ledger_accounts, status text not null default 'active');
create table committee_members (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, committee_id uuid not null references committees,
  family_member_id uuid references family_members, contact_id uuid references contacts, payout_order int, check (num_nonnulls(family_member_id, contact_id) = 1));
create table committee_contributions (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, committee_id uuid not null references committees, committee_member_id uuid references committee_members,
  due_on date not null, amount_due numeric(19,4), amount_paid numeric(19,4), transaction_id uuid references transactions, status text not null default 'due');
create table committee_payouts (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, committee_id uuid not null references committees, committee_member_id uuid references committee_members,
  paid_on date not null, amount numeric(19,4) not null, transaction_id uuid references transactions);
create table income_allocations (  -- a plan only: never touches a balance
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, income_record_id uuid not null references income_records,
  target text not null, label text, method text not null check (method in ('fixed','percent')), percent numeric(7,4), planned_amount numeric(19,4) not null check (planned_amount >= 0),
  goal_id uuid references savings_goals, loan_id uuid references loans, committee_id uuid references committees, card_account_id uuid references credit_cards);
create table allocation_fulfilments (
  allocation_id uuid not null references income_allocations, transaction_id uuid not null references transactions, space_id uuid not null references spaces, amount numeric(19,4) not null, primary key (allocation_id, transaction_id));

-- ===== Household, requests, system =====
create table recurring_transactions (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, template jsonb not null, frequency text not null, next_on date not null, ends_on date, auto_post boolean not null default false);
create table shopping_lists (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, name text not null, month date, is_template boolean not null default false, template_id uuid references shopping_lists, budget_amount numeric(19,4));
create table shopping_items (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, list_id uuid not null references shopping_lists, category_id uuid references transaction_categories, name text not null,
  quantity numeric(12,3), unit text, expected_price numeric(19,4), actual_price numeric(19,4), purchased_on date, purchased_by_member_id uuid references family_members, account_id uuid references accounts, transaction_id uuid references transactions);
create table money_requests (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, requested_by_member_id uuid not null references family_members, amount numeric(19,4) not null check (amount > 0),
  purpose text not null check (purpose in ('family_spending','personal_allotment','advance_to_return','reimbursement')), notes text, status text not null default 'pending', transfer_id uuid references transfers, created_at timestamptz not null default now());
create table approval_rules (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, action text not null, min_amount numeric(19,4) not null, approvals_needed int not null default 1);
create table approvals (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, money_request_id uuid references money_requests, transaction_id uuid references transactions,
  decided_by uuid not null references users, decision text not null check (decision in ('approved','rejected')), comment text, decided_at timestamptz not null default now(), check (num_nonnulls(money_request_id, transaction_id) = 1));
create table notifications (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references users, type text not null, title text not null, body text not null, link text, due_at timestamptz, sent_at timestamptz, read_at timestamptz);
create table notification_preferences (user_id uuid not null references users, type text not null, push boolean not null default true, in_app boolean not null default true, primary key (user_id, type));
create table attachments (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, transaction_id uuid references transactions, shopping_item_id uuid references shopping_items, held_receipt_id uuid references held_money_receipts,
  object_key text not null unique, mime_type text not null, size_bytes int not null, sha256 text not null, uploaded_by uuid not null references users);
create table audit_logs (
  id bigint generated always as identity primary key, space_id uuid references spaces, actor_user_id uuid references users, action text not null, entity text not null, entity_id text, before jsonb, after jsonb, request_id text, at timestamptz not null default now());

-- ===== Posting rules =====
create function post_transaction() returns trigger language plpgsql security definer set search_path = public as $$
declare total numeric; n int; e record;
begin
  if TG_OP = 'INSERT' then
    if new.status = 'posted' then raise exception 'insert as draft, then post'; end if; return new;
  end if;
  if TG_OP = 'DELETE' then
    if old.status = 'posted' then raise exception 'posted transactions cannot be deleted'; end if; return old;
  end if;
  if old.status = 'posted' then
    if (to_jsonb(new) - array['notes','updated_by','updated_at']) is distinct from (to_jsonb(old) - array['notes','updated_by','updated_at'])
      then raise exception 'posted transactions are frozen: reverse instead'; end if;
    return new;
  end if;
  if new.status = 'posted' then
    select coalesce(sum(amount),0), count(*) into total, n from transaction_entries where transaction_id = new.id;
    if n < 2 or total <> 0 then raise exception 'unbalanced: % entries, sum %', n, total; end if;
    if exists (select 1 from transaction_entries t join ledger_accounts l on l.id=t.ledger_account_id where t.transaction_id=new.id and l.currency<>new.currency)
      then raise exception 'currency mismatch'; end if;
    for e in select ledger_account_id, sum(amount) amt from transaction_entries where transaction_id = new.id group by 1 order by 1 loop
      insert into account_balances values (e.ledger_account_id, new.space_id, e.amt)
      on conflict (ledger_account_id) do update set balance = account_balances.balance + excluded.balance, updated_at = now();
    end loop;
    new.posted_at := now();
  end if;
  return new;
end $$;
create trigger post_transaction before insert or update or delete on transactions for each row execute function post_transaction();
create function freeze_entries() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from transactions where status='posted' and id in (case when TG_OP<>'INSERT' then old.transaction_id end, case when TG_OP<>'DELETE' then new.transaction_id end))
    then raise exception 'entries of a posted transaction are frozen'; end if;
  return case when TG_OP='DELETE' then old else new end;
end $$;
create trigger freeze_entries before insert or update or delete on transaction_entries for each row execute function freeze_entries();
create function append_only() returns trigger language plpgsql as $$ begin raise exception '% is append only', TG_TABLE_NAME; end $$;
create trigger append_only before update or delete on audit_logs for each row execute function append_only();
create trigger append_only before update or delete on savings_movements for each row execute function append_only();

-- ===== Row-level security: a second lock behind the API's permission checks =====
create function current_user_id() returns uuid language sql stable as $$ select nullif(current_setting('app.user_id', true),'')::uuid $$;
create function member_can(f uuid, p text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from family_members m
    left join member_permission_overrides o on o.member_id=m.id and o.permission_code=p
    left join role_permissions r on r.role_id=m.role_id and r.permission_code=p
    where m.family_id=f and m.user_id=current_user_id() and m.status='active' and coalesce(o.allowed, r.permission_code is not null)) $$;
create function can_read_space(s uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from spaces p where p.id=s and (
    p.owner_user_id=current_user_id() or (p.kind='family' and member_can(p.family_id,'finance.view'))
    or exists (select 1 from sharing_grants g join family_members m on m.family_id=g.family_id and m.user_id=current_user_id() and m.status='active'
               where g.space_id=s and g.level='full_read' and g.revoked_at is null and (g.member_id is null or g.member_id=m.id))
    or exists (select 1 from support_access_grants a where a.space_id=s and a.admin_user_id=current_user_id() and a.approved_at is not null and a.revoked_at is null and a.expires_at>now()))) $$;
create function can_write_space(s uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from spaces p where p.id=s and (p.owner_user_id=current_user_id() or (p.kind='family' and member_can(p.family_id,'transactions.create')))) $$;
do $$ declare t text; begin
  for t in select table_name from information_schema.columns where table_schema='public' and column_name='space_id' and table_name not in ('sharing_grants','support_access_grants') loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy space_read on %I for select using (can_read_space(space_id))', t);
    if t not in ('account_balances') then execute format('create policy space_insert on %I for insert with check (can_write_space(space_id))', t); end if;
    if t not in ('account_balances','audit_logs','savings_movements') then
      execute format('create policy space_update on %I for update using (can_write_space(space_id)) with check (can_write_space(space_id))', t);
      execute format('create policy space_delete on %I for delete using (can_write_space(space_id))', t); end if;
  end loop; end $$;
alter table transfers enable row level security;
alter table transfers force row level security;
create policy either_side_read on transfers for select using (can_read_space(from_space_id) or can_read_space(to_space_id));
create policy either_side_insert on transfers for insert with check (can_write_space(from_space_id) or can_write_space(to_space_id));
create policy either_side_update on transfers for update using (can_write_space(from_space_id) or can_write_space(to_space_id));
