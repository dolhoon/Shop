begin;

alter table app_private.inventory_write_context
  drop constraint if exists inventory_write_context_operation_check;
alter table app_private.inventory_write_context
  add constraint inventory_write_context_operation_check
  check (operation in ('record_purchase', 'record_sale', 'adjust_stock', 'internal_usage'));

alter table public.stock_movements
  add column if not exists transaction_quantity numeric(18,6),
  add column if not exists unit_name_snapshot text,
  add column if not exists conversion_factor_snapshot numeric(18,6);

with movement_snapshots as (
  select movement.id,
    coalesce(purchase_item.transaction_quantity, sale_item.transaction_quantity,
      abs(movement.quantity_change)) as transaction_quantity,
    coalesce(purchase_item.unit_name_snapshot, sale_item.unit_name_snapshot,
      product.unit) as unit_name_snapshot,
    coalesce(purchase_item.conversion_factor_snapshot, sale_item.conversion_factor_snapshot,
      1) as conversion_factor_snapshot
  from public.stock_movements movement
  join public.products product on product.id = movement.product_id
  left join lateral (
    select min(item.transaction_quantity) as transaction_quantity,
      min(item.unit_name_snapshot) as unit_name_snapshot,
      min(item.conversion_factor_snapshot) as conversion_factor_snapshot
    from public.purchase_items item
    where movement.movement_type = 'stock_in'
      and item.purchase_id = movement.reference_id
      and item.product_id = movement.product_id
      and item.quantity = abs(movement.quantity_change)
    having count(*) > 0
      and count(distinct item.unit_name_snapshot) = 1
      and count(distinct item.conversion_factor_snapshot) = 1
  ) purchase_item on true
  left join lateral (
    select min(item.transaction_quantity) as transaction_quantity,
      min(item.unit_name_snapshot) as unit_name_snapshot,
      min(item.conversion_factor_snapshot) as conversion_factor_snapshot
    from public.sale_items item
    where movement.movement_type = 'stock_out'
      and item.sale_id = movement.reference_id
      and item.product_id = movement.product_id
      and item.quantity = abs(movement.quantity_change)
    having count(*) > 0
      and count(distinct item.unit_name_snapshot) = 1
      and count(distinct item.conversion_factor_snapshot) = 1
  ) sale_item on true
)
update public.stock_movements movement
set transaction_quantity = snapshot.transaction_quantity,
    unit_name_snapshot = snapshot.unit_name_snapshot,
    conversion_factor_snapshot = snapshot.conversion_factor_snapshot
from movement_snapshots snapshot
where movement.id = snapshot.id
  and (movement.transaction_quantity is null
    or movement.unit_name_snapshot is null
    or movement.conversion_factor_snapshot is null);

alter table public.stock_movements
  alter column transaction_quantity set not null,
  alter column unit_name_snapshot set not null,
  alter column conversion_factor_snapshot set not null,
  alter column transaction_quantity set default 0,
  alter column unit_name_snapshot set default '',
  alter column conversion_factor_snapshot set default 1;

alter table public.stock_movements
  add constraint stock_movements_unit_snapshot_valid check (
    transaction_quantity >= 0
    and public.is_finite_numeric(transaction_quantity)
    and btrim(unit_name_snapshot) <> ''
    and conversion_factor_snapshot > 0
    and public.is_finite_numeric(conversion_factor_snapshot)
  );

create table app_private.stock_movement_unit_context (
  id bigint generated always as identity primary key,
  transaction_id bigint not null,
  reference_id uuid not null,
  product_id uuid not null,
  movement_type public.stock_movement_type not null,
  base_quantity numeric(18,6) not null,
  transaction_quantity numeric(18,6) not null,
  unit_name_snapshot text not null,
  conversion_factor_snapshot numeric(18,6) not null
);
alter table app_private.stock_movement_unit_context enable row level security;
revoke all on app_private.stock_movement_unit_context from public, anon, authenticated;

create or replace function public.fill_stock_movement_unit_snapshot()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_context app_private.stock_movement_unit_context;
  v_unit text;
  v_transaction_quantity numeric;
  v_conversion_factor numeric;
begin
  if new.movement_type in ('stock_in', 'stock_out') and new.reference_id is not null then
    select * into v_context
    from app_private.stock_movement_unit_context
    where transaction_id = pg_catalog.txid_current()
      and reference_id = new.reference_id
      and product_id = new.product_id
      and movement_type = new.movement_type
      and base_quantity = abs(new.quantity_change)
    order by id desc
    limit 1
    for update;
    if v_context.id is not null then
      new.transaction_quantity := v_context.transaction_quantity;
      new.unit_name_snapshot := v_context.unit_name_snapshot;
      new.conversion_factor_snapshot := v_context.conversion_factor_snapshot;
      delete from app_private.stock_movement_unit_context where id = v_context.id;
      return new;
    end if;
  end if;

  if new.movement_type = 'stock_in' then
    select min(item.transaction_quantity), min(item.unit_name_snapshot),
      min(item.conversion_factor_snapshot)
    into v_transaction_quantity, v_unit, v_conversion_factor
    from public.purchase_items item
    where item.purchase_id = new.reference_id
      and item.product_id = new.product_id
      and item.quantity = abs(new.quantity_change)
    having count(*) > 0
      and count(distinct item.unit_name_snapshot) = 1
      and count(distinct item.conversion_factor_snapshot) = 1;
  elsif new.movement_type = 'stock_out' then
    select min(item.transaction_quantity), min(item.unit_name_snapshot),
      min(item.conversion_factor_snapshot)
    into v_transaction_quantity, v_unit, v_conversion_factor
    from public.sale_items item
    where item.sale_id = new.reference_id
      and item.product_id = new.product_id
      and item.quantity = abs(new.quantity_change)
    having count(*) > 0
      and count(distinct item.unit_name_snapshot) = 1
      and count(distinct item.conversion_factor_snapshot) = 1;
  end if;

  if new.transaction_quantity is null or new.transaction_quantity = 0 then
    new.transaction_quantity := coalesce(v_transaction_quantity, abs(new.quantity_change));
  end if;
  if new.unit_name_snapshot is null or btrim(new.unit_name_snapshot) = '' then
    if v_unit is null then
      select unit into v_unit from public.products where id = new.product_id;
    end if;
    if v_unit is null then raise exception 'Product not found for stock movement'; end if;
    new.unit_name_snapshot := v_unit;
  end if;
  if (new.conversion_factor_snapshot is null or new.conversion_factor_snapshot <= 0)
     and v_conversion_factor is not null then
    new.conversion_factor_snapshot := v_conversion_factor;
  elsif new.conversion_factor_snapshot is null or new.conversion_factor_snapshot <= 0 then
    new.conversion_factor_snapshot := 1;
  end if;
  return new;
end;
$$;

create or replace function public.capture_stock_movement_unit_context()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_row jsonb := to_jsonb(new);
  v_reference_id uuid;
  v_movement_type public.stock_movement_type;
begin
  if tg_table_name = 'purchase_items' then
    v_reference_id := (v_row->>'purchase_id')::uuid;
    v_movement_type := 'stock_in';
  else
    v_reference_id := (v_row->>'sale_id')::uuid;
    v_movement_type := 'stock_out';
  end if;
  insert into app_private.stock_movement_unit_context (
    transaction_id, reference_id, product_id, movement_type, base_quantity,
    transaction_quantity, unit_name_snapshot, conversion_factor_snapshot
  ) values (
    pg_catalog.txid_current(), v_reference_id, (v_row->>'product_id')::uuid,
    v_movement_type, (v_row->>'quantity')::numeric,
    (v_row->>'transaction_quantity')::numeric, v_row->>'unit_name_snapshot',
    (v_row->>'conversion_factor_snapshot')::numeric
  );
  return new;
end;
$$;

drop trigger if exists fill_stock_movement_unit_snapshot on public.stock_movements;
create trigger fill_stock_movement_unit_snapshot
  before insert on public.stock_movements
  for each row execute function public.fill_stock_movement_unit_snapshot();
revoke execute on function public.fill_stock_movement_unit_snapshot() from public, anon, authenticated;
drop trigger if exists capture_purchase_stock_unit_context on public.purchase_items;
create trigger capture_purchase_stock_unit_context
  after insert on public.purchase_items
  for each row execute function public.capture_stock_movement_unit_context();
drop trigger if exists capture_sale_stock_unit_context on public.sale_items;
create trigger capture_sale_stock_unit_context
  after insert on public.sale_items
  for each row execute function public.capture_stock_movement_unit_context();
revoke execute on function public.capture_stock_movement_unit_context() from public, anon, authenticated;

create table public.debt_entries (
  id uuid primary key default gen_random_uuid(),
  direction text not null check (direction in ('payable', 'receivable')),
  party_name text not null check (btrim(party_name) <> ''),
  description text not null check (btrim(description) <> ''),
  initial_amount numeric(15,4) not null
    check (initial_amount > 0 and public.is_finite_numeric(initial_amount)),
  transaction_date date not null,
  due_date date,
  note text not null default '',
  source_kind text not null
    check (source_kind in ('store_goods', 'store_cash', 'personal')),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  creation_request_id uuid unique
);

create table public.debt_payments (
  id uuid primary key default gen_random_uuid(),
  debt_id uuid not null references public.debt_entries(id) on delete restrict,
  amount numeric(15,4) not null
    check (amount > 0 and public.is_finite_numeric(amount)),
  payment_date date not null,
  note text not null default '',
  request_id uuid not null unique,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create table public.debt_history (
  id uuid primary key default gen_random_uuid(),
  debt_id uuid not null references public.debt_entries(id) on delete restrict,
  action text not null check (action in ('created', 'edited', 'payment')),
  details jsonb not null default '{}'::jsonb,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

alter table public.debt_entries
  add column related_sale_id uuid references public.sales(id),
  add column related_purchase_id uuid references public.purchases(id);

alter table public.purchases
  add column payment_status text not null default 'unknown'
  check (payment_status in ('paid', 'credit', 'unknown'));

create index debt_entries_date_idx on public.debt_entries (transaction_date desc);
create index debt_entries_due_date_idx on public.debt_entries (due_date)
  where due_date is not null;
create index debt_entries_direction_idx on public.debt_entries (direction, created_at desc);
create index debt_payments_entry_date_idx on public.debt_payments (debt_id, payment_date desc);
create index debt_payments_date_idx on public.debt_payments (payment_date desc);

create table public.internal_usages (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id),
  product_name_snapshot text not null,
  base_quantity numeric(18,6) not null
    check (base_quantity > 0 and public.is_finite_numeric(base_quantity)),
  transaction_quantity numeric(18,6) not null
    check (transaction_quantity > 0 and public.is_finite_numeric(transaction_quantity)),
  unit_id uuid references public.product_units(id) on delete set null,
  unit_name_snapshot text not null,
  conversion_factor_snapshot numeric(18,6) not null
    check (conversion_factor_snapshot > 0 and public.is_finite_numeric(conversion_factor_snapshot)),
  total_cost_snapshot numeric(18,4) not null
    check (total_cost_snapshot >= 0 and public.is_finite_numeric(total_cost_snapshot)),
  usage_date date not null,
  note text not null default '',
  request_id uuid not null unique,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create table public.internal_usage_batches (
  id uuid primary key default gen_random_uuid(),
  usage_id uuid not null references public.internal_usages(id) on delete restrict,
  batch_id uuid not null references public.product_batches(id),
  quantity numeric(18,6) not null
    check (quantity > 0 and public.is_finite_numeric(quantity)),
  unit_cost_snapshot numeric(15,4) not null
    check (unit_cost_snapshot >= 0 and public.is_finite_numeric(unit_cost_snapshot))
);

create table public.credit_sale_requests (
  request_id uuid primary key,
  actor_id uuid not null references auth.users(id),
  payload jsonb not null,
  receipt jsonb not null,
  created_at timestamptz not null default now()
);

create table public.purchase_record_requests (
  request_id uuid primary key,
  actor_id uuid not null references auth.users(id),
  payload jsonb not null,
  purchase_id uuid not null references public.purchases(id),
  created_at timestamptz not null default now()
);

create table public.stock_adjustment_requests (
  request_id uuid primary key,
  actor_id uuid not null references auth.users(id),
  payload jsonb not null,
  response jsonb not null,
  created_at timestamptz not null default now()
);

create index internal_usages_date_idx on public.internal_usages (usage_date desc);
create index internal_usages_product_date_idx on public.internal_usages (product_id, usage_date desc);
create index internal_usage_batches_usage_idx on public.internal_usage_batches (usage_id);

alter table public.debt_entries enable row level security;
alter table public.debt_payments enable row level security;
alter table public.debt_history enable row level security;
alter table public.internal_usages enable row level security;
alter table public.internal_usage_batches enable row level security;
alter table public.credit_sale_requests enable row level security;
alter table public.purchase_record_requests enable row level security;
alter table public.stock_adjustment_requests enable row level security;

revoke all on public.debt_entries, public.debt_payments, public.debt_history,
  public.internal_usages, public.internal_usage_batches
  from public, anon, authenticated;
grant select, insert, update on public.debt_entries, public.debt_payments,
  public.debt_history, public.internal_usages, public.internal_usage_batches
  to authenticated;
revoke all on public.credit_sale_requests, public.purchase_record_requests
  from public, anon, authenticated;
revoke all on public.stock_adjustment_requests from public, anon, authenticated;

create or replace function public.prevent_manual_stock_change()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if tg_op = 'INSERT' and coalesce(new.stock, 0) <> 0 then
    raise exception 'Initial product stock must be zero';
  end if;
  if tg_op = 'UPDATE' and old.stock is distinct from new.stock
     and not exists (
       select 1
       from app_private.inventory_write_context
       where transaction_id = pg_catalog.txid_current()
         and product_id = old.id
         and actor_id = auth.uid()
         and operation in ('record_purchase', 'record_sale', 'adjust_stock', 'internal_usage')
     ) then
    raise exception 'Stock can only be changed through inventory transactions';
  end if;
  return new;
end;
$$;

create or replace function public.prevent_unauthorized_product_changes()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_operation text;
begin
  if tg_op = 'INSERT' then
    if coalesce(new.stock, 0) <> 0 then
      raise exception 'Initial product stock must be zero';
    end if;
    if not public.is_owner()
       and (new.purchase_price is distinct from 0
            or new.selling_price is distinct from 0
            or new.is_active is distinct from true) then
      raise exception 'Staff cannot set protected product fields';
    end if;
  end if;

  if tg_op = 'UPDATE' then
    if old.stock is distinct from new.stock
       or old.purchase_price is distinct from new.purchase_price then
      select operation into v_operation
      from app_private.inventory_write_context
      where transaction_id = pg_catalog.txid_current()
        and product_id = old.id
        and actor_id = auth.uid();

      if old.stock is distinct from new.stock
         and coalesce(v_operation, '') not in ('record_purchase', 'record_sale', 'adjust_stock', 'internal_usage') then
        raise exception 'Stock changes must use an authorized inventory function';
      end if;
      if old.purchase_price is distinct from new.purchase_price
         and v_operation is distinct from 'record_purchase' then
        raise exception 'Purchase cost changes must use a purchase transaction';
      end if;
      if not public.is_authenticated_user() then
        raise exception 'Authentication required for inventory changes';
      end if;
    end if;

    if not public.is_owner()
       and (old.selling_price is distinct from new.selling_price
            or old.is_active is distinct from new.is_active) then
      raise exception 'Only an owner can change selling price or product status';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.record_internal_usage(
  p_product_id uuid,
  p_unit_id uuid,
  p_quantity numeric,
  p_usage_date date,
  p_note text,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_product public.products;
  v_unit public.product_units;
  v_usage public.internal_usages;
  v_payload jsonb;
  v_batch record;
  v_base_quantity numeric;
  v_remaining numeric;
  v_allocated numeric;
  v_total_cost numeric := 0;
  v_batch_total numeric;
  v_actor uuid := auth.uid();
begin
  if not public.is_authenticated_user() then
    raise exception 'Authentication required';
  end if;
  if p_request_id is null then
    raise exception 'Request ID is required';
  end if;
  v_payload := jsonb_build_object(
    'product_id', p_product_id,
    'unit_id', p_unit_id,
    'quantity', p_quantity::text,
    'usage_date', p_usage_date,
    'note', btrim(coalesce(p_note, ''))
  );
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 0));
  select * into v_usage
  from public.internal_usages
  where request_id = p_request_id;
  if v_usage.id is not null then
    if v_usage.created_by <> v_actor then
      raise exception 'Request ID already belongs to another user';
    end if;
    if v_usage.product_id <> p_product_id
       or v_usage.unit_id is distinct from p_unit_id
       or v_usage.transaction_quantity <> p_quantity
       or v_usage.usage_date is distinct from p_usage_date
       or v_usage.note <> btrim(coalesce(p_note, '')) then
      raise exception 'Request ID was already used for a different usage';
    end if;
    return jsonb_build_object(
      'id', v_usage.id,
      'product_name', v_usage.product_name_snapshot,
      'base_quantity', v_usage.base_quantity::text,
      'transaction_quantity', v_usage.transaction_quantity::text,
      'unit_name', v_usage.unit_name_snapshot,
      'usage_date', v_usage.usage_date::text,
      'total_cost', case when public.is_owner() then v_usage.total_cost_snapshot::text else null end
    );
  end if;

  if p_quantity is null or p_quantity <= 0
     or not public.is_finite_numeric(p_quantity)
     or p_quantity <> round(p_quantity, 6) then
    raise exception 'Usage quantity must be finite, positive, and have at most 6 decimal places';
  end if;
  if p_usage_date is null or btrim(coalesce(p_note, '')) = '' then
    raise exception 'Usage date and reason are required';
  end if;

  select * into v_product
  from public.products
  where id = p_product_id and is_active
  for update;
  if v_product.id is null then
    raise exception 'Active product not found';
  end if;

  if p_unit_id is null then
    select * into v_unit
    from public.product_units
    where product_id = v_product.id and is_base
    for share;
  else
    select * into v_unit
    from public.product_units
    where id = p_unit_id and product_id = v_product.id
    for share;
  end if;
  if v_unit.id is null then
    raise exception 'Selected unit does not belong to this product';
  end if;
  v_base_quantity := round(p_quantity * v_unit.conversion_factor, 6);
  if not public.is_finite_numeric(v_base_quantity) or v_base_quantity <= 0 then
    raise exception 'Converted quantity is invalid';
  end if;
  if v_base_quantity > v_product.stock then
    raise exception 'Usage quantity exceeds available stock';
  end if;
  select coalesce(sum(quantity), 0) into v_batch_total
  from public.product_batches where product_id = v_product.id;
  if v_batch_total is distinct from v_product.stock then
    raise exception 'Product stock and batch quantities are inconsistent';
  end if;

  insert into public.internal_usages (
    product_id, product_name_snapshot, base_quantity, transaction_quantity,
    unit_id, unit_name_snapshot, conversion_factor_snapshot,
    total_cost_snapshot, usage_date, note, request_id, created_by
  ) values (
    v_product.id, v_product.name, v_base_quantity, p_quantity,
    v_unit.id, v_unit.name, v_unit.conversion_factor,
    0, p_usage_date, btrim(p_note), p_request_id, v_actor
  ) returning * into v_usage;

  v_remaining := v_base_quantity;
  for v_batch in
    select id, quantity, purchase_price
    from public.product_batches
    where product_id = v_product.id and quantity > 0
    order by (expiration_date is null), expiration_date asc, created_at asc
    for update
  loop
    exit when v_remaining <= 0;
    v_allocated := least(v_remaining, v_batch.quantity);
    insert into public.internal_usage_batches (usage_id, batch_id, quantity, unit_cost_snapshot)
    values (v_usage.id, v_batch.id, v_allocated, v_batch.purchase_price);
    update public.product_batches
    set quantity = quantity - v_allocated
    where id = v_batch.id;
    v_total_cost := v_total_cost + (v_allocated * v_batch.purchase_price);
    v_remaining := v_remaining - v_allocated;
  end loop;
  if v_remaining > 0 then
    raise exception 'Usage quantity exceeds available batch stock';
  end if;
  if not public.is_finite_numeric(v_total_cost) then
    raise exception 'Usage cost exceeds the valid numeric range';
  end if;

  insert into app_private.inventory_write_context (
    transaction_id, product_id, actor_id, operation
  ) values (pg_catalog.txid_current(), v_product.id, v_actor, 'internal_usage')
  on conflict (transaction_id, product_id)
  do update set actor_id = excluded.actor_id, operation = excluded.operation;
  update public.products
  set stock = stock - v_base_quantity
  where id = v_product.id
  returning * into v_product;
  delete from app_private.inventory_write_context
  where transaction_id = pg_catalog.txid_current() and product_id = v_product.id;

  update public.internal_usages
  set total_cost_snapshot = round(v_total_cost, 4)
  where id = v_usage.id
  returning * into v_usage;

  insert into public.stock_movements (
    product_id, movement_type, quantity_change, previous_stock, new_stock,
    reference_id, notes, created_by, transaction_quantity,
    unit_name_snapshot, conversion_factor_snapshot
  ) values (
    v_product.id, 'internal_usage', -v_base_quantity,
    v_product.stock + v_base_quantity, v_product.stock,
    v_usage.id, 'Pemakaian sendiri: ' || btrim(p_note), v_actor,
    p_quantity, v_unit.name, v_unit.conversion_factor
  );

  return jsonb_build_object(
    'id', v_usage.id,
    'product_name', v_usage.product_name_snapshot,
    'base_quantity', v_usage.base_quantity::text,
    'transaction_quantity', v_usage.transaction_quantity::text,
    'unit_name', v_usage.unit_name_snapshot,
    'usage_date', v_usage.usage_date::text,
    'total_cost', case when public.is_owner() then v_usage.total_cost_snapshot::text else null end
  );
end;
$$;

create or replace function public.list_internal_usages(
  p_from date default null,
  p_to date default null,
  p_product_id uuid default null,
  p_limit integer default 100
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_result jsonb;
begin
  if not public.is_authenticated_user() then
    raise exception 'Authentication required';
  end if;
  if (p_from is not null and p_to is not null and p_from > p_to) then
    raise exception 'Date range is invalid';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', u.id,
    'product_id', u.product_id,
    'product_name', u.product_name_snapshot,
    'base_quantity', u.base_quantity::text,
    'quantity', u.transaction_quantity::text,
    'unit_name', u.unit_name_snapshot,
    'conversion_factor', u.conversion_factor_snapshot::text,
    'usage_date', u.usage_date::text,
    'note', u.note,
    'created_by', coalesce(profile.full_name, ''),
    'total_cost', case when public.is_owner() then u.total_cost_snapshot::text else null end
  ) order by u.usage_date desc, u.created_at desc), '[]'::jsonb)
  into v_result
  from (
    select *
    from public.internal_usages
    where (p_from is null or usage_date >= p_from)
      and (p_to is null or usage_date <= p_to)
      and (p_product_id is null or product_id = p_product_id)
    order by usage_date desc, created_at desc
    limit least(greatest(coalesce(p_limit, 100), 1), 500)
  ) u
  left join public.profiles profile on profile.id = u.created_by;
  return v_result;
end;
$$;

create or replace function public.adjust_stock_in_unit_safe(
  p_product_id uuid,
  p_unit_id uuid,
  p_counted_quantity numeric,
  p_reason text,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_product public.products;
  v_unit public.product_units;
  v_request public.stock_adjustment_requests;
  v_payload jsonb;
  v_base_quantity numeric;
  v_result jsonb;
begin
  if not public.is_authenticated_user() then
    raise exception 'Authentication required';
  end if;
  if p_request_id is null then
    raise exception 'Request ID is required';
  end if;
  if p_counted_quantity is null or p_counted_quantity < 0
     or not public.is_finite_numeric(p_counted_quantity)
     or p_counted_quantity <> round(p_counted_quantity, 6) then
    raise exception 'Counted quantity must be finite, non-negative, and have at most 6 decimal places';
  end if;
  if btrim(coalesce(p_reason, '')) = '' then
    raise exception 'Reason is required';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 0));
  v_payload := jsonb_build_object(
    'product_id', p_product_id,
    'unit_id', p_unit_id,
    'counted_quantity', p_counted_quantity,
    'reason', btrim(coalesce(p_reason, ''))
  );
  select * into v_request
  from public.stock_adjustment_requests
  where request_id = p_request_id;
  if v_request.request_id is not null then
    if v_request.actor_id <> auth.uid() then
      raise exception 'Request ID already belongs to another user';
    end if;
    if v_request.payload <> v_payload then
      raise exception 'Request ID was already used for a different stock adjustment';
    end if;
    return v_request.response;
  end if;
  select * into v_product from public.products
  where id = p_product_id and is_active for update;
  if v_product.id is null then raise exception 'Active product not found'; end if;

  if p_unit_id is null then
    select * into v_unit from public.product_units
    where product_id = v_product.id and is_base for share;
  else
    select * into v_unit from public.product_units
    where id = p_unit_id and product_id = v_product.id for share;
  end if;
  if v_unit.id is null then raise exception 'Selected unit does not belong to this product'; end if;
  v_base_quantity := round(p_counted_quantity * v_unit.conversion_factor, 6);
  if not public.is_finite_numeric(v_base_quantity) then raise exception 'Converted quantity is invalid'; end if;

  v_product := public.adjust_stock(
    v_product.id,
    v_base_quantity,
    btrim(p_reason) || ' (' || p_counted_quantity::text || ' ' || v_unit.name || ')',
    p_request_id
  );
  update public.stock_movements
  set transaction_quantity = p_counted_quantity,
      unit_name_snapshot = v_unit.name,
      conversion_factor_snapshot = v_unit.conversion_factor
  where product_id = v_product.id and reference_id = p_request_id
    and movement_type = 'adjustment';
  v_result := jsonb_build_object(
    'id', v_product.id,
    'name', v_product.name,
    'unit', v_product.unit,
    'stock', v_product.stock::text,
    'minimum_stock', v_product.minimum_stock::text,
    'updated_at', v_product.updated_at,
    'transaction_quantity', p_counted_quantity::text,
    'unit_name', v_unit.name,
    'conversion_factor', v_unit.conversion_factor::text,
    'base_quantity', v_base_quantity::text
  );
  insert into public.stock_adjustment_requests (
    request_id, actor_id, payload, response
  ) values (p_request_id, auth.uid(), v_payload, v_result);
  return v_result;
end;
$$;

create or replace function public.save_debt_entry(
  p_debt_id uuid,
  p_direction text,
  p_party_name text,
  p_description text,
  p_initial_amount numeric,
  p_transaction_date date,
  p_due_date date,
  p_note text,
  p_source_kind text,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_entry public.debt_entries;
  v_before jsonb;
  v_payload jsonb;
  v_paid numeric;
  v_request uuid := p_request_id;
begin
  if not public.is_owner() then raise exception 'Only an owner can manage debts'; end if;
  if p_direction not in ('payable', 'receivable')
     or p_source_kind not in ('store_goods', 'store_cash', 'personal')
     or btrim(coalesce(p_party_name, '')) = ''
     or btrim(coalesce(p_description, '')) = ''
     or p_initial_amount is null or p_initial_amount <= 0
     or not public.is_finite_numeric(p_initial_amount)
     or p_initial_amount <> round(p_initial_amount, 4)
     or p_transaction_date is null
     or (p_due_date is not null and p_due_date < p_transaction_date) then
    raise exception 'Debt information is invalid';
  end if;
  if p_debt_id is null then
    if v_request is null then raise exception 'Request ID is required'; end if;
    v_payload := jsonb_build_object(
      'direction', p_direction,
      'party_name', btrim(p_party_name),
      'description', btrim(p_description),
      'initial_amount', round(p_initial_amount, 4)::text,
      'transaction_date', p_transaction_date,
      'due_date', p_due_date,
      'note', coalesce(p_note, ''),
      'source_kind', p_source_kind
    );
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_request::text, 0));
    select * into v_entry from public.debt_entries where creation_request_id = v_request;
    if v_entry.id is not null then
      if v_entry.created_by <> auth.uid() then
        raise exception 'Request ID already belongs to another user';
      end if;
      if v_entry.direction <> p_direction
         or v_entry.party_name <> btrim(p_party_name)
         or v_entry.description <> btrim(p_description)
         or v_entry.initial_amount <> round(p_initial_amount, 4)
         or v_entry.transaction_date <> p_transaction_date
         or v_entry.due_date is distinct from p_due_date
         or v_entry.note <> coalesce(p_note, '')
         or v_entry.source_kind <> p_source_kind then
        raise exception 'Request ID was already used for a different debt entry';
      end if;
      return public.get_debt_entry(v_entry.id);
    end if;
    insert into public.debt_entries (
      direction, party_name, description, initial_amount, transaction_date,
      due_date, note, source_kind, created_by, creation_request_id
    ) values (
      p_direction, btrim(p_party_name), btrim(p_description), round(p_initial_amount, 4),
      p_transaction_date, p_due_date, coalesce(p_note, ''), p_source_kind, auth.uid(), v_request
    ) returning * into v_entry;
    insert into public.debt_history (debt_id, action, details, created_by)
    values (v_entry.id, 'created', to_jsonb(v_entry) - 'creation_request_id', auth.uid());
  else
    select * into v_entry from public.debt_entries where id = p_debt_id for update;
    if v_entry.id is null then raise exception 'Debt entry not found'; end if;
    if (v_entry.related_sale_id is not null or v_entry.related_purchase_id is not null)
       and (p_initial_amount is distinct from v_entry.initial_amount
         or p_direction is distinct from v_entry.direction
         or p_source_kind is distinct from v_entry.source_kind) then
      raise exception 'Amount and type for a linked sale or purchase cannot be changed here';
    end if;
    select coalesce(sum(amount), 0) into v_paid
    from public.debt_payments where debt_id = v_entry.id;
    if p_initial_amount < v_paid then
      raise exception 'Initial amount cannot be less than payments already recorded';
    end if;
    v_before := to_jsonb(v_entry) - 'creation_request_id';
    update public.debt_entries set
      direction = p_direction,
      party_name = btrim(p_party_name),
      description = btrim(p_description),
      initial_amount = round(p_initial_amount, 4),
      transaction_date = p_transaction_date,
      due_date = p_due_date,
      note = coalesce(p_note, ''),
      source_kind = p_source_kind,
      updated_at = now()
    where id = v_entry.id returning * into v_entry;
    insert into public.debt_history (debt_id, action, details, created_by)
    values (v_entry.id, 'edited', jsonb_build_object('before', v_before, 'after', to_jsonb(v_entry) - 'creation_request_id'), auth.uid());
  end if;
  return public.get_debt_entry(v_entry.id);
end;
$$;

create or replace function public.get_debt_entry(p_debt_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_result jsonb;
begin
  if not public.is_owner() then raise exception 'Only an owner can view debt details'; end if;
  select jsonb_build_object(
    'id', entry.id,
    'direction', entry.direction,
    'party_name', entry.party_name,
    'description', entry.description,
    'initial_amount', entry.initial_amount::text,
    'paid_amount', coalesce(payments.paid_amount, 0)::text,
    'remaining_amount', (entry.initial_amount - coalesce(payments.paid_amount, 0))::text,
    'transaction_date', entry.transaction_date::text,
    'due_date', entry.due_date::text,
    'note', entry.note,
    'source_kind', entry.source_kind,
    'status', case when coalesce(payments.paid_amount, 0) >= entry.initial_amount then 'paid'
      when coalesce(payments.paid_amount, 0) > 0 then 'partial' else 'unpaid' end,
    'payments', coalesce(payments.rows, '[]'::jsonb),
    'history', coalesce(history.rows, '[]'::jsonb)
  ) into v_result
  from public.debt_entries entry
  left join lateral (
    select sum(payment.amount) as paid_amount,
      jsonb_agg(jsonb_build_object(
        'id', payment.id, 'amount', payment.amount::text,
        'payment_date', payment.payment_date::text, 'note', payment.note,
        'created_at', payment.created_at
      ) order by payment.payment_date desc, payment.created_at desc) as rows
    from public.debt_payments payment where payment.debt_id = entry.id
  ) payments on true
  left join lateral (
    select jsonb_agg(jsonb_build_object(
      'action', event.action, 'details', event.details, 'created_at', event.created_at
    ) order by event.created_at desc) as rows
    from public.debt_history event where event.debt_id = entry.id
  ) history on true
  where entry.id = p_debt_id;
  if v_result is null then raise exception 'Debt entry not found'; end if;
  return v_result;
end;
$$;

create or replace function public.list_debt_entries(
  p_direction text default 'all',
  p_status text default 'all',
  p_search text default '',
  p_from date default null,
  p_to date default null,
  p_limit integer default 200
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_result jsonb;
begin
  if not public.is_owner() then raise exception 'Only an owner can view debts'; end if;
  if p_from is not null and p_to is not null and p_from > p_to then
    raise exception 'Date range is invalid';
  end if;
  if coalesce(p_direction, 'all') not in ('all', 'payable', 'receivable')
     or coalesce(p_status, 'all') not in ('all', 'unpaid', 'partial', 'paid') then
    raise exception 'Debt filter is invalid';
  end if;
  select coalesce(jsonb_agg(item.payload order by item.transaction_date desc, item.created_at desc), '[]'::jsonb)
  into v_result
  from (
    select entry.transaction_date, entry.created_at,
      jsonb_build_object(
        'id', entry.id,
        'direction', entry.direction,
        'party_name', entry.party_name,
        'description', entry.description,
        'initial_amount', entry.initial_amount::text,
        'paid_amount', coalesce(paid.amount, 0)::text,
        'remaining_amount', (entry.initial_amount - coalesce(paid.amount, 0))::text,
        'transaction_date', entry.transaction_date::text,
        'due_date', entry.due_date::text,
        'note', entry.note,
        'source_kind', entry.source_kind,
        'status', case when coalesce(paid.amount, 0) >= entry.initial_amount then 'paid'
          when coalesce(paid.amount, 0) > 0 then 'partial' else 'unpaid' end,
        'overdue', entry.due_date < (clock_timestamp() at time zone 'Asia/Jakarta')::date
          and coalesce(paid.amount, 0) < entry.initial_amount,
        'due_soon', entry.due_date between (clock_timestamp() at time zone 'Asia/Jakarta')::date
          and (clock_timestamp() at time zone 'Asia/Jakarta')::date + 7
          and coalesce(paid.amount, 0) < entry.initial_amount
      ) as payload
    from public.debt_entries entry
    left join lateral (
      select coalesce(sum(payment.amount), 0) as amount
      from public.debt_payments payment where payment.debt_id = entry.id
    ) paid on true
    where (coalesce(p_direction, 'all') = 'all' or entry.direction = p_direction)
      and (p_from is null or entry.transaction_date >= p_from)
      and (p_to is null or entry.transaction_date <= p_to)
      and (coalesce(p_search, '') = ''
        or entry.party_name ilike '%' || p_search || '%'
        or entry.description ilike '%' || p_search || '%')
      and (
        coalesce(p_status, 'all') = 'all'
        or (p_status = 'paid' and coalesce(paid.amount, 0) >= entry.initial_amount)
        or (p_status = 'partial' and coalesce(paid.amount, 0) > 0 and coalesce(paid.amount, 0) < entry.initial_amount)
        or (p_status = 'unpaid' and coalesce(paid.amount, 0) = 0)
      )
    order by entry.transaction_date desc, entry.created_at desc
    limit least(greatest(coalesce(p_limit, 200), 1), 500)
  ) item;
  return v_result;
end;
$$;

create or replace function public.add_debt_payment(
  p_debt_id uuid,
  p_amount numeric,
  p_payment_date date,
  p_note text,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_entry public.debt_entries;
  v_paid numeric;
  v_payment public.debt_payments;
begin
  if not public.is_owner() then raise exception 'Only an owner can record debt payments'; end if;
  if p_request_id is null then raise exception 'Request ID is required'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 0));
  select * into v_payment from public.debt_payments where request_id = p_request_id;
  if v_payment.id is not null then
    if v_payment.created_by <> auth.uid() then raise exception 'Request ID already belongs to another user'; end if;
    if v_payment.debt_id <> p_debt_id
       or v_payment.amount <> p_amount
       or v_payment.payment_date is distinct from p_payment_date
       or v_payment.note <> coalesce(p_note, '') then
      raise exception 'Request ID was already used for a different payment';
    end if;
    return public.get_debt_entry(v_payment.debt_id);
  end if;
  select * into v_entry from public.debt_entries where id = p_debt_id for update;
  if v_entry.id is null then raise exception 'Debt entry not found'; end if;
  if p_amount is null or p_amount <= 0 or not public.is_finite_numeric(p_amount)
     or p_amount <> round(p_amount, 4) or p_payment_date is null then
    raise exception 'Payment amount or date is invalid';
  end if;
  select coalesce(sum(amount), 0) into v_paid
  from public.debt_payments where debt_id = v_entry.id;
  if p_amount > v_entry.initial_amount - v_paid then
    raise exception 'Payment exceeds the remaining balance';
  end if;
  insert into public.debt_payments (debt_id, amount, payment_date, note, request_id, created_by)
  values (v_entry.id, p_amount, p_payment_date, coalesce(p_note, ''), p_request_id, auth.uid())
  returning * into v_payment;
  insert into public.debt_history (debt_id, action, details, created_by)
  values (v_entry.id, 'payment', jsonb_build_object(
    'payment_id', v_payment.id, 'amount', v_payment.amount::text,
    'payment_date', v_payment.payment_date::text, 'note', v_payment.note
  ), auth.uid());
  return public.get_debt_entry(v_entry.id);
end;
$$;

create or replace function public.get_owner_phase9_dashboard(
  p_from date,
  p_to date
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_result jsonb;
begin
  if not public.is_owner() then raise exception 'Only an owner can view financial analytics'; end if;
  if p_from is null or p_to is null or p_from > p_to then raise exception 'Date range is invalid'; end if;
  select jsonb_build_object(
    'payable_balance', (select coalesce(sum(entry.initial_amount - paid.amount), 0)::text
      from public.debt_entries entry
      cross join lateral (select coalesce(sum(payment.amount), 0) as amount from public.debt_payments payment where payment.debt_id = entry.id) paid
      where entry.direction = 'payable' and entry.source_kind <> 'personal' and paid.amount < entry.initial_amount),
    'receivable_balance', (select coalesce(sum(entry.initial_amount - paid.amount), 0)::text
      from public.debt_entries entry
      cross join lateral (select coalesce(sum(payment.amount), 0) as amount from public.debt_payments payment where payment.debt_id = entry.id) paid
      where entry.direction = 'receivable' and entry.source_kind <> 'personal' and paid.amount < entry.initial_amount),
    'open_debt_count', (select count(*) from public.debt_entries entry
      cross join lateral (select coalesce(sum(payment.amount), 0) as amount from public.debt_payments payment where payment.debt_id = entry.id) paid
      where paid.amount < entry.initial_amount and entry.source_kind <> 'personal'),
    'unreconciled_legacy_credit_sales_count', (select count(*)
      from public.sales sale
      where sale.payment_method = 'credit'
        and not exists (select 1 from public.debt_entries entry where entry.related_sale_id = sale.id)),
    'unreconciled_legacy_credit_sales_value', (select coalesce(sum(sale.total_amount), 0)::text
      from public.sales sale
      where sale.payment_method = 'credit'
        and not exists (select 1 from public.debt_entries entry where entry.related_sale_id = sale.id)),
    'payable_paid_period', (select coalesce(sum(payment.amount), 0)::text
      from public.debt_payments payment join public.debt_entries entry on entry.id = payment.debt_id
      where entry.direction = 'payable' and entry.source_kind <> 'personal' and payment.payment_date between p_from and p_to),
    'receivable_collected_period', (select coalesce(sum(payment.amount), 0)::text
      from public.debt_payments payment join public.debt_entries entry on entry.id = payment.debt_id
      where entry.direction = 'receivable' and entry.source_kind <> 'personal' and payment.payment_date between p_from and p_to),
    'internal_usage_value_period', (select coalesce(sum(total_cost_snapshot), 0)::text
      from public.internal_usages where usage_date between p_from and p_to)
  ) into v_result;
  return v_result;
end;
$$;

create or replace function public.get_owner_phase9_report(
  p_from date,
  p_to date
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_result jsonb;
begin
  if not public.is_owner() then raise exception 'Only an owner can view financial reports'; end if;
  if p_from is null or p_to is null or p_from > p_to then raise exception 'Date range is invalid'; end if;
  select jsonb_build_object(
    'cash_received_total', (select coalesce(sum(total_amount), 0)::text
      from public.sales
      where payment_method in ('cash', 'transfer', 'qris')
        and (created_at at time zone 'Asia/Jakarta')::date between p_from and p_to),
    'credit_sales_total', (select coalesce(sum(total_amount), 0)::text
      from public.sales
      where payment_method = 'credit'
        and (created_at at time zone 'Asia/Jakarta')::date between p_from and p_to),
    'unreconciled_legacy_credit_sales_count', (select count(*)
      from public.sales sale
      where sale.payment_method = 'credit'
        and (sale.created_at at time zone 'Asia/Jakarta')::date between p_from and p_to
        and not exists (select 1 from public.debt_entries entry where entry.related_sale_id = sale.id)),
    'unreconciled_legacy_credit_sales_value', (select coalesce(sum(sale.total_amount), 0)::text
      from public.sales sale
      where sale.payment_method = 'credit'
        and (sale.created_at at time zone 'Asia/Jakarta')::date between p_from and p_to
        and not exists (select 1 from public.debt_entries entry where entry.related_sale_id = sale.id)),
    'sales_by_method', coalesce((select jsonb_agg(jsonb_build_object(
      'payment_method', sales.payment_method, 'transaction_count', sales.transaction_count,
      'revenue', sales.revenue::text
    ) order by sales.payment_method) from (
      select payment_method, count(*) as transaction_count, sum(total_amount) as revenue
      from public.sales
      where (created_at at time zone 'Asia/Jakarta')::date between p_from and p_to
      group by payment_method
    ) sales), '[]'::jsonb),
    'debt_payments', coalesce((select jsonb_agg(jsonb_build_object(
      'direction', payments.direction, 'amount', payments.amount::text
    ) order by payments.direction) from (
      select entry.direction, sum(payment.amount) as amount
      from public.debt_payments payment
      join public.debt_entries entry on entry.id = payment.debt_id
      where payment.payment_date between p_from and p_to and entry.source_kind <> 'personal'
      group by entry.direction
    ) payments), '[]'::jsonb),
    'internal_usage', jsonb_build_object(
      'total_value', (select coalesce(sum(total_cost_snapshot), 0)::text from public.internal_usages where usage_date between p_from and p_to),
      'by_product', coalesce((select jsonb_agg(jsonb_build_object(
        'product_name', product_usage.product_name_snapshot,
        'base_unit', product_usage.base_unit,
        'quantity', product_usage.quantity::text,
        'total_cost', product_usage.total_cost::text,
        'usage_count', product_usage.usage_count
      ) order by product_usage.total_cost desc, product_usage.product_name_snapshot)
      from (
        select usage.product_id, usage.product_name_snapshot, product.unit as base_unit,
          sum(usage.base_quantity) as quantity,
          sum(usage.total_cost_snapshot) as total_cost,
          count(*)::integer as usage_count
        from public.internal_usages usage
        join public.products product on product.id = usage.product_id
        where usage.usage_date between p_from and p_to
        group by usage.product_id, usage.product_name_snapshot, product.unit
      ) product_usage), '[]'::jsonb),
      'rows', coalesce((select jsonb_agg(jsonb_build_object(
        'product_name', usage.product_name_snapshot,
        'quantity', usage.transaction_quantity::text,
        'unit_name', usage.unit_name_snapshot,
        'total_cost', usage.total_cost_snapshot::text,
        'usage_date', usage.usage_date::text,
        'note', usage.note
      ) order by usage.usage_date desc, usage.created_at desc)
      from public.internal_usages usage where usage.usage_date between p_from and p_to), '[]'::jsonb)
    ),
    'purchase_records', jsonb_build_object(
      'count', (select count(*) from public.purchases where purchase_date between p_from and p_to and status = 'completed'),
      'recorded_total', (select coalesce(sum(total_amount), 0)::text from public.purchases where purchase_date between p_from and p_to and status = 'completed'),
      'by_payment_status', coalesce((select jsonb_agg(jsonb_build_object(
        'payment_status', purchases.payment_status,
        'transaction_count', purchases.transaction_count,
        'amount', purchases.amount::text
      ) order by purchases.payment_status) from (
        select payment_status, count(*) as transaction_count, sum(total_amount) as amount
        from public.purchases
        where purchase_date between p_from and p_to and status = 'completed'
        group by payment_status
      ) purchases), '[]'::jsonb),
      'note', 'Pembelian lama berstatus belum diketahui. Pembelian baru mencatat tunai atau kredit; pembayaran utang dicatat terpisah.'
    )
  ) into v_result;
  return v_result;
end;
$$;

create or replace function public.record_credit_sale(
  p_reference_number text,
  p_customer_name text,
  p_items jsonb,
  p_discount_type text,
  p_discount_value numeric,
  p_due_date date,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_receipt jsonb;
  v_sale_id uuid;
  v_total numeric;
  v_debt_id uuid;
  v_request public.credit_sale_requests;
  v_payload jsonb;
begin
  if not public.is_authenticated_user() then raise exception 'Authentication required'; end if;
  if p_request_id is null or btrim(coalesce(p_customer_name, '')) = '' then
    raise exception 'Customer name and request ID are required';
  end if;
  v_payload := jsonb_build_object(
    'reference_number', p_reference_number,
    'customer_name', btrim(p_customer_name),
    'items', p_items,
    'discount_type', p_discount_type,
    'discount_value', p_discount_value,
    'due_date', p_due_date
  );
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 0));
  select * into v_request from public.credit_sale_requests where request_id = p_request_id;
  if v_request.request_id is not null then
    if v_request.actor_id <> auth.uid() then
      raise exception 'Request ID already belongs to another user';
    end if;
    if v_request.payload <> v_payload then
      raise exception 'Request ID was already used for a different credit sale';
    end if;
    return v_request.receipt;
  end if;
  if p_due_date is not null and p_due_date < (clock_timestamp() at time zone 'Asia/Jakarta')::date then
    raise exception 'Due date cannot be in the past';
  end if;

  v_receipt := public.record_sale(
    p_reference_number, 'transfer', p_items, p_discount_type, p_discount_value, null
  );
  v_sale_id := (v_receipt->>'sale_id')::uuid;
  v_total := (v_receipt->>'total_amount')::numeric;
  if v_total <= 0 then raise exception 'Credit sale total must be greater than zero'; end if;

  update public.sales set payment_method = 'credit' where id = v_sale_id;
  insert into public.debt_entries (
    direction, party_name, description, initial_amount, transaction_date, due_date,
    note, source_kind, created_by, creation_request_id, related_sale_id
  ) values (
    'receivable', btrim(p_customer_name),
    'Penjualan kredit ' || coalesce(v_receipt->>'reference_number', ''),
    v_total, ((v_receipt->>'created_at')::timestamptz at time zone 'Asia/Jakarta')::date,
    p_due_date, 'Dibuat otomatis dari transaksi kasir kredit.',
    'store_goods', auth.uid(), v_sale_id, v_sale_id
  ) returning id into v_debt_id;
  insert into public.debt_history (debt_id, action, details, created_by)
  values (v_debt_id, 'created', jsonb_build_object('source', 'credit_sale', 'sale_id', v_sale_id), auth.uid());

  v_receipt := v_receipt || jsonb_build_object(
    'payment_method', 'credit',
    'customer_name', btrim(p_customer_name),
    'due_date', p_due_date
  );
  insert into public.credit_sale_requests (request_id, actor_id, payload, receipt)
  values (p_request_id, auth.uid(), v_payload, v_receipt);
  return v_receipt;
end;
$$;

create or replace function public.record_purchase_with_terms(
  p_supplier_id uuid,
  p_reference_number text,
  p_items jsonb,
  p_payment_status text,
  p_due_date date,
  p_purchase_date date,
  p_request_id uuid
)
returns public.purchases
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_purchase public.purchases;
  v_request public.purchase_record_requests;
  v_supplier_name text;
  v_debt_id uuid;
  v_payload jsonb;
begin
  if not public.is_owner() then raise exception 'Only an owner can record purchases'; end if;
  if p_payment_status not in ('paid', 'credit') or p_request_id is null or p_purchase_date is null then
    raise exception 'Purchase payment details are invalid';
  end if;
  v_payload := jsonb_build_object(
    'supplier_id', p_supplier_id,
    'reference_number', p_reference_number,
    'items', p_items,
    'payment_status', p_payment_status,
    'due_date', p_due_date,
    'purchase_date', p_purchase_date
  );
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 0));
  select * into v_request from public.purchase_record_requests where request_id = p_request_id;
  if v_request.request_id is not null then
    if v_request.actor_id <> auth.uid() then
      raise exception 'Request ID already belongs to another user';
    end if;
    if v_request.payload <> v_payload then
      raise exception 'Request ID was already used for a different purchase';
    end if;
    select * into v_purchase
    from public.purchases
    where id = v_request.purchase_id;
    return v_purchase;
  end if;
  if p_payment_status = 'credit' and p_due_date is not null and p_due_date < p_purchase_date then
    raise exception 'Due date cannot be before purchase date';
  end if;

  v_purchase := public.record_purchase(p_supplier_id, p_reference_number, p_items);
  update public.purchases
  set payment_status = p_payment_status, purchase_date = p_purchase_date
  where id = v_purchase.id
  returning * into v_purchase;
  if p_payment_status = 'credit' then
    select name into v_supplier_name from public.suppliers where id = p_supplier_id;
    insert into public.debt_entries (
      direction, party_name, description, initial_amount, transaction_date, due_date,
      note, source_kind, created_by, creation_request_id, related_purchase_id
    ) values (
      'payable', coalesce(v_supplier_name, 'Pemasok'),
      'Pembelian kredit ' || coalesce(p_reference_number, ''),
      v_purchase.total_amount, p_purchase_date, p_due_date,
      'Dibuat otomatis dari transaksi pembelian kredit.',
      'store_goods', auth.uid(), v_purchase.id, v_purchase.id
    ) returning id into v_debt_id;
    insert into public.debt_history (debt_id, action, details, created_by)
    values (v_debt_id, 'created', jsonb_build_object('source', 'credit_purchase', 'purchase_id', v_purchase.id), auth.uid());
  end if;
  insert into public.purchase_record_requests (request_id, actor_id, payload, purchase_id)
  values (p_request_id, auth.uid(), v_payload, v_purchase.id);
  return v_purchase;
end;
$$;

alter function public.get_owner_sales_report(date, date, text, text, integer, integer)
  rename to get_owner_sales_report_legacy;

create or replace function public.get_owner_sales_report(
  p_from date,
  p_to date,
  p_payment_method text,
  p_search text,
  p_page integer,
  p_page_size integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_result jsonb;
begin
  if lower(btrim(coalesce(p_payment_method, ''))) <> 'credit' then
    return public.get_owner_sales_report_legacy(
      p_from, p_to, p_payment_method, p_search, p_page, p_page_size
    );
  end if;
  if not public.is_owner() then raise exception 'Only an owner can view sales reports'; end if;
  if p_from is null or p_to is null or p_from > p_to then raise exception 'A valid report date range is required'; end if;
  with filtered as (
    select sales.id, sales.reference_number, sales.created_at, sales.subtotal_amount,
      sales.discount_type, sales.discount_value, sales.discount_amount, sales.total_amount,
      sales.payment_method,
      coalesce(sum(item.net_subtotal - item.quantity * item.cost_price_snapshot), 0) as gross_profit,
      count(item.id) as item_count
    from public.sales sales
    left join public.sale_items item on item.sale_id = sales.id
    where sales.payment_method = 'credit'
      and sales.created_at >= (p_from::timestamp at time zone 'Asia/Jakarta')
      and sales.created_at < ((p_to + 1)::timestamp at time zone 'Asia/Jakarta')
      and (coalesce(p_search, '') = ''
        or strpos(lower(coalesce(sales.reference_number, '')), lower(p_search)) > 0
        or strpos(lower(sales.id::text), lower(p_search)) > 0)
    group by sales.id
  ),
  summary as (
    select count(*) as transaction_count, coalesce(sum(total_amount), 0) as revenue,
      coalesce(sum(gross_profit), 0) as gross_profit,
      coalesce(sum(total_amount) / nullif(count(*), 0), 0) as average_transaction,
      coalesce(sum(discount_amount), 0) as discount_amount
    from filtered
  ),
  page_rows as (
    select * from filtered order by created_at desc, id desc
    limit least(greatest(coalesce(p_page_size, 50), 1), 200)
    offset ((least(greatest(coalesce(p_page, 1), 1), 1000000) - 1) * least(greatest(coalesce(p_page_size, 50), 1), 200))
  )
  select jsonb_build_object(
    'from', p_from::text, 'to', p_to::text,
    'page', least(greatest(coalesce(p_page, 1), 1), 1000000),
    'page_size', least(greatest(coalesce(p_page_size, 50), 1), 200),
    'summary', (select jsonb_build_object(
      'transaction_count', transaction_count, 'revenue', revenue::text,
      'discount_amount', discount_amount::text, 'gross_profit', gross_profit::text,
      'average_transaction', average_transaction::text
    ) from summary),
    'total_rows', (select transaction_count from summary),
    'total_pages', greatest(1, ceil((select transaction_count from summary)::numeric / least(greatest(coalesce(p_page_size, 50), 1), 200))::integer),
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
      'sale_id', sale_row.id, 'reference_number', sale_row.reference_number, 'created_at', sale_row.created_at,
      'subtotal_amount', sale_row.subtotal_amount::text, 'discount_type', sale_row.discount_type,
      'discount_value', sale_row.discount_value::text, 'discount_amount', sale_row.discount_amount::text,
      'total_amount', sale_row.total_amount::text, 'payment_method', sale_row.payment_method,
      'gross_profit', sale_row.gross_profit::text, 'item_count', sale_row.item_count,
      'items', coalesce((select jsonb_agg(jsonb_build_object(
        'product_name', item.product_name_snapshot, 'quantity', item.transaction_quantity::text,
        'base_quantity', item.quantity::text, 'unit_name', item.unit_name_snapshot,
        'conversion_factor', item.conversion_factor_snapshot::text,
        'unit_price', item.selling_price_per_unit_snapshot::text,
        'subtotal', item.subtotal::text, 'discount_amount', item.discount_amount::text,
        'total', item.net_subtotal::text,
        'gross_profit', (item.net_subtotal - item.quantity * item.cost_price_snapshot)::text
      ) order by item.line_number) from public.sale_items item where item.sale_id = sale_row.id), '[]'::jsonb)
    ) order by sale_row.created_at desc, sale_row.id desc) from page_rows sale_row), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

revoke execute on function public.record_internal_usage(uuid, uuid, numeric, date, text, uuid) from public, anon;
revoke execute on function public.list_internal_usages(date, date, uuid, integer) from public, anon;
revoke execute on function public.adjust_stock_in_unit_safe(uuid, uuid, numeric, text, uuid) from public, anon;
revoke execute on function public.save_debt_entry(uuid, text, text, text, numeric, date, date, text, text, uuid) from public, anon;
revoke execute on function public.get_debt_entry(uuid) from public, anon;
revoke execute on function public.list_debt_entries(text, text, text, date, date, integer) from public, anon;
revoke execute on function public.add_debt_payment(uuid, numeric, date, text, uuid) from public, anon;
revoke execute on function public.get_owner_phase9_dashboard(date, date) from public, anon;
revoke execute on function public.get_owner_phase9_report(date, date) from public, anon;
revoke execute on function public.record_credit_sale(text, text, jsonb, text, numeric, date, uuid) from public, anon;
revoke execute on function public.record_purchase_with_terms(uuid, text, jsonb, text, date, date, uuid) from public, anon;
revoke execute on function public.get_owner_sales_report(date, date, text, text, integer, integer) from public, anon;
revoke execute on function public.get_owner_sales_report_legacy(date, date, text, text, integer, integer) from public, anon;
revoke execute on function public.record_sale(text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.adjust_stock_safe(uuid, numeric, text) from public, anon, authenticated;

grant execute on function public.record_internal_usage(uuid, uuid, numeric, date, text, uuid) to authenticated;
grant execute on function public.list_internal_usages(date, date, uuid, integer) to authenticated;
grant execute on function public.adjust_stock_in_unit_safe(uuid, uuid, numeric, text, uuid) to authenticated;
grant execute on function public.save_debt_entry(uuid, text, text, text, numeric, date, date, text, text, uuid) to authenticated;
grant execute on function public.get_debt_entry(uuid) to authenticated;
grant execute on function public.list_debt_entries(text, text, text, date, date, integer) to authenticated;
grant execute on function public.add_debt_payment(uuid, numeric, date, text, uuid) to authenticated;
grant execute on function public.get_owner_phase9_dashboard(date, date) to authenticated;
grant execute on function public.get_owner_phase9_report(date, date) to authenticated;
grant execute on function public.record_credit_sale(text, text, jsonb, text, numeric, date, uuid) to authenticated;
grant execute on function public.record_purchase_with_terms(uuid, text, jsonb, text, date, date, uuid) to authenticated;
grant execute on function public.get_owner_sales_report(date, date, text, text, integer, integer) to authenticated;

commit;
