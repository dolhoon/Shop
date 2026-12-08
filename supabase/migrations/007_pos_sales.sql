begin;

alter table public.sales
  add column if not exists subtotal_amount numeric(15,4) not null default 0,
  add column if not exists discount_type text not null default 'none',
  add column if not exists discount_value numeric(15,4) not null default 0,
  add column if not exists discount_amount numeric(15,4) not null default 0,
  add column if not exists cash_received numeric(15,4),
  add column if not exists change_amount numeric(15,4) not null default 0;

update public.sales
set subtotal_amount = total_amount
where subtotal_amount = 0 and total_amount > 0;

alter table public.sales
  drop constraint if exists sales_pos_amounts_valid;
alter table public.sales
  add constraint sales_pos_amounts_valid check (
    subtotal_amount >= 0
    and public.is_finite_numeric(subtotal_amount)
    and discount_type in ('none', 'amount', 'percent')
    and discount_value >= 0
    and public.is_finite_numeric(discount_value)
    and discount_amount >= 0
    and public.is_finite_numeric(discount_amount)
    and discount_amount <= subtotal_amount
    and change_amount >= 0
    and public.is_finite_numeric(change_amount)
    and public.is_finite_numeric(total_amount)
    and total_amount = subtotal_amount - discount_amount
    and (cash_received is null or (cash_received >= 0 and public.is_finite_numeric(cash_received)))
    and (discount_type <> 'percent' or discount_value <= 100)
    and (discount_type <> 'none' or (discount_value = 0 and discount_amount = 0))
  );

alter table public.sale_items
  add column if not exists product_name_snapshot text not null default '',
  add column if not exists discount_amount numeric(15,4) not null default 0,
  add column if not exists net_subtotal numeric(15,4) not null default 0,
  add column if not exists line_number integer not null default 0;

update public.sale_items si
set product_name_snapshot = p.name,
    net_subtotal = si.subtotal
from public.products p
where p.id = si.product_id
  and (si.product_name_snapshot = '' or si.net_subtotal = 0);

with numbered_items as (
  select id, row_number() over (partition by sale_id order by id)::integer as item_number
  from public.sale_items
  where line_number = 0
)
update public.sale_items si
set line_number = numbered_items.item_number
from numbered_items
where numbered_items.id = si.id;

alter table public.sale_items
  drop constraint if exists sale_items_pos_values_valid;
alter table public.sale_items
  add constraint sale_items_pos_values_valid check (
    btrim(product_name_snapshot) <> ''
    and discount_amount >= 0
    and public.is_finite_numeric(discount_amount)
    and net_subtotal >= 0
    and public.is_finite_numeric(net_subtotal)
    and net_subtotal = subtotal - discount_amount
    and line_number > 0
  );
create unique index if not exists sale_items_sale_line_idx
  on public.sale_items (sale_id, line_number);

create or replace function public.set_legacy_sale_subtotal()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if new.subtotal_amount = 0
     and new.discount_type = 'none'
     and new.discount_amount = 0
     and new.total_amount > 0 then
    new.subtotal_amount := new.total_amount;
  end if;
  return new;
end;
$$;

drop trigger if exists set_legacy_sale_subtotal on public.sales;
create trigger set_legacy_sale_subtotal
  before update of total_amount on public.sales
  for each row execute function public.set_legacy_sale_subtotal();

create or replace function public.fill_legacy_sale_item_snapshots()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_product public.products;
  v_unit public.product_units;
  v_next_line integer;
begin
  select * into v_product
  from public.products
  where id = new.product_id;
  if v_product.id is null then
    raise exception 'Product not found';
  end if;

  if new.product_name_snapshot = '' then
    new.product_name_snapshot := v_product.name;
  end if;
  if new.transaction_quantity = 0 then
    new.transaction_quantity := new.quantity;
  end if;
  if new.unit_name_snapshot = '' then
    select * into v_unit
    from public.product_units
    where product_id = new.product_id and is_base;
    new.unit_id := coalesce(new.unit_id, v_unit.id);
    new.unit_name_snapshot := coalesce(v_unit.name, v_product.unit);
    new.conversion_factor_snapshot := coalesce(v_unit.conversion_factor, 1);
    new.selling_price_per_unit_snapshot := new.selling_price;
  end if;
  if new.net_subtotal = 0 then
    new.net_subtotal := new.subtotal;
  end if;
  if new.line_number = 0 then
    select coalesce(max(line_number), 0) + 1
    into v_next_line
    from public.sale_items
    where sale_id = new.sale_id;
    new.line_number := v_next_line;
  end if;
  return new;
end;
$$;

drop trigger if exists fill_legacy_sale_item_snapshots on public.sale_items;
create trigger fill_legacy_sale_item_snapshots
  before insert on public.sale_items
  for each row execute function public.fill_legacy_sale_item_snapshots();
revoke execute on function public.fill_legacy_sale_item_snapshots() from public, anon, authenticated;

create or replace function public.record_sale(
  p_reference_number text,
  p_payment_method text,
  p_items jsonb,
  p_discount_type text,
  p_discount_value numeric,
  p_cash_received numeric
)
returns jsonb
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
  v_expected_price numeric;
  v_subtotal numeric;
  v_subtotal_amount numeric := 0;
  v_discount_type text;
  v_discount_value numeric;
  v_discount_amount numeric := 0;
  v_total numeric := 0;
  v_cash_received numeric;
  v_change_amount numeric := 0;
  v_remaining numeric;
  v_allocated numeric;
  v_batch record;
  v_sale_item_id uuid;
  v_batch_total numeric;
  v_available_batch_total numeric;
  v_product_id uuid;
  v_unit_id uuid;
  v_line_number integer;
  v_item_count integer;
  v_sale_item record;
  v_discount_remaining numeric;
  v_line_discount numeric;
  v_receipt_items jsonb;
begin
  if not public.is_authenticated_user() then
    raise exception 'Authentication required';
  end if;
  if lower(btrim(coalesce(p_payment_method, ''))) not in ('cash', 'transfer', 'qris') then
    raise exception 'Pilih metode pembayaran tunai, transfer, atau QRIS';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 then
    raise exception 'At least one sale item is required';
  end if;
  if p_discount_type is null
     or lower(btrim(p_discount_type)) not in ('none', 'amount', 'percent') then
    raise exception 'Discount type is invalid';
  end if;
  if p_discount_value is null
     or p_discount_value < 0
     or not public.is_finite_numeric(p_discount_value) then
    raise exception 'Discount must be finite and non-negative';
  end if;

  v_discount_type := lower(btrim(p_discount_type));
  v_discount_value := round(p_discount_value, 4);
  if v_discount_type = 'percent' and v_discount_value > 100 then
    raise exception 'Percentage discount cannot exceed 100 percent';
  end if;
  if v_discount_type = 'none' and v_discount_value <> 0 then
    raise exception 'Discount value must be zero when discount type is none';
  end if;
  v_item_count := jsonb_array_length(p_items);

  insert into public.sales (
    reference_number, total_amount, subtotal_amount, discount_type,
    discount_value, discount_amount, payment_method, cash_received,
    change_amount, created_by
  ) values (
    null, 0, 0, v_discount_type, v_discount_value, 0,
    lower(btrim(p_payment_method)), null, 0, auth.uid()
  )
  returning * into v_sale;

  for v_item in
    select item.value
    from jsonb_array_elements(p_items) with ordinality as item(value, ordinal)
    order by public.safe_uuid(item.value->>'product_id'), item.ordinal
  loop
    v_line_number := (v_item->>'line_number')::integer;
    if v_line_number is null or v_line_number < 1 or v_line_number > v_item_count then
      raise exception 'Sale item order is invalid';
    end if;
    begin
      v_quantity := nullif(btrim(coalesce(v_item->>'quantity', '')), '')::numeric;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Sale quantity must be numeric';
    end;
    if v_quantity is null or v_quantity <= 0
       or not public.is_finite_numeric(v_quantity)
       or v_quantity <> round(v_quantity, 6) then
      raise exception 'Sale quantity must be finite, positive, and have at most 6 decimal places';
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
    if nullif(btrim(coalesce(v_item->>'expected_selling_price', '')), '') is not null then
      begin
        v_expected_price := (v_item->>'expected_selling_price')::numeric;
      exception when invalid_text_representation or numeric_value_out_of_range then
        raise exception 'Expected price must be numeric';
      end;
      if not public.is_finite_numeric(v_expected_price)
         or v_expected_price is distinct from v_selling_price then
        raise exception 'Product price changed. Refresh the cart and try again';
      end if;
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
    v_subtotal_amount := v_subtotal_amount + v_subtotal;
    if not public.is_finite_numeric(v_subtotal)
       or not public.is_finite_numeric(v_subtotal_amount) then
      raise exception 'Sale total exceeds the valid numeric range';
    end if;

    insert into public.sale_items (
      sale_id, product_id, product_name_snapshot, quantity, selling_price,
      cost_price_snapshot, subtotal, discount_amount, net_subtotal, gross_profit,
      unit_id, transaction_quantity, unit_name_snapshot,
      conversion_factor_snapshot, selling_price_per_unit_snapshot, line_number
    ) values (
      v_sale.id, v_product.id, v_product.name, v_base_quantity, v_selling_price,
      v_product.purchase_price, v_subtotal, 0, v_subtotal,
      v_subtotal - (v_base_quantity * v_product.purchase_price),
      v_unit.id, v_quantity, v_unit.name, v_conversion, v_selling_price, v_line_number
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

  if v_discount_type = 'amount' then
    v_discount_amount := v_discount_value;
  elsif v_discount_type = 'percent' then
    v_discount_amount := round(v_subtotal_amount * v_discount_value / 100, 4);
  end if;
  if v_discount_amount > v_subtotal_amount then
    raise exception 'Discount cannot exceed subtotal';
  end if;
  v_total := v_subtotal_amount - v_discount_amount;

  if lower(btrim(p_payment_method)) = 'cash' then
    if p_cash_received is null
       or p_cash_received < 0
       or not public.is_finite_numeric(p_cash_received) then
      raise exception 'Cash received must be finite and non-negative';
    end if;
    v_cash_received := round(p_cash_received, 4);
    if v_cash_received < v_total then
      raise exception 'Cash received is less than the amount due';
    end if;
    v_change_amount := v_cash_received - v_total;
  elsif p_cash_received is not null then
    raise exception 'Cash received must be empty for transfer or QRIS';
  end if;

  v_discount_remaining := v_discount_amount;
  v_line_number := 0;
  for v_sale_item in
    select id, subtotal, quantity, cost_price_snapshot, line_number
    from public.sale_items
    where sale_id = v_sale.id
    order by line_number
    for update
  loop
    v_line_number := v_line_number + 1;
    if v_line_number = v_item_count then
      v_line_discount := v_discount_remaining;
    elsif v_subtotal_amount = 0 then
      v_line_discount := 0;
    else
      v_line_discount := least(
        round(v_discount_amount * v_sale_item.subtotal / v_subtotal_amount, 4),
        v_discount_remaining
      );
    end if;
    v_discount_remaining := v_discount_remaining - v_line_discount;

    update public.sale_items
    set discount_amount = v_line_discount,
        net_subtotal = v_sale_item.subtotal - v_line_discount,
        gross_profit = (v_sale_item.subtotal - v_line_discount)
          - (v_sale_item.quantity * v_sale_item.cost_price_snapshot)
    where id = v_sale_item.id;
  end loop;
  if v_discount_remaining <> 0 then
    raise exception 'Discount allocation failed';
  end if;

  update public.sales
  set reference_number = coalesce(
        nullif(btrim(coalesce(p_reference_number, '')), ''),
        'POS-' || pg_catalog.to_char(v_sale.created_at, 'YYYYMMDD')
          || '-' || upper(pg_catalog.substr(replace(v_sale.id::text, '-', ''), 1, 8))
      ),
      subtotal_amount = v_subtotal_amount,
      discount_type = v_discount_type,
      discount_value = v_discount_value,
      discount_amount = v_discount_amount,
      total_amount = v_total,
      payment_method = lower(btrim(p_payment_method)),
      cash_received = v_cash_received,
      change_amount = v_change_amount
  where id = v_sale.id
  returning * into v_sale;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'product_id', si.product_id,
        'product_name', si.product_name_snapshot,
        'quantity', si.transaction_quantity::text,
        'base_quantity', si.quantity::text,
        'unit_name', si.unit_name_snapshot,
        'conversion_factor', si.conversion_factor_snapshot::text,
        'unit_price', si.selling_price_per_unit_snapshot::text,
        'subtotal', si.subtotal::text,
        'discount_amount', si.discount_amount::text,
        'total', si.net_subtotal::text
      ) order by si.line_number
    ),
    '[]'::jsonb
  )
  into v_receipt_items
  from public.sale_items si
  where si.sale_id = v_sale.id;

  return jsonb_build_object(
    'sale_id', v_sale.id,
    'reference_number', v_sale.reference_number,
    'created_at', v_sale.created_at,
    'subtotal_amount', v_sale.subtotal_amount::text,
    'discount_type', v_sale.discount_type,
    'discount_value', v_sale.discount_value::text,
    'discount_amount', v_sale.discount_amount::text,
    'total_amount', v_sale.total_amount::text,
    'payment_method', v_sale.payment_method,
    'cash_received', v_sale.cash_received::text,
    'change_amount', v_sale.change_amount::text,
    'items', v_receipt_items
  );
end;
$$;

revoke execute on function public.record_sale(text, text, jsonb, text, numeric, numeric) from public, anon;
grant execute on function public.record_sale(text, text, jsonb, text, numeric, numeric) to authenticated;

commit;
