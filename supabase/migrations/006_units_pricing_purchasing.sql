begin;

alter table public.store_settings
  add column if not exists default_profit_method text not null default 'markup',
  add column if not exists default_profit_rate numeric(7,4) not null default 20;

alter table public.store_settings
  drop constraint if exists store_settings_profit_method_valid;
alter table public.store_settings
  add constraint store_settings_profit_method_valid
  check (default_profit_method in ('markup', 'margin'));
alter table public.store_settings
  drop constraint if exists store_settings_profit_rate_valid;
alter table public.store_settings
  add constraint store_settings_profit_rate_valid
  check (
    default_profit_rate >= 0
    and public.is_finite_numeric(default_profit_rate)
    and (default_profit_method <> 'margin' or default_profit_rate < 100)
  );

alter table public.products
  add column if not exists profit_method text,
  add column if not exists target_profit_rate numeric(7,4);
alter table public.products
  alter column stock type numeric(18,6),
  alter column minimum_stock type numeric(18,6);
alter table public.products
  drop constraint if exists products_profit_method_valid;
alter table public.products
  add constraint products_profit_method_valid
  check (profit_method is null or profit_method in ('markup', 'margin'));
alter table public.products
  drop constraint if exists products_target_profit_valid;
alter table public.products
  add constraint products_target_profit_valid
  check (
    (profit_method is null and target_profit_rate is null)
    or (
      profit_method is not null
      and target_profit_rate is not null
      and target_profit_rate >= 0
      and public.is_finite_numeric(target_profit_rate)
      and (profit_method <> 'margin' or target_profit_rate < 100)
    )
  );

create table if not exists public.product_units (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  name text not null,
  conversion_factor numeric(18,6) not null,
  selling_price numeric(15,4) not null default 0,
  is_base boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint product_units_name_nonempty check (btrim(name) <> ''),
  constraint product_units_factor_valid check (
    conversion_factor > 0 and public.is_finite_numeric(conversion_factor)
  ),
  constraint product_units_price_valid check (
    selling_price >= 0 and public.is_finite_numeric(selling_price)
  ),
  constraint product_units_product_name_unique unique (product_id, name)
);

create table if not exists app_private.product_pricing_context (
  transaction_id bigint not null,
  product_id uuid not null,
  actor_id uuid not null,
  primary key (transaction_id, product_id)
);
alter table app_private.product_pricing_context enable row level security;
revoke all on app_private.product_pricing_context from public, anon, authenticated;

create unique index if not exists product_units_one_base_idx
  on public.product_units (product_id) where is_base;
create index if not exists product_units_product_idx
  on public.product_units (product_id);

alter table public.product_batches
  alter column quantity type numeric(18,6);
alter table public.purchase_items
  alter column quantity type numeric(18,6);
alter table public.sale_items
  alter column quantity type numeric(18,6);
alter table public.sale_item_batches
  alter column quantity type numeric(18,6);
alter table public.stock_movements
  alter column quantity_change type numeric(18,6),
  alter column previous_stock type numeric(18,6),
  alter column new_stock type numeric(18,6);

alter table public.purchases
  add column if not exists purchase_date date;
update public.purchases
set purchase_date = created_at::date
where purchase_date is null;
alter table public.purchases
  alter column purchase_date set default current_date,
  alter column purchase_date set not null;

alter table public.product_units enable row level security;
drop policy if exists "Product units: authenticated select" on public.product_units;
create policy "Product units: authenticated select" on public.product_units
  for select to authenticated using (public.is_authenticated_user());
revoke all on public.product_units from public, anon, authenticated;
grant select on public.product_units to authenticated;

revoke select on public.products from public, anon, authenticated;
grant select (
  id, name, barcode, category_id, supplier_id, unit, selling_price, stock,
  minimum_stock, description, image_path, is_active, created_at, updated_at,
  profit_method, target_profit_rate
) on public.products to authenticated;

insert into public.product_units (
  product_id, name, conversion_factor, selling_price, is_base
)
select id, unit, 1, selling_price, true
from public.products
on conflict (product_id, name) do nothing;

alter table public.purchase_items
  add column if not exists unit_id uuid references public.product_units(id) on delete set null,
  add column if not exists transaction_quantity numeric(15,6) not null default 0,
  add column if not exists unit_name_snapshot text not null default '',
  add column if not exists conversion_factor_snapshot numeric(18,6) not null default 1,
  add column if not exists purchase_price_per_unit_snapshot numeric(15,4) not null default 0;

alter table public.sale_items
  add column if not exists unit_id uuid references public.product_units(id) on delete set null,
  add column if not exists transaction_quantity numeric(15,6) not null default 0,
  add column if not exists unit_name_snapshot text not null default '',
  add column if not exists conversion_factor_snapshot numeric(18,6) not null default 1,
  add column if not exists selling_price_per_unit_snapshot numeric(15,4) not null default 0;

update public.purchase_items pi
set transaction_quantity = pi.quantity,
    unit_name_snapshot = p.unit,
    purchase_price_per_unit_snapshot = pi.purchase_price
from public.products p
where p.id = pi.product_id
  and pi.transaction_quantity = 0;

update public.sale_items si
set transaction_quantity = si.quantity,
    unit_name_snapshot = p.unit,
    selling_price_per_unit_snapshot = si.selling_price
from public.products p
where p.id = si.product_id
  and si.transaction_quantity = 0;

alter table public.purchase_items
  drop constraint if exists purchase_items_transaction_snapshot_valid;
alter table public.purchase_items
  add constraint purchase_items_transaction_snapshot_valid check (
    transaction_quantity > 0
    and public.is_finite_numeric(transaction_quantity)
    and btrim(unit_name_snapshot) <> ''
    and conversion_factor_snapshot > 0
    and public.is_finite_numeric(conversion_factor_snapshot)
    and purchase_price_per_unit_snapshot >= 0
    and public.is_finite_numeric(purchase_price_per_unit_snapshot)
  );
alter table public.sale_items
  drop constraint if exists sale_items_transaction_snapshot_valid;
alter table public.sale_items
  add constraint sale_items_transaction_snapshot_valid check (
    transaction_quantity > 0
    and public.is_finite_numeric(transaction_quantity)
    and btrim(unit_name_snapshot) <> ''
    and conversion_factor_snapshot > 0
    and public.is_finite_numeric(conversion_factor_snapshot)
    and selling_price_per_unit_snapshot >= 0
    and public.is_finite_numeric(selling_price_per_unit_snapshot)
  );

create or replace function public.seed_product_base_unit()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  insert into public.product_units (
    product_id, name, conversion_factor, selling_price, is_base
  ) values (
    new.id, new.unit, 1, new.selling_price, true
  );
  return new;
end;
$$;

drop trigger if exists seed_product_base_unit on public.products;
create trigger seed_product_base_unit
  after insert on public.products
  for each row execute function public.seed_product_base_unit();
revoke execute on function public.seed_product_base_unit() from public, anon, authenticated;

create or replace function public.prevent_direct_base_unit_pricing_change()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if old.unit is distinct from new.unit
     or old.selling_price is distinct from new.selling_price then
    if not exists (
      select 1
      from app_private.product_pricing_context
      where transaction_id = pg_catalog.txid_current()
        and product_id = old.id
        and actor_id = auth.uid()
    ) then
      raise exception 'Base unit and price changes must use product pricing management';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists protect_direct_base_unit_pricing_change on public.products;
create trigger protect_direct_base_unit_pricing_change
  before update of unit, selling_price on public.products
  for each row execute function public.prevent_direct_base_unit_pricing_change();
revoke execute on function public.prevent_direct_base_unit_pricing_change() from public, anon, authenticated;

create or replace function public.save_product_pricing(
  p_product_id uuid,
  p_base_unit text,
  p_use_default_target boolean,
  p_profit_method text,
  p_target_profit_rate numeric,
  p_units jsonb
)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_product public.products;
  v_unit jsonb;
  v_name text;
  v_factor numeric;
  v_price numeric;
  v_is_base boolean;
  v_saved_unit_id uuid;
  v_base_count integer := 0;
  v_unit_count integer := 0;
begin
  if not public.is_owner() then
    raise exception 'Only an owner can manage product units and prices';
  end if;
  if p_product_id is null or btrim(coalesce(p_base_unit, '')) = '' then
    raise exception 'Product and base unit are required';
  end if;
  if p_use_default_target is null then
    raise exception 'Select whether to use the default profit target';
  end if;
  if p_units is null or jsonb_typeof(p_units) <> 'array'
     or jsonb_array_length(p_units) = 0 then
    raise exception 'At least one product unit is required';
  end if;
  if not p_use_default_target then
    if p_profit_method not in ('markup', 'margin')
       or p_target_profit_rate is null
       or not public.is_finite_numeric(p_target_profit_rate)
       or p_target_profit_rate < 0
       or (p_profit_method = 'margin' and p_target_profit_rate >= 100) then
      raise exception 'Profit method or target rate is invalid';
    end if;
  end if;

  select * into v_product
  from public.products
  where id = p_product_id
  for update;
  if v_product.id is null then
    raise exception 'Product not found';
  end if;
  if btrim(p_base_unit) is distinct from v_product.unit
     and (
       v_product.stock > 0
       or exists (select 1 from public.purchase_items where product_id = p_product_id)
       or exists (select 1 from public.sale_items where product_id = p_product_id)
       or exists (select 1 from public.stock_movements where product_id = p_product_id)
     ) then
    raise exception 'Base unit cannot be changed after stock or transaction history exists';
  end if;

  for v_unit in select value from jsonb_array_elements(p_units)
  loop
    v_name := btrim(coalesce(v_unit->>'name', ''));
    v_is_base := coalesce((v_unit->>'is_base')::boolean, false);
    begin
      v_factor := (v_unit->>'conversion_factor')::numeric;
      v_price := (v_unit->>'selling_price')::numeric;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Unit conversion and price must be numeric';
    end;
    if v_name = '' or v_factor is null or v_factor <= 0
       or not public.is_finite_numeric(v_factor) then
      raise exception 'Unit name and positive finite conversion are required';
    end if;
    if v_price is null or v_price < 0 or not public.is_finite_numeric(v_price) then
      raise exception 'Unit selling price must be finite and non-negative';
    end if;
    if v_is_base then
      v_base_count := v_base_count + 1;
      if v_name <> btrim(p_base_unit) or v_factor <> 1 then
        raise exception 'Base unit must match the product base unit with factor 1';
      end if;
    end if;
    v_unit_count := v_unit_count + 1;
  end loop;

  if v_base_count <> 1 then
    raise exception 'Exactly one base unit is required';
  end if;
  if (
    select count(distinct lower(btrim(value->>'name')))
    from jsonb_array_elements(p_units)
  ) <> v_unit_count then
    raise exception 'Unit names must be unique for a product';
  end if;

  insert into app_private.product_pricing_context (
    transaction_id, product_id, actor_id
  ) values (
    pg_catalog.txid_current(), p_product_id, auth.uid()
  )
  on conflict (transaction_id, product_id)
  do update set actor_id = excluded.actor_id;

  update public.products
  set unit = btrim(p_base_unit),
      profit_method = case when p_use_default_target then null else p_profit_method end,
      target_profit_rate = case when p_use_default_target then null else p_target_profit_rate end
  where id = p_product_id;

  update public.product_units
  set is_base = false
  where product_id = p_product_id and is_base;

  for v_unit in select value from jsonb_array_elements(p_units)
  loop
    select id into v_saved_unit_id
    from public.product_units
    where product_id = p_product_id
      and lower(name) = lower(btrim(v_unit->>'name'))
    for update;

    if v_saved_unit_id is null then
      insert into public.product_units (
        product_id, name, conversion_factor, selling_price, is_base
      ) values (
        p_product_id,
        btrim(v_unit->>'name'),
        (v_unit->>'conversion_factor')::numeric,
        (v_unit->>'selling_price')::numeric,
        coalesce((v_unit->>'is_base')::boolean, false)
      );
    else
      update public.product_units set
      name = btrim(v_unit->>'name'),
      conversion_factor = (v_unit->>'conversion_factor')::numeric,
      selling_price = (v_unit->>'selling_price')::numeric,
      is_base = coalesce((v_unit->>'is_base')::boolean, false)
      where id = v_saved_unit_id;
    end if;
  end loop;

  delete from public.product_units pu
  where pu.product_id = p_product_id
    and not exists (
      select 1
      from jsonb_array_elements(p_units) item
      where lower(btrim(item->>'name')) = lower(pu.name)
    );

  update public.products p
  set selling_price = pu.selling_price
  from public.product_units pu
  where p.id = p_product_id
    and pu.product_id = p_product_id
    and pu.is_base;

  delete from app_private.product_pricing_context
  where transaction_id = pg_catalog.txid_current()
    and product_id = p_product_id;
end;
$$;

create or replace function public.update_profit_defaults(
  p_profit_method text,
  p_target_profit_rate numeric
)
returns public.store_settings
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_settings public.store_settings;
begin
  if not public.is_owner() then
    raise exception 'Only an owner can update default profit targets';
  end if;
  if p_profit_method not in ('markup', 'margin')
     or p_target_profit_rate is null
     or not public.is_finite_numeric(p_target_profit_rate)
     or p_target_profit_rate < 0
     or (p_profit_method = 'margin' and p_target_profit_rate >= 100) then
    raise exception 'Profit method or target rate is invalid';
  end if;

  update public.store_settings
  set default_profit_method = p_profit_method,
      default_profit_rate = p_target_profit_rate,
      updated_at = now()
  where id = 1
  returning * into v_settings;
  if v_settings.id is null then
    raise exception 'Store settings row is missing';
  end if;
  return v_settings;
end;
$$;

create or replace function public.get_product_costs()
returns table(product_id uuid, purchase_price numeric)
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if not public.is_owner() then
    raise exception 'Only an owner can view product costs';
  end if;
  return query
  select p.id, p.purchase_price
  from public.products p
  order by p.name;
end;
$$;

create or replace function public.record_purchase(
  p_supplier_id uuid,
  p_reference_number text,
  p_items jsonb
)
returns public.purchases
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_purchase public.purchases;
  v_item jsonb;
  v_product public.products;
  v_unit public.product_units;
  v_quantity numeric;
  v_base_quantity numeric;
  v_conversion numeric;
  v_cost_per_unit numeric;
  v_cost_per_base numeric;
  v_subtotal numeric;
  v_total numeric := 0;
  v_batch_id uuid;
  v_new_stock numeric;
  v_weighted_cost numeric;
  v_batch_total numeric;
  v_batch_number text;
  v_purchase_date date;
  v_expiration_date date;
  v_date_text text;
  v_supplier_id uuid;
  v_product_id uuid;
  v_unit_id uuid;
  v_header_date date;
begin
  if not public.is_owner() then
    raise exception 'Only an owner can record purchases';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 then
    raise exception 'At least one purchase item is required';
  end if;
  if p_supplier_id is not null and not exists (
    select 1 from public.suppliers where id = p_supplier_id and is_active
  ) then
    raise exception 'Supplier is unavailable or archived';
  end if;

  insert into public.purchases (
    supplier_id, reference_number, total_amount, status, created_by
  ) values (
    p_supplier_id, nullif(btrim(coalesce(p_reference_number, '')), ''),
    0, 'completed', auth.uid()
  )
  returning * into v_purchase;

  for v_item in
    select item.value
    from jsonb_array_elements(p_items) with ordinality as item(value, ordinal)
    order by public.safe_uuid(item.value->>'product_id'), item.ordinal
  loop
    begin
      v_quantity := nullif(btrim(coalesce(v_item->>'quantity', '')), '')::numeric;
      v_cost_per_unit := nullif(btrim(coalesce(v_item->>'purchase_price', '')), '')::numeric;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Purchase quantity and cost must be numeric';
    end;
    if v_quantity is null or v_quantity <= 0 or not public.is_finite_numeric(v_quantity) then
      raise exception 'Purchase quantity must be finite and greater than zero';
    end if;
    if v_cost_per_unit is null or v_cost_per_unit < 0
       or not public.is_finite_numeric(v_cost_per_unit) then
      raise exception 'Purchase cost must be finite and non-negative';
    end if;
    v_product_id := public.safe_uuid(v_item->>'product_id');
    if v_product_id is null then
      raise exception 'Valid product ID is required';
    end if;

    select * into v_product
    from public.products
    where id = v_product_id
    for update;
    if v_product.id is null or not v_product.is_active then
      raise exception 'Product not found or inactive';
    end if;

    v_unit_id := public.safe_uuid(v_item->>'unit_id');
    if nullif(btrim(coalesce(v_item->>'unit_id', '')), '') is not null and v_unit_id is null then
      raise exception 'Unit ID is invalid';
    end if;
    if v_unit_id is null then
      select * into v_unit
      from public.product_units
      where product_id = v_product.id and is_base
      for share;
    else
      select * into v_unit
      from public.product_units
      where id = v_unit_id and product_id = v_product.id
      for share;
    end if;
    if v_unit.id is null then
      raise exception 'Selected unit does not belong to this product';
    end if;

    v_conversion := v_unit.conversion_factor;
    v_base_quantity := round(v_quantity * v_conversion, 6);
    v_cost_per_base := v_cost_per_unit / v_conversion;
    v_subtotal := round(v_quantity * v_cost_per_unit, 4);
    if not public.is_finite_numeric(v_base_quantity)
       or not public.is_finite_numeric(v_cost_per_base)
       or not public.is_finite_numeric(v_subtotal) then
      raise exception 'Purchase calculation exceeds the valid numeric range';
    end if;

    select coalesce(sum(quantity), 0)
    into v_batch_total
    from public.product_batches
    where product_id = v_product.id;
    if v_batch_total is distinct from v_product.stock then
      raise exception 'Product stock and batch quantities are inconsistent';
    end if;

    v_date_text := nullif(btrim(coalesce(v_item->>'purchase_date', '')), '');
    v_purchase_date := public.safe_date(v_date_text);
    if v_date_text is not null and v_purchase_date is null then
      raise exception 'Purchase date is invalid';
    end if;
    v_purchase_date := coalesce(v_purchase_date, current_date);
    if v_header_date is null then
      v_header_date := v_purchase_date;
      update public.purchases
      set purchase_date = v_header_date
      where id = v_purchase.id;
    elsif v_purchase_date <> v_header_date then
      raise exception 'All items in one purchase must use the same purchase date';
    end if;
    v_date_text := nullif(btrim(coalesce(v_item->>'expiration_date', '')), '');
    v_expiration_date := public.safe_date(v_date_text);
    if v_date_text is not null and v_expiration_date is null then
      raise exception 'Expiration date is invalid';
    end if;
    if v_expiration_date is not null and v_expiration_date < v_purchase_date then
      raise exception 'Expiration date cannot be before purchase date';
    end if;
    v_supplier_id := public.safe_uuid(v_item->>'supplier_id');
    if nullif(btrim(coalesce(v_item->>'supplier_id', '')), '') is not null
       and v_supplier_id is null then
      raise exception 'Supplier ID is invalid';
    end if;
    v_supplier_id := coalesce(v_supplier_id, p_supplier_id);
    if v_supplier_id is not null and not exists (
      select 1 from public.suppliers where id = v_supplier_id and is_active
    ) then
      raise exception 'Supplier is unavailable or archived';
    end if;

    v_batch_number := nullif(btrim(coalesce(v_item->>'batch_number', '')), '');
    if v_batch_number is null then
      v_batch_number := 'PO-' || replace(v_purchase.id::text, '-', '')
        || '-' || substr(v_product.id::text, 1, 8) || '-' || gen_random_uuid()::text;
    end if;
    insert into public.product_batches (
      product_id, batch_number, quantity, purchase_price,
      purchase_date, expiration_date, supplier_id
    ) values (
      v_product.id, v_batch_number, v_base_quantity, v_cost_per_base,
      v_purchase_date, v_expiration_date, v_supplier_id
    )
    returning id into v_batch_id;

    insert into public.purchase_items (
      purchase_id, product_id, quantity, purchase_price, subtotal, batch_id,
      unit_id, transaction_quantity, unit_name_snapshot,
      conversion_factor_snapshot, purchase_price_per_unit_snapshot
    ) values (
      v_purchase.id, v_product.id, v_base_quantity, v_cost_per_base, v_subtotal, v_batch_id,
      v_unit.id, v_quantity, v_unit.name, v_conversion, v_cost_per_unit
    );

    v_total := v_total + v_subtotal;
    v_weighted_cost := (
      (v_product.stock * v_product.purchase_price)
      + (v_base_quantity * v_cost_per_base)
    ) / nullif(v_product.stock + v_base_quantity, 0);
    v_new_stock := v_product.stock + v_base_quantity;
    if not public.is_finite_numeric(v_total)
       or not public.is_finite_numeric(v_new_stock)
       or not public.is_finite_numeric(coalesce(v_weighted_cost, v_cost_per_base)) then
      raise exception 'Purchase calculation exceeds the valid numeric range';
    end if;

    insert into app_private.inventory_write_context (
      transaction_id, product_id, actor_id, operation
    ) values (
      pg_catalog.txid_current(), v_product.id, auth.uid(), 'record_purchase'
    )
    on conflict (transaction_id, product_id)
    do update set actor_id = excluded.actor_id, operation = excluded.operation;

    update public.products
    set stock = v_new_stock,
        purchase_price = coalesce(v_weighted_cost, v_cost_per_base)
    where id = v_product.id;

    delete from app_private.inventory_write_context
    where transaction_id = pg_catalog.txid_current()
      and product_id = v_product.id;

    insert into public.stock_movements (
      product_id, movement_type, quantity_change, previous_stock,
      new_stock, reference_id, notes, created_by
    ) values (
      v_product.id, 'stock_in', v_base_quantity, v_product.stock,
      v_new_stock, v_purchase.id, 'Pembelian barang', auth.uid()
    );
  end loop;

  update public.purchases
  set total_amount = v_total
  where id = v_purchase.id
  returning * into v_purchase;
  return v_purchase;
end;
$$;

create or replace function public.record_sale(
  p_reference_number text,
  p_payment_method text,
  p_items jsonb
)
returns public.sales
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_sale public.sales;
  v_item jsonb;
  v_product public.products;
  v_unit public.product_units;
  v_quantity numeric;
  v_base_quantity numeric;
  v_conversion numeric;
  v_selling_price numeric;
  v_subtotal numeric;
  v_total numeric := 0;
  v_remaining numeric;
  v_allocated numeric;
  v_batch record;
  v_sale_item_id uuid;
  v_batch_total numeric;
  v_available_batch_total numeric;
  v_product_id uuid;
  v_unit_id uuid;
begin
  if not public.is_authenticated_user() then
    raise exception 'Authentication required';
  end if;
  if btrim(coalesce(p_payment_method, '')) = '' then
    raise exception 'Payment method is required';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 then
    raise exception 'At least one sale item is required';
  end if;

  insert into public.sales (
    reference_number, total_amount, payment_method, created_by
  ) values (
    nullif(btrim(coalesce(p_reference_number, '')), ''),
    0, btrim(p_payment_method), auth.uid()
  )
  returning * into v_sale;

  for v_item in
    select item.value
    from jsonb_array_elements(p_items) with ordinality as item(value, ordinal)
    order by public.safe_uuid(item.value->>'product_id'), item.ordinal
  loop
    begin
      v_quantity := nullif(btrim(coalesce(v_item->>'quantity', '')), '')::numeric;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Sale quantity must be numeric';
    end;
    if v_quantity is null or v_quantity <= 0 or not public.is_finite_numeric(v_quantity) then
      raise exception 'Sale quantity must be finite and greater than zero';
    end if;
    v_product_id := public.safe_uuid(v_item->>'product_id');
    if v_product_id is null then
      raise exception 'Valid product ID is required';
    end if;

    select * into v_product
    from public.products
    where id = v_product_id
    for update;
    if v_product.id is null or not v_product.is_active then
      raise exception 'Product not found or inactive';
    end if;

    v_unit_id := public.safe_uuid(v_item->>'unit_id');
    if nullif(btrim(coalesce(v_item->>'unit_id', '')), '') is not null and v_unit_id is null then
      raise exception 'Unit ID is invalid';
    end if;
    if v_unit_id is null then
      select * into v_unit
      from public.product_units
      where product_id = v_product.id and is_base
      for share;
    else
      select * into v_unit
      from public.product_units
      where id = v_unit_id and product_id = v_product.id
      for share;
    end if;
    if v_unit.id is null then
      raise exception 'Selected unit does not belong to this product';
    end if;

    v_conversion := v_unit.conversion_factor;
    v_base_quantity := round(v_quantity * v_conversion, 6);
    v_selling_price := v_unit.selling_price;
    if not public.is_finite_numeric(v_base_quantity)
       or not public.is_finite_numeric(v_selling_price) then
      raise exception 'Sale calculation exceeds the valid numeric range';
    end if;
    if v_base_quantity > v_product.stock then
      raise exception 'Sale quantity exceeds available stock';
    end if;

    select coalesce(sum(quantity), 0)
    into v_batch_total
    from public.product_batches
    where product_id = v_product.id;
    if v_batch_total is distinct from v_product.stock then
      raise exception 'Product stock and batch quantities are inconsistent';
    end if;
    select coalesce(sum(quantity), 0)
    into v_available_batch_total
    from public.product_batches
    where product_id = v_product.id
      and quantity > 0
      and (expiration_date is null or expiration_date >= current_date);
    if v_base_quantity > v_available_batch_total then
      raise exception 'Sale quantity exceeds unexpired batch stock';
    end if;

    v_subtotal := round(v_quantity * v_selling_price, 4);
    v_total := v_total + v_subtotal;
    if not public.is_finite_numeric(v_subtotal)
       or not public.is_finite_numeric(v_total) then
      raise exception 'Sale total exceeds the valid numeric range';
    end if;

    insert into public.sale_items (
      sale_id, product_id, quantity, selling_price,
      cost_price_snapshot, subtotal, gross_profit, unit_id,
      transaction_quantity, unit_name_snapshot,
      conversion_factor_snapshot, selling_price_per_unit_snapshot
    ) values (
      v_sale.id, v_product.id, v_base_quantity, v_selling_price,
      v_product.purchase_price, v_subtotal,
      v_subtotal - (v_base_quantity * v_product.purchase_price),
      v_unit.id, v_quantity, v_unit.name, v_conversion, v_selling_price
    )
    returning id into v_sale_item_id;

    v_remaining := v_base_quantity;
    for v_batch in
      select id, quantity
      from public.product_batches
      where product_id = v_product.id
        and quantity > 0
        and (expiration_date is null or expiration_date >= current_date)
      order by (expiration_date is null), expiration_date asc, created_at asc
      for update
    loop
      exit when v_remaining <= 0;
      v_allocated := least(v_remaining, v_batch.quantity);
      insert into public.sale_item_batches (sale_item_id, batch_id, quantity)
      values (v_sale_item_id, v_batch.id, v_allocated);
      update public.product_batches
      set quantity = quantity - v_allocated
      where id = v_batch.id;
      v_remaining := v_remaining - v_allocated;
    end loop;
    if v_remaining > 0 then
      raise exception 'Sale quantity exceeds available batch stock';
    end if;

    insert into app_private.inventory_write_context (
      transaction_id, product_id, actor_id, operation
    ) values (
      pg_catalog.txid_current(), v_product.id, auth.uid(), 'record_sale'
    )
    on conflict (transaction_id, product_id)
    do update set actor_id = excluded.actor_id, operation = excluded.operation;
    update public.products
    set stock = stock - v_base_quantity
    where id = v_product.id
    returning * into v_product;
    delete from app_private.inventory_write_context
    where transaction_id = pg_catalog.txid_current()
      and product_id = v_product.id;

    insert into public.stock_movements (
      product_id, movement_type, quantity_change, previous_stock,
      new_stock, reference_id, notes, created_by
    ) values (
      v_product.id, 'stock_out', -v_base_quantity,
      v_product.stock + v_base_quantity, v_product.stock,
      v_sale.id, 'Penjualan barang', auth.uid()
    );
  end loop;

  update public.sales
  set total_amount = v_total
  where id = v_sale.id
  returning * into v_sale;
  return v_sale;
end;
$$;

create or replace function public.set_product_unit_updated_at()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists set_product_unit_updated_at on public.product_units;
create trigger set_product_unit_updated_at
  before update on public.product_units
  for each row execute function public.set_product_unit_updated_at();

revoke execute on function public.save_product_pricing(uuid, text, boolean, text, numeric, jsonb) from public, anon;
revoke execute on function public.update_profit_defaults(text, numeric) from public, anon;
revoke execute on function public.get_product_costs() from public, anon;
revoke execute on function public.record_purchase(uuid, text, jsonb) from public, anon;
revoke execute on function public.record_sale(text, text, jsonb) from public, anon;
grant execute on function public.save_product_pricing(uuid, text, boolean, text, numeric, jsonb) to authenticated;
grant execute on function public.update_profit_defaults(text, numeric) to authenticated;
grant execute on function public.get_product_costs() to authenticated;
grant execute on function public.record_purchase(uuid, text, jsonb) to authenticated;
grant execute on function public.record_sale(text, text, jsonb) to authenticated;

commit;
