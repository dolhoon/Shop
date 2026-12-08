begin;

alter table public.store_settings
  add column if not exists receipt_header text not null default '',
  add column if not exists receipt_show_address boolean not null default true,
  add column if not exists receipt_show_phone boolean not null default true,
  add column if not exists receipt_paper_size text not null default '80mm',
  add column if not exists receipt_payment_info text not null default '',
  add column if not exists store_logo_path text,
  add column if not exists default_minimum_stock numeric(18,6) not null default 0,
  add column if not exists low_stock_alert_enabled boolean not null default true,
  add column if not exists expiration_alert_enabled boolean not null default true,
  add column if not exists price_shortcuts numeric(15,4)[] not null
    default array[250, 500, 1000, 5000]::numeric(15,4)[];

alter table public.store_settings
  drop constraint if exists store_settings_receipt_paper_size_valid,
  add constraint store_settings_receipt_paper_size_valid
    check (receipt_paper_size in ('58mm', '80mm', 'a4')),
  drop constraint if exists store_settings_default_minimum_stock_valid,
  add constraint store_settings_default_minimum_stock_valid
    check (default_minimum_stock >= 0 and public.is_finite_numeric(default_minimum_stock)),
  drop constraint if exists store_settings_logo_path_valid,
  add constraint store_settings_logo_path_valid
    check (
      store_logo_path is null
      or store_logo_path ~ '^store-logo/[0-9a-f-]+\.(jpg|png|webp)$'
    ),
  drop constraint if exists store_settings_price_shortcuts_count_valid,
  add constraint store_settings_price_shortcuts_count_valid
    check (cardinality(price_shortcuts) between 1 and 8);

create or replace function public.get_store_preferences()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_result jsonb;
begin
  if not public.is_owner() then
    raise exception 'Only an owner can view store preferences';
  end if;

  select jsonb_build_object(
    'store_name', store_name,
    'address', address,
    'phone', phone,
    'receipt_header', receipt_header,
    'receipt_footer', receipt_footer,
    'receipt_show_address', receipt_show_address,
    'receipt_show_phone', receipt_show_phone,
    'receipt_paper_size', receipt_paper_size,
    'receipt_payment_info', receipt_payment_info,
    'store_logo_path', store_logo_path,
    'expiration_warning_days', expiration_warning_days,
    'default_minimum_stock', default_minimum_stock::text,
    'low_stock_alert_enabled', low_stock_alert_enabled,
    'expiration_alert_enabled', expiration_alert_enabled,
    'price_shortcuts', to_jsonb(price_shortcuts),
    'timezone', 'Asia/Jakarta'
  )
  into v_result
  from public.store_settings
  where id = 1;

  if v_result is null then
    raise exception 'Store settings row is missing';
  end if;
  return v_result;
end;
$$;

create or replace function public.get_receipt_preferences()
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

  select jsonb_build_object(
    'store_name', store_name,
    'address', address,
    'phone', phone,
    'receipt_header', receipt_header,
    'receipt_footer', receipt_footer,
    'receipt_show_address', receipt_show_address,
    'receipt_show_phone', receipt_show_phone,
    'receipt_paper_size', receipt_paper_size,
    'receipt_payment_info', receipt_payment_info,
    'store_logo_path', store_logo_path
  )
  into v_result
  from public.store_settings
  where id = 1;

  if v_result is null then
    raise exception 'Store settings row is missing';
  end if;
  return v_result;
end;
$$;

create or replace function public.get_operational_preferences()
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

  select jsonb_build_object(
    'expiration_warning_days', expiration_warning_days,
    'low_stock_alert_enabled', low_stock_alert_enabled,
    'expiration_alert_enabled', expiration_alert_enabled
  )
  into v_result
  from public.store_settings
  where id = 1;

  if v_result is null then
    raise exception 'Store settings row is missing';
  end if;
  return v_result;
end;
$$;

create or replace function public.update_store_preferences(p_preferences jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_store_name text;
  v_address text;
  v_phone text;
  v_receipt_header text;
  v_receipt_footer text;
  v_receipt_show_address boolean;
  v_receipt_show_phone boolean;
  v_receipt_paper_size text;
  v_receipt_payment_info text;
  v_store_logo_path text;
  v_expiration_warning_days integer;
  v_default_minimum_stock numeric(18,6);
  v_low_stock_alert_enabled boolean;
  v_expiration_alert_enabled boolean;
  v_price_shortcuts numeric(15,4)[] := array[]::numeric(15,4)[];
  v_item text;
  v_shortcut numeric;
  v_result jsonb;
begin
  if not public.is_owner() then
    raise exception 'Only an owner can update store preferences';
  end if;
  if p_preferences is null or jsonb_typeof(p_preferences) is distinct from 'object' then
    raise exception 'Store preferences must be an object';
  end if;

  v_store_name := btrim(coalesce(p_preferences->>'store_name', ''));
  v_address := coalesce(p_preferences->>'address', '');
  v_phone := coalesce(p_preferences->>'phone', '');
  v_receipt_header := coalesce(p_preferences->>'receipt_header', '');
  v_receipt_footer := coalesce(p_preferences->>'receipt_footer', '');
  v_receipt_payment_info := coalesce(p_preferences->>'receipt_payment_info', '');
  v_store_logo_path := nullif(btrim(coalesce(p_preferences->>'store_logo_path', '')), '');

  if v_store_name = '' or char_length(v_store_name) > 160
     or char_length(v_address) > 1000
     or char_length(v_phone) > 40
     or char_length(v_receipt_header) > 500
     or char_length(v_receipt_footer) > 500
     or char_length(v_receipt_payment_info) > 500 then
    raise exception 'Store information exceeds the allowed length or is incomplete';
  end if;

  if jsonb_typeof(p_preferences->'receipt_show_address') is distinct from 'boolean'
     or jsonb_typeof(p_preferences->'receipt_show_phone') is distinct from 'boolean'
     or jsonb_typeof(p_preferences->'low_stock_alert_enabled') is distinct from 'boolean'
     or jsonb_typeof(p_preferences->'expiration_alert_enabled') is distinct from 'boolean' then
    raise exception 'Receipt and alert options must be true or false';
  end if;
  v_receipt_show_address := (p_preferences->>'receipt_show_address')::boolean;
  v_receipt_show_phone := (p_preferences->>'receipt_show_phone')::boolean;
  v_low_stock_alert_enabled := (p_preferences->>'low_stock_alert_enabled')::boolean;
  v_expiration_alert_enabled := (p_preferences->>'expiration_alert_enabled')::boolean;

  v_receipt_paper_size := p_preferences->>'receipt_paper_size';
  if v_receipt_paper_size is null or v_receipt_paper_size not in ('58mm', '80mm', 'a4') then
    raise exception 'Receipt paper size is invalid';
  end if;
  if v_store_logo_path is not null
     and v_store_logo_path !~ '^store-logo/[0-9a-f-]+\.(jpg|png|webp)$' then
    raise exception 'Store logo path is invalid';
  end if;

  if coalesce(p_preferences->>'expiration_warning_days', '') !~ '^[0-9]{1,4}$' then
    raise exception 'Expiration warning days must be a whole number';
  end if;
  v_expiration_warning_days := (p_preferences->>'expiration_warning_days')::integer;
  if v_expiration_warning_days > 3650 then
    raise exception 'Expiration warning days cannot exceed 3650';
  end if;

  if coalesce(p_preferences->>'default_minimum_stock', '') !~ '^[0-9]+(\.[0-9]{1,6})?$'
     or length(split_part(coalesce(p_preferences->>'default_minimum_stock', ''), '.', 1)) > 12 then
    raise exception 'Default minimum stock must be a non-negative number';
  end if;
  v_default_minimum_stock := (p_preferences->>'default_minimum_stock')::numeric;
  if not public.is_finite_numeric(v_default_minimum_stock) then
    raise exception 'Default minimum stock must be finite';
  end if;

  if jsonb_typeof(p_preferences->'price_shortcuts') is distinct from 'array' then
    raise exception 'Price shortcuts must be a list';
  end if;
  if jsonb_array_length(p_preferences->'price_shortcuts') not between 1 and 8 then
    raise exception 'Provide between one and eight price shortcuts';
  end if;
  for v_item in
    select value from jsonb_array_elements_text(p_preferences->'price_shortcuts')
  loop
    if v_item !~ '^[0-9]+(\.[0-9]{1,4})?$' then
      raise exception 'Price shortcuts must be positive values with at most four decimals';
    end if;
    v_shortcut := v_item::numeric;
    if not public.is_finite_numeric(v_shortcut)
       or v_shortcut <= 0
       or v_shortcut > 1000000000 then
      raise exception 'Price shortcuts must be greater than zero and at most one billion';
    end if;
    v_price_shortcuts := array_append(v_price_shortcuts, v_shortcut::numeric(15,4));
  end loop;

  update public.store_settings
  set store_name = v_store_name,
      address = v_address,
      phone = v_phone,
      receipt_header = v_receipt_header,
      receipt_footer = v_receipt_footer,
      receipt_show_address = v_receipt_show_address,
      receipt_show_phone = v_receipt_show_phone,
      receipt_paper_size = v_receipt_paper_size,
      receipt_payment_info = v_receipt_payment_info,
      store_logo_path = v_store_logo_path,
      expiration_warning_days = v_expiration_warning_days,
      default_minimum_stock = v_default_minimum_stock,
      low_stock_alert_enabled = v_low_stock_alert_enabled,
      expiration_alert_enabled = v_expiration_alert_enabled,
      price_shortcuts = v_price_shortcuts,
      updated_at = clock_timestamp()
  where id = 1;

  if not found then
    raise exception 'Store settings row is missing';
  end if;

  select jsonb_build_object(
    'store_name', store_name,
    'address', address,
    'phone', phone,
    'receipt_header', receipt_header,
    'receipt_footer', receipt_footer,
    'receipt_show_address', receipt_show_address,
    'receipt_show_phone', receipt_show_phone,
    'receipt_paper_size', receipt_paper_size,
    'receipt_payment_info', receipt_payment_info,
    'store_logo_path', store_logo_path,
    'expiration_warning_days', expiration_warning_days,
    'default_minimum_stock', default_minimum_stock::text,
    'low_stock_alert_enabled', low_stock_alert_enabled,
    'expiration_alert_enabled', expiration_alert_enabled,
    'price_shortcuts', to_jsonb(price_shortcuts),
    'timezone', 'Asia/Jakarta'
  )
  into v_result
  from public.store_settings
  where id = 1;
  return v_result;
end;
$$;

revoke update on public.store_settings from public, anon, authenticated;
revoke execute on function public.get_store_preferences() from public, anon;
revoke execute on function public.get_receipt_preferences() from public, anon;
revoke execute on function public.get_operational_preferences() from public, anon;
revoke execute on function public.update_store_preferences(jsonb) from public, anon;
grant execute on function public.get_store_preferences() to authenticated;
grant execute on function public.get_receipt_preferences() to authenticated;
grant execute on function public.get_operational_preferences() to authenticated;
grant execute on function public.update_store_preferences(jsonb) to authenticated;

drop policy if exists "Store logo: owner insert" on storage.objects;
create policy "Store logo: owner insert"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'product-images'
    and (storage.foldername(name))[1] = 'store-logo'
    and public.is_owner()
  );

drop policy if exists "Store logo: owner update" on storage.objects;
create policy "Store logo: owner update"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'product-images'
    and (storage.foldername(name))[1] = 'store-logo'
    and public.is_owner()
  )
  with check (
    bucket_id = 'product-images'
    and (storage.foldername(name))[1] = 'store-logo'
    and public.is_owner()
  );

drop policy if exists "Store logo: owner delete" on storage.objects;
create policy "Store logo: owner delete"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'product-images'
    and (storage.foldername(name))[1] = 'store-logo'
    and public.is_owner()
  );

commit;
