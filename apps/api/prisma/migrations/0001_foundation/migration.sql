-- FamilyFlow migration 0001: identity, privacy spaces, ledger, monthly plan, savings, commitments
create table users (
  id uuid primary key default gen_random_uuid(), email text unique, mobile text unique,
  password_hash text not null, full_name text not null, locale text not null default 'en-IN',
  failed_logins int not null default 0, locked_until timestamptz,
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
create table ledger_accounts (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces,
  code text not null, name text not null, class text not null check (class in ('asset','liability','equity','income','expense')),
  currency char(3) not null default 'INR', unique (id, space_id), unique (space_id, code));
create table accounts (  -- what people see: cash, bank, card, wallet
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces,
  ledger_account_id uuid not null unique, name text not null,
  type text not null check (type in ('cash','savings','current','credit_card','wallet','investment','owed_to_us','savings_used','committee','other')),
  institution text, group_name text, needs_review boolean not null default false, last4 char(4), currency char(3) not null default 'INR',
  custodian_member_id uuid references family_members,  -- who physically holds family cash
  status text not null default 'active' check (status in ('active','closed')), opened_on date not null, created_at timestamptz not null default now(),
  unique (id, space_id), unique (ledger_account_id, space_id), foreign key (ledger_account_id, space_id) references ledger_accounts (id, space_id));
create table account_balances (
  ledger_account_id uuid primary key, space_id uuid not null, balance numeric(19,4) not null default 0, updated_at timestamptz not null default now(),
  foreign key (ledger_account_id, space_id) references ledger_accounts (id, space_id), unique (ledger_account_id, space_id));
create table transaction_categories (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, parent_id uuid references transaction_categories,
  name text not null, kind text not null check (kind in ('income','expense')), archived_at timestamptz, unique (id, space_id));
create table transactions (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, number bigint generated always as identity unique,
  type text not null check (type in ('opening','income','expense','transfer','card_payment','loan_payment','committee','held_money','adjustment','reversal')),
  status text not null default 'draft' check (status in ('draft','pending_approval','posted','rejected')),
  occurred_at timestamptz not null, description text not null, notes text, currency char(3) not null default 'INR',
  amount numeric(19,4) not null check (amount > 0), reverses_id uuid unique references transactions, needs_review boolean not null default false,
  created_by uuid not null references users, updated_by uuid references users, posted_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique (id, space_id));
create index transactions_space_date on transactions (space_id, occurred_at desc);
create table transaction_entries (
  id uuid primary key default gen_random_uuid(), transaction_id uuid not null, space_id uuid not null, ledger_account_id uuid not null,
  category_id uuid, amount numeric(19,4) not null check (amount <> 0),
  foreign key (transaction_id, space_id) references transactions (id, space_id),
  foreign key (ledger_account_id, space_id) references ledger_accounts (id, space_id),
  foreign key (category_id, space_id) references transaction_categories (id, space_id));
create index entries_ledger on transaction_entries (ledger_account_id);
create index entries_transaction on transaction_entries (transaction_id);
create table transfers (  -- joins the two sides when money crosses between spaces
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('contribution','allotment','held_money_set_aside','held_money_spend','held_money_settle','advance','advance_return','reimbursement')),
  from_space_id uuid not null references spaces, to_space_id uuid not null references spaces, amount numeric(19,4) not null check (amount > 0),
  from_transaction_id uuid unique references transactions, to_transaction_id uuid unique references transactions,
  status text not null check (status in ('awaiting_approval','awaiting_recipient','complete','rejected')), created_at timestamptz not null default now(),
  check (from_space_id <> to_space_id));
create table idempotency_keys (
  user_id uuid not null references users, key text not null, request_hash text not null, response jsonb, created_at timestamptz not null default now(), primary key (user_id, key));
create table audit_logs (
  id bigint generated always as identity primary key, space_id uuid references spaces, actor_user_id uuid references users, action text not null, entity text not null, entity_id text, before jsonb, after jsonb, request_id text, at timestamptz not null default now());
create table credit_cards (
  account_id uuid primary key, space_id uuid not null references spaces, credit_limit numeric(19,4) not null check (credit_limit >= 0),
  statement_day int not null check (statement_day between 1 and 31), due_days_after int, unique (account_id, space_id), foreign key (account_id, space_id) references accounts (id, space_id));

create table savings_goals (
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, name text not null, group_name text,
  target_amount numeric(19,4), target_date date, needs_review boolean not null default false, archived_at timestamptz, created_at timestamptz not null default now(), unique (id, space_id));
create table savings_movements (
  id uuid primary key default gen_random_uuid(), space_id uuid not null, goal_id uuid not null,
  kind text not null check (kind in ('opening','deposit','withdrawal','return','correction')), amount numeric(19,4) not null check (amount <> 0), reason text,
  returns_movement_id uuid references savings_movements, transaction_id uuid references transactions, created_by uuid not null references users, created_at timestamptz not null default now(),
  foreign key (goal_id, space_id) references savings_goals (id, space_id), check (kind <> 'withdrawal' or (amount < 0 and reason is not null)));
create table expected_money (  -- backs a pot but is not a balance: money still to come, or money counted under another group
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, group_name text, name text not null, kind text not null default 'expected' check (kind in ('expected','other_group')), amount numeric(19,4) not null check (amount > 0), due_on date, needs_review boolean not null default false);
create table plan_items (  -- the monthly sheet: what should be paid each month
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, section text not null check (section in ('salary','expense')),
  name text not null, kind text not null check (kind in ('bill','running','commitment','saving','transfer')), pay_method text check (pay_method in ('cash','online')),
  amount numeric(19,4) not null check (amount >= 0), sort int not null default 0, default_account_id uuid references accounts, category_id uuid references transaction_categories,
  goal_id uuid references savings_goals, archived_at timestamptz, created_at timestamptz not null default now(), unique (id, space_id));
create table plan_payments (  -- transaction_id is null only for history that came from an import
  id uuid primary key default gen_random_uuid(), space_id uuid not null, plan_item_id uuid not null, month date not null check (extract(day from month) = 1),
  amount numeric(19,4) not null check (amount > 0), planned_amount numeric(19,4) not null, paid_on date, transaction_id uuid unique references transactions, imported boolean not null default false,
  created_by uuid not null references users, created_at timestamptz not null default now(), foreign key (plan_item_id, space_id) references plan_items (id, space_id), savings_movement_id uuid unique references savings_movements, check (imported or transaction_id is not null or savings_movement_id is not null));
create index plan_payments_month on plan_payments (space_id, month);
create table commitments (  -- EMIs, loans and committees
  id uuid primary key default gen_random_uuid(), space_id uuid not null references spaces, name text not null, kind text not null check (kind in ('loan','instalment','committee')),
  starts_on date not null, ends_on date not null, monthly_amount numeric(19,4) not null check (monthly_amount > 0), instalments int not null check (instalments > 0), paid_before int not null default 0 check (paid_before >= 0),
  payout_amount numeric(19,4), annual_rate numeric(7,4), plan_item_id uuid references plan_items, account_id uuid references accounts, needs_review boolean not null default false, unique (id, space_id));
create table commitment_payments (
  id uuid primary key default gen_random_uuid(), space_id uuid not null, commitment_id uuid not null, due_on date not null, amount_paid numeric(19,4) not null check (amount_paid > 0), transaction_id uuid references transactions,
  foreign key (commitment_id, space_id) references commitments (id, space_id));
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
    if (to_jsonb(new) - array['needs_review','notes','updated_by','updated_at']) is distinct from (to_jsonb(old) - array['needs_review','notes','updated_by','updated_at'])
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

create function same_family(f uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from family_members where family_id=f and user_id=current_user_id() and status='active') $$;
do $$ begin if not exists (select 1 from pg_roles where rolname='ff_app') then create role ff_app nologin; end if; end $$;
grant usage on schema public to ff_app;
do $$ declare t text; begin
  for t in select table_name from information_schema.columns where table_schema='public' and column_name='space_id' and table_name not in ('sharing_grants','support_access_grants') loop
    execute format('alter table %I enable row level security', t); execute format('alter table %I force row level security', t);
    execute format('create policy space_read on %I for select using (can_read_space(space_id))', t);
    execute format('grant select on %I to ff_app', t);
    if t <> 'account_balances' then
      execute format('create policy space_insert on %I for insert with check (can_write_space(space_id))', t); execute format('grant insert on %I to ff_app', t); end if;
    if t not in ('account_balances','audit_logs','savings_movements','transaction_entries') then
      execute format('create policy space_update on %I for update using (can_write_space(space_id)) with check (can_write_space(space_id))', t); execute format('grant update on %I to ff_app', t); end if;
  end loop; end $$;
-- transfers: each side sees the row; a private side is never revealed beyond the amount
alter table transfers enable row level security; alter table transfers force row level security;
create policy either_side_read on transfers for select using (can_read_space(from_space_id) or can_read_space(to_space_id));
create policy either_side_insert on transfers for insert with check (can_write_space(from_space_id));
create policy recipient_update on transfers for update using (can_write_space(to_space_id)) with check (can_write_space(to_space_id));
grant select, insert, update on transfers to ff_app;
-- people and families: only your own
alter table spaces enable row level security; alter table spaces force row level security;
create policy own_spaces on spaces for select using (can_read_space(id)); grant select on spaces to ff_app;
alter table families enable row level security; alter table families force row level security;
create policy own_family on families for select using (same_family(id)); create policy manage_family on families for update using (member_can(id,'family.manage')); grant select, update on families to ff_app;
alter table family_members enable row level security; alter table family_members force row level security;
create policy see_members on family_members for select using (same_family(family_id));
create policy add_members on family_members for insert with check (member_can(family_id,'members.manage'));
create policy manage_members on family_members for update using (member_can(family_id,'members.manage')); grant select, insert, update on family_members to ff_app;
alter table member_permission_overrides enable row level security; alter table member_permission_overrides force row level security;
create policy overrides_all on member_permission_overrides using (exists (select 1 from family_members m where m.id=member_id and member_can(m.family_id,'members.manage')));
create policy overrides_read on member_permission_overrides for select using (exists (select 1 from family_members m where m.id=member_id and same_family(m.family_id))); grant select, insert, update, delete on member_permission_overrides to ff_app;
alter table family_invitations enable row level security; alter table family_invitations force row level security;
create policy manage_invites on family_invitations using (member_can(family_id,'members.manage')); grant select, insert, update on family_invitations to ff_app;
alter table idempotency_keys enable row level security; alter table idempotency_keys force row level security;
create policy own_keys on idempotency_keys using (user_id=current_user_id()); grant select, insert, update on idempotency_keys to ff_app;
grant select on roles, permissions, role_permissions to ff_app;
grant execute on all functions in schema public to ff_app; grant usage on all sequences in schema public to ff_app;

insert into permissions values
 ('finance.view','View family finances'),('transactions.create','Add transactions'),('transactions.reverse','Reverse transactions'),('accounts.manage','Manage family accounts'),
 ('withdrawals.approve','Approve withdrawals and allotments'),('reports.view','View reports'),('budgets.manage','Manage budgets and the monthly plan'),('commitments.manage','Manage EMIs and committees'),
 ('members.manage','Invite and manage members'),('family.manage','Change family settings');
insert into roles (name) values ('Family Admin'),('Family Member'),('Viewer');
insert into role_permissions select r.id, p.code from roles r cross join permissions p where r.name='Family Admin'
  or (r.name='Family Member' and p.code in ('finance.view','transactions.create','reports.view')) or (r.name='Viewer' and p.code in ('finance.view','reports.view'));

-- Finds where to send a member's allotment without letting the family read anything in that space.
create function member_personal_space(m uuid, family_space uuid) returns uuid language sql stable security definer set search_path = public as $$
  select p.id from family_members f join spaces s on s.family_id = f.family_id and s.id = family_space join spaces p on p.owner_user_id = f.user_id
  where f.id = m and f.status = 'active' and member_can(f.family_id, 'withdrawals.approve') $$;
grant execute on function member_personal_space(uuid, uuid) to ff_app;
