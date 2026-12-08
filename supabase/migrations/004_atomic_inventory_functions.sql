create or replace function public.safe_uuid(p_value text)
returns uuid
language plpgsql
immutable
set search_path = pg_catalog
as $$
begin
  if p_value is null or btrim(p_value) = '' then
    return null;
  end if;
  begin
    return p_value::uuid;
  exception when invalid_text_representation then
    return null;
  end;
end;
$$;

create or replace function public.safe_date(p_value text)
returns date
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_date date;
begin
  if p_value is null or btrim(p_value) = '' then
    return null;
  end if;
  begin
    v_date := p_value::date;
  exception
    when invalid_datetime_format or datetime_field_overflow then
    return null;
  end;
  if v_date::text in ('infinity', '-infinity') then
    return null;
  end if;
  return v_date;
end;
$$;

create or replace function public.update_store_settings(
  p_store_name text,
  p_address text,
  p_phone text,
  p_expiration_warning_days integer
)
returns public.store_settings
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_result public.store_settings;
begin
  if not public.is_owner() then
    raise exception 'Only an owner can update store settings';
  end if;
  if p_expiration_warning_days < 0 then
    raise exception 'Expiration warning days cannot be negative';
  end if;

  update public.store_settings
  set store_name = btrim(p_store_name),
      address = coalesce(p_address, ''),
      phone = coalesce(p_phone, ''),
      expiration_warning_days = p_expiration_warning_days,
      updated_at = now()
  where id = 1
  returning * into v_result;

  if v_result.id is null then
    raise exception 'Store settings row is missing';
  end if;
  return v_result;
end;
$$;

create or replace function public.update_user_role(p_user_id uuid, p_role text)
returns public.profiles
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_profile public.profiles;
begin
  if not public.is_owner() then
    raise exception 'Only an owner can change roles';
  end if;
  if p_role not in ('owner', 'staff') then
    raise exception 'Role must be owner or staff';
  end if;
  if p_user_id = auth.uid() and p_role = 'staff' then
    raise exception 'You cannot change your own owner role';
  end if;

  insert into app_private.role_change_context (
    transaction_id, profile_id, actor_id, operation
  ) values (
    pg_catalog.txid_current(), p_user_id, auth.uid(), 'update_user_role'
  )
  on conflict (transaction_id, profile_id)
  do update set actor_id = excluded.actor_id, operation = excluded.operation;

  update public.profiles
  set role = p_role::public.user_role
  where id = p_user_id
  returning * into v_profile;

  delete from app_private.role_change_context
  where transaction_id = pg_catalog.txid_current()
    and profile_id = p_user_id;

  if v_profile.id is null then
    raise exception 'User profile not found';
  end if;
  return v_profile;
end;
$$;

create or replace function public.provision_initial_owner(p_user_id uuid)
returns public.profiles
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_profile public.profiles;
begin
  if p_user_id is null then
    raise exception 'User ID is required';
  end if;

  insert into app_private.role_change_context (
    transaction_id, profile_id, actor_id, operation
  ) values (
    pg_catalog.txid_current(), p_user_id, auth.uid(), 'provision_initial_owner'
  )
  on conflict (transaction_id, profile_id)
  do update set actor_id = excluded.actor_id, operation = excluded.operation;

  update public.profiles
  set role = 'owner'
  where id = p_user_id
  returning * into v_profile;

  delete from app_private.role_change_context
  where transaction_id = pg_catalog.txid_current()
    and profile_id = p_user_id;

  if v_profile.id is null then
    raise exception 'User profile not found';
  end if;
  return v_profile;
end;
$$;

create or replace function public.adjust_stock(
  p_product_id uuid,
  p_corrected_quantity numeric,
  p_reason text,
  p_reference_id uuid default null
)
returns public.products
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_product public.products;
  v_previous numeric;
  v_batch_total numeric;
  v_delta numeric;
  v_remaining numeric;
  v_allocated numeric;
  v_batch record;
  v_adjustment_batch_id uuid;
begin
  if not public.is_authenticated_user() then
    raise exception 'Authentication required';
  end if;
  if p_corrected_quantity is null
     or not public.is_finite_numeric(p_corrected_quantity)
     or p_corrected_quantity < 0 then
    raise exception 'Corrected stock must be finite and non-negative';
  end if;
  if btrim(coalesce(p_reason, '')) = '' then
    raise exception 'Adjustment reason is required';
  end if;

  select * into v_product
  from public.products
  where id = p_product_id
  for update;

  if v_product.id is null then
    raise exception 'Product not found';
  end if;

  v_previous := v_product.stock;
  select coalesce(sum(quantity), 0)
  into v_batch_total
  from public.product_batches
  where product_id = p_product_id;

  if v_batch_total is distinct from v_previous then
    raise exception 'Product stock and batch quantities are inconsistent';
  end if;

  v_delta := p_corrected_quantity - v_previous;
  if not public.is_finite_numeric(v_delta) then
    raise exception 'Stock adjustment exceeds the valid numeric range';
  end if;

  if v_delta > 0 then
    insert into public.product_batches (
      product_id, batch_number, quantity, purchase_price,
      purchase_date, expiration_date, supplier_id
    ) values (
      p_product_id,
      'ADJ-' || replace(gen_random_uuid()::text, '-', ''),
      v_delta,
      v_product.purchase_price,
      current_date,
      null,
      v_product.supplier_id
    )
    returning id into v_adjustment_batch_id;
  elsif v_delta < 0 then
    v_remaining := abs(v_delta);
    -- Reduce earliest-expiring batches first; batches without dates are last.
    for v_batch in
      select id, quantity
      from public.product_batches
      where product_id = p_product_id and quantity > 0
      order by
        (expiration_date is null),
        expiration_date asc,
        created_at asc
      for update
    loop
      exit when v_remaining <= 0;
      v_allocated := least(v_remaining, v_batch.quantity);
      update public.product_batches
      set quantity = quantity - v_allocated
      where id = v_batch.id;
      v_remaining := v_remaining - v_allocated;
    end loop;

    if v_remaining > 0 then
      raise exception 'Adjustment would make batch quantities inconsistent';
    end if;
  end if;

  insert into app_private.inventory_write_context (
    transaction_id, product_id, actor_id, operation
  ) values (
    pg_catalog.txid_current(), p_product_id, auth.uid(), 'adjust_stock'
  )
  on conflict (transaction_id, product_id)
  do update set actor_id = excluded.actor_id, operation = excluded.operation;

  update public.products
  set stock = p_corrected_quantity
  where id = p_product_id
  returning * into v_product;

  delete from app_private.inventory_write_context
  where transaction_id = pg_catalog.txid_current()
    and product_id = p_product_id;

  insert into public.stock_movements (
    product_id, movement_type, quantity_change, previous_stock,
    new_stock, reference_id, notes, created_by
  ) values (
    p_product_id, 'adjustment', p_corrected_quantity - v_previous,
    v_previous, p_corrected_quantity, p_reference_id,
    btrim(p_reason), auth.uid()
  );

  return v_product;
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
  v_quantity numeric;
  v_cost numeric;
  v_subtotal numeric;
  v_total numeric := 0;
  v_batch_id uuid;
  v_new_stock numeric;
  v_weighted_cost numeric;
  v_batch_total numeric;
  v_batch_number text;
  v_purchase_date date;
  v_expiration_date date;
  v_purchase_date_text text;
  v_expiration_date_text text;
  v_item_supplier_id uuid;
  v_product_id uuid;
begin
  if not public.is_authenticated_user() then
    raise exception 'Authentication required';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'At least one purchase item is required';
  end if;

  insert into public.purchases (
    supplier_id, reference_number, total_amount, status, created_by
  ) values (
    p_supplier_id, nullif(btrim(coalesce(p_reference_number, '')), ''),
    0, 'completed', auth.uid()
  )
  returning * into v_purchase;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    begin
      v_quantity := nullif(btrim(coalesce(v_item->>'quantity', '')), '')::numeric;
      v_cost := nullif(btrim(coalesce(v_item->>'purchase_price', '')), '')::numeric;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Purchase quantity and cost must be numeric';
    end;

    if v_quantity is null or v_quantity <= 0 then
      raise exception 'Purchase quantity must be greater than zero';
    end if;
    if not public.is_finite_numeric(v_quantity) then
      raise exception 'Purchase quantity must be finite';
    end if;
    if v_cost is null or v_cost < 0
       or not public.is_finite_numeric(v_cost) then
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

    if v_product.id is null then
      raise exception 'Product not found';
    end if;

    select coalesce(sum(quantity), 0)
    into v_batch_total
    from public.product_batches
    where product_id = v_product.id;

    if v_batch_total is distinct from v_product.stock then
      raise exception 'Product stock and batch quantities are inconsistent';
    end if;

    v_subtotal := v_quantity * v_cost;
    v_total := v_total + v_subtotal;
    if not public.is_finite_numeric(v_subtotal)
       or not public.is_finite_numeric(v_total) then
      raise exception 'Purchase total exceeds the valid numeric range';
    end if;
    v_batch_number := nullif(btrim(coalesce(v_item->>'batch_number', '')), '');
    if v_batch_number is null then
      v_batch_number := 'PO-' || replace(v_purchase.id::text, '-', '') || '-' || substr(v_product.id::text, 1, 8);
    end if;

    v_purchase_date_text := nullif(btrim(coalesce(v_item->>'purchase_date', '')), '');
    v_purchase_date := public.safe_date(v_purchase_date_text);
    if v_purchase_date_text is not null and v_purchase_date is null then
      raise exception 'Purchase date is invalid';
    end if;
    if v_purchase_date is null then
      v_purchase_date := current_date;
    end if;
    v_expiration_date_text := nullif(btrim(coalesce(v_item->>'expiration_date', '')), '');
    v_expiration_date := public.safe_date(v_expiration_date_text);
    if v_expiration_date_text is not null and v_expiration_date is null then
      raise exception 'Expiration date is invalid';
    end if;
    v_item_supplier_id := public.safe_uuid(v_item->>'supplier_id');
    if nullif(btrim(coalesce(v_item->>'supplier_id', '')), '') is not null
       and v_item_supplier_id is null then
      raise exception 'Supplier ID is invalid';
    end if;
    if v_item_supplier_id is null then
      v_item_supplier_id := p_supplier_id;
    end if;

    insert into public.product_batches (
      product_id, batch_number, quantity, purchase_price,
      purchase_date, expiration_date, supplier_id
    ) values (
      v_product.id,
      v_batch_number,
      v_quantity,
      v_cost,
      v_purchase_date,
      v_expiration_date,
      v_item_supplier_id
    )
    returning id into v_batch_id;

    insert into public.purchase_items (
      purchase_id, product_id, quantity, purchase_price, subtotal, batch_id
    ) values (
      v_purchase.id, v_product.id, v_quantity, v_cost, v_subtotal, v_batch_id
    );

    v_weighted_cost := (
      (v_product.stock * v_product.purchase_price) + (v_quantity * v_cost)
    ) / nullif(v_product.stock + v_quantity, 0);
    v_new_stock := v_product.stock + v_quantity;

    if not public.is_finite_numeric(v_subtotal)
       or not public.is_finite_numeric(v_new_stock)
       or not public.is_finite_numeric(coalesce(v_weighted_cost, v_cost)) then
      raise exception 'Purchase calculation exceeds valid numeric range';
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
        purchase_price = coalesce(v_weighted_cost, v_cost)
    where id = v_product.id
    returning * into v_product;

    delete from app_private.inventory_write_context
    where transaction_id = pg_catalog.txid_current()
      and product_id = v_product.id;

    insert into public.stock_movements (
      product_id, movement_type, quantity_change, previous_stock,
      new_stock, reference_id, notes, created_by
    ) values (
      v_product.id, 'stock_in', v_quantity, v_product.stock - v_quantity,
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
  v_quantity numeric;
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
begin
  if not public.is_authenticated_user() then
    raise exception 'Authentication required';
  end if;
  if btrim(coalesce(p_payment_method, '')) = '' then
    raise exception 'Payment method is required';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'At least one sale item is required';
  end if;

  insert into public.sales (
    reference_number, total_amount, payment_method, created_by
  ) values (
    nullif(btrim(coalesce(p_reference_number, '')), ''),
    0, btrim(p_payment_method), auth.uid()
  )
  returning * into v_sale;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    begin
      v_quantity := nullif(btrim(coalesce(v_item->>'quantity', '')), '')::numeric;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Sale quantity must be numeric';
    end;

    if v_quantity is null or v_quantity <= 0 then
      raise exception 'Sale quantity must be greater than zero';
    end if;
    if not public.is_finite_numeric(v_quantity) then
      raise exception 'Sale quantity must be finite';
    end if;

    v_product_id := public.safe_uuid(v_item->>'product_id');
    if v_product_id is null then
      raise exception 'Valid product ID is required';
    end if;

    select * into v_product
    from public.products
    where id = v_product_id
    for update;

    if v_product.id is null then
      raise exception 'Product not found';
    end if;
    if not v_product.is_active then
      raise exception 'Product is not active';
    end if;
    if v_quantity > v_product.stock then
      raise exception 'Sale quantity exceeds available stock';
    end if;

    select coalesce(sum(quantity), 0)
    into v_batch_total
    from public.product_batches
    where product_id = v_product.id;

    if v_batch_total is distinct from v_product.stock then
      raise exception 'Product stock and batch quantities are inconsistent';
    end if;
    if v_quantity > v_batch_total then
      raise exception 'Sale quantity exceeds available batch stock';
    end if;

    select coalesce(sum(quantity), 0)
    into v_available_batch_total
    from public.product_batches
    where product_id = v_product.id
      and quantity > 0
      and (expiration_date is null or expiration_date >= current_date);

    if v_quantity > v_available_batch_total then
      raise exception 'Sale quantity exceeds unexpired batch stock';
    end if;

    v_selling_price := v_product.selling_price;

    v_subtotal := v_quantity * v_selling_price;
    v_total := v_total + v_subtotal;
    if not public.is_finite_numeric(v_subtotal)
       or not public.is_finite_numeric(v_total) then
      raise exception 'Sale total exceeds the valid numeric range';
    end if;

    insert into public.sale_items (
      sale_id, product_id, quantity, selling_price,
      cost_price_snapshot, subtotal, gross_profit
    ) values (
      v_sale.id, v_product.id, v_quantity, v_selling_price,
      v_product.purchase_price, v_subtotal,
      v_subtotal - (v_quantity * v_product.purchase_price)
    )
    returning id into v_sale_item_id;

    v_remaining := v_quantity;
    for v_batch in
      select id, quantity
      from public.product_batches
      where product_id = v_product.id and quantity > 0
        and (expiration_date is null or expiration_date >= current_date)
      order by
        (expiration_date is null),
        expiration_date asc,
        created_at asc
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
    set stock = stock - v_quantity
    where id = v_product.id
    returning * into v_product;

    delete from app_private.inventory_write_context
    where transaction_id = pg_catalog.txid_current()
      and product_id = v_product.id;

    insert into public.stock_movements (
      product_id, movement_type, quantity_change, previous_stock,
      new_stock, reference_id, notes, created_by
    ) values (
      v_product.id, 'stock_out', -v_quantity, v_product.stock + v_quantity,
      v_product.stock, v_sale.id, 'Penjualan barang', auth.uid()
    );
  end loop;

  update public.sales
  set total_amount = v_total
  where id = v_sale.id
  returning * into v_sale;

  return v_sale;
end;
$$;

revoke execute on function public.update_store_settings(text, text, text, integer) from public;
revoke execute on function public.update_user_role(uuid, text) from public;
revoke execute on function public.provision_initial_owner(uuid) from public;
revoke execute on function public.adjust_stock(uuid, numeric, text, uuid) from public;
revoke execute on function public.record_purchase(uuid, text, jsonb) from public;
revoke execute on function public.record_sale(text, text, jsonb) from public;

grant execute on function public.update_store_settings(text, text, text, integer) to authenticated;
grant execute on function public.update_user_role(uuid, text) to authenticated;
grant execute on function public.adjust_stock(uuid, numeric, text, uuid) to authenticated;
grant execute on function public.record_purchase(uuid, text, jsonb) to authenticated;
grant execute on function public.record_sale(text, text, jsonb) to authenticated;
grant execute on function public.provision_initial_owner(uuid) to service_role;
