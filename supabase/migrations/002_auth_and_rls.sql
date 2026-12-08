create schema if not exists app_private;
revoke all on schema app_private from public, anon, authenticated;

create table if not exists app_private.inventory_write_context (
  transaction_id bigint not null,
  product_id uuid not null,
  actor_id uuid not null,
  operation text not null check (
    operation in ('record_purchase', 'record_sale', 'adjust_stock')
  ),
  primary key (transaction_id, product_id)
);

create table if not exists app_private.role_change_context (
  transaction_id bigint not null,
  profile_id uuid not null,
  actor_id uuid,
  operation text not null check (
    operation in ('update_user_role', 'provision_initial_owner')
  ),
  primary key (transaction_id, profile_id)
);

create table if not exists app_private.owner_role_guard (
  id smallint primary key check (id = 1),
  revision bigint not null default 0
);

insert into app_private.owner_role_guard (id)
values (1)
on conflict (id) do nothing;

alter table app_private.inventory_write_context enable row level security;
alter table app_private.role_change_context enable row level security;
alter table app_private.owner_role_guard enable row level security;
revoke all on app_private.inventory_write_context,
              app_private.role_change_context,
              app_private.owner_role_guard
from public, anon, authenticated;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  insert into public.profiles (id, full_name, role)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'full_name', ''),
    'staff'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
revoke execute on function public.handle_new_user() from public, anon, authenticated;

create or replace function public.is_owner()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select exists (
    select 1
    from public.profiles
    where id = auth.uid() and role = 'owner'
  );
$$;

create or replace function public.is_authenticated_user()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select auth.uid() is not null
    and exists (select 1 from public.profiles where id = auth.uid());
$$;

revoke execute on function public.is_owner() from public, anon;
revoke execute on function public.is_authenticated_user() from public, anon;
grant execute on function public.is_owner() to authenticated;
grant execute on function public.is_authenticated_user() to authenticated;

alter table public.profiles enable row level security;
alter table public.categories enable row level security;
alter table public.suppliers enable row level security;
alter table public.products enable row level security;
alter table public.product_batches enable row level security;
alter table public.purchases enable row level security;
alter table public.purchase_items enable row level security;
alter table public.sales enable row level security;
alter table public.sale_items enable row level security;
alter table public.sale_item_batches enable row level security;
alter table public.stock_movements enable row level security;
alter table public.store_settings enable row level security;

drop policy if exists "Profiles: self or owner select" on public.profiles;
create policy "Profiles: self or owner select" on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.is_owner());

drop policy if exists "Profiles: owner update" on public.profiles;
drop policy if exists "Profiles: owner update full name" on public.profiles;
create policy "Profiles: owner update full name" on public.profiles
  for update to authenticated
  using (public.is_owner())
  with check (public.is_owner());

revoke update on public.profiles from public, anon, authenticated;
grant update (full_name) on public.profiles to authenticated;

drop policy if exists "Categories: authenticated select" on public.categories;
create policy "Categories: authenticated select" on public.categories
  for select to authenticated using (public.is_authenticated_user());
drop policy if exists "Categories: owner manage" on public.categories;
create policy "Categories: owner manage" on public.categories
  for insert to authenticated
  with check (public.is_owner());
drop policy if exists "Categories: owner update" on public.categories;
create policy "Categories: owner update" on public.categories
  for update to authenticated
  using (public.is_owner())
  with check (public.is_owner());

drop policy if exists "Suppliers: authenticated select" on public.suppliers;
create policy "Suppliers: authenticated select" on public.suppliers
  for select to authenticated using (public.is_authenticated_user());
drop policy if exists "Suppliers: owner manage" on public.suppliers;
create policy "Suppliers: owner manage" on public.suppliers
  for insert to authenticated
  with check (public.is_owner());
drop policy if exists "Suppliers: owner update" on public.suppliers;
create policy "Suppliers: owner update" on public.suppliers
  for update to authenticated
  using (public.is_owner())
  with check (public.is_owner());

drop policy if exists "Products: authenticated select" on public.products;
create policy "Products: authenticated select" on public.products
  for select to authenticated using (public.is_authenticated_user());
drop policy if exists "Products: owner and staff write metadata" on public.products;
create policy "Products: owner and staff write metadata" on public.products
  for insert to authenticated
  with check (public.is_authenticated_user());
drop policy if exists "Products: owner and staff update metadata" on public.products;
create policy "Products: owner and staff update metadata" on public.products
  for update to authenticated
  using (public.is_authenticated_user())
  with check (public.is_authenticated_user());

drop policy if exists "Product batches: authenticated select" on public.product_batches;
create policy "Product batches: authenticated select" on public.product_batches
  for select to authenticated using (public.is_authenticated_user());
drop policy if exists "Product batches: authenticated insert" on public.product_batches;
create policy "Product batches: authenticated insert" on public.product_batches
  for insert to authenticated
  with check (public.is_authenticated_user());
drop policy if exists "Product batches: authenticated update" on public.product_batches;
create policy "Product batches: authenticated update" on public.product_batches
  for update to authenticated
  using (public.is_authenticated_user())
  with check (public.is_authenticated_user());

drop policy if exists "Purchases: owner and staff select" on public.purchases;
drop policy if exists "Purchases: owner select" on public.purchases;
create policy "Purchases: owner select" on public.purchases
  for select to authenticated using (public.is_owner());
drop policy if exists "Purchase items: owner and staff select" on public.purchase_items;
drop policy if exists "Purchase items: owner select" on public.purchase_items;
create policy "Purchase items: owner select" on public.purchase_items
  for select to authenticated using (public.is_owner());

drop policy if exists "Sales: owner and staff select" on public.sales;
drop policy if exists "Sales: owner select" on public.sales;
create policy "Sales: owner select" on public.sales
  for select to authenticated using (public.is_owner());
drop policy if exists "Sale items: owner and staff select" on public.sale_items;
drop policy if exists "Sale items: owner select" on public.sale_items;
create policy "Sale items: owner select" on public.sale_items
  for select to authenticated using (public.is_owner());
drop policy if exists "Sale item batches: owner and staff select" on public.sale_item_batches;
create policy "Sale item batches: owner and staff select" on public.sale_item_batches
  for select to authenticated using (public.is_authenticated_user());

drop policy if exists "Movements: owner and staff select" on public.stock_movements;
create policy "Movements: owner and staff select" on public.stock_movements
  for select to authenticated using (public.is_authenticated_user());

drop policy if exists "Settings: owner select" on public.store_settings;
create policy "Settings: owner select" on public.store_settings
  for select to authenticated using (public.is_owner());
drop policy if exists "Settings: owner update" on public.store_settings;
create policy "Settings: owner update" on public.store_settings
  for update to authenticated
  using (public.is_owner())
  with check (public.is_owner());

create or replace function public.prevent_profile_role_self_change()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_operation text;
begin
  if tg_op = 'DELETE' then
    if old.role = 'owner' then
      update app_private.owner_role_guard
      set revision = revision + 1
      where id = 1;

      if (select count(*) from public.profiles where role = 'owner') <= 1 then
        raise exception 'The last owner profile cannot be deleted';
      end if;
    end if;
    return old;
  end if;

  if old.role is distinct from new.role then
    update app_private.owner_role_guard
    set revision = revision + 1
    where id = 1;

    select operation
    into v_operation
    from app_private.role_change_context
    where transaction_id = pg_catalog.txid_current()
      and profile_id = old.id
      and actor_id is not distinct from auth.uid();

    if v_operation = 'update_user_role' then
      if not public.is_owner() then
        raise exception 'Only an owner can change a user role';
      end if;
    elsif v_operation = 'provision_initial_owner' then
      if exists (select 1 from public.profiles where role = 'owner') then
        raise exception 'An owner account already exists';
      end if;
    else
      raise exception 'Role changes must use an authorized role function';
    end if;

    if old.role = 'owner'
       and new.role <> 'owner'
       and (select count(*) from public.profiles where role = 'owner') <= 1 then
      raise exception 'At least one owner account must remain';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists protect_profile_role on public.profiles;
create trigger protect_profile_role
  before update of role on public.profiles
  for each row execute function public.prevent_profile_role_self_change();

drop trigger if exists protect_last_owner_delete on public.profiles;
create trigger protect_last_owner_delete
  before delete on public.profiles
  for each row execute function public.prevent_profile_role_self_change();

create or replace function public.update_product_timestamps()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists set_product_updated_at on public.products;
create trigger set_product_updated_at
  before update on public.products
  for each row execute function public.update_product_timestamps();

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
      select operation
      into v_operation
      from app_private.inventory_write_context
      where transaction_id = pg_catalog.txid_current()
        and product_id = old.id
        and actor_id = auth.uid();

      if old.stock is distinct from new.stock
         and coalesce(v_operation, '') not in ('record_purchase', 'record_sale', 'adjust_stock') then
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

drop trigger if exists protect_product_fields on public.products;
create trigger protect_product_fields
  before insert or update on public.products
  for each row execute function public.prevent_unauthorized_product_changes();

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
         and operation in ('record_purchase', 'record_sale', 'adjust_stock')
     ) then
    raise exception 'Stock can only be changed through inventory transactions';
  end if;
  return new;
end;
$$;

drop trigger if exists protect_product_stock on public.products;
create trigger protect_product_stock
  before insert or update on public.products
  for each row execute function public.prevent_manual_stock_change();

revoke insert, update, delete on public.purchases from authenticated;
revoke insert, update, delete on public.purchase_items from authenticated;
revoke insert, update, delete on public.sales from authenticated;
revoke insert, update, delete on public.sale_items from authenticated;
revoke insert, update, delete on public.sale_item_batches from authenticated;
revoke insert, update, delete on public.stock_movements from authenticated;
revoke insert, update, delete on public.product_batches from authenticated;

revoke all on public.profiles,
              public.categories,
              public.suppliers,
              public.products,
              public.product_batches,
              public.purchases,
              public.purchase_items,
              public.sales,
              public.sale_items,
              public.sale_item_batches,
              public.stock_movements,
              public.store_settings
from public, anon, authenticated;

grant select on public.profiles,
                public.categories,
                public.suppliers,
                public.products,
                public.product_batches,
                public.purchases,
                public.purchase_items,
                public.sales,
                public.sale_items,
                public.sale_item_batches,
                public.stock_movements,
                public.store_settings
to authenticated;
grant update (full_name) on public.profiles to authenticated;
grant insert, update on public.categories, public.suppliers, public.products to authenticated;
grant update on public.store_settings to authenticated;
