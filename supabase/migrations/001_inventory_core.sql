create extension if not exists pgcrypto;

do $$ begin
  create type public.user_role as enum ('owner', 'staff');
exception
  when duplicate_object then null;
end;
$$;

do $$ begin
  create type public.stock_movement_type as enum (
    'stock_in', 'stock_out', 'adjustment', 'damaged', 'expired'
  );
exception
  when duplicate_object then null;
end;
$$;

do $$ begin
  create type public.purchase_status as enum ('draft', 'completed', 'cancelled');
exception
  when duplicate_object then null;
end;
$$;

create or replace function public.is_finite_numeric(p_value numeric)
returns boolean
language sql
immutable
strict
set search_path = pg_catalog
as $$
  select p_value::text not in ('NaN', 'Infinity', '-Infinity');
$$;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  role public.user_role not null default 'staff',
  created_at timestamptz not null default now()
);

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text not null default '',
  created_at timestamptz not null default now(),
  constraint categories_name_nonempty check (btrim(name) <> '')
);

create table if not exists public.suppliers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  contact_person text not null default '',
  phone text not null default '',
  address text not null default '',
  notes text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint suppliers_name_nonempty check (btrim(name) <> '')
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  barcode text unique,
  category_id uuid references public.categories(id),
  supplier_id uuid references public.suppliers(id),
  unit text not null default 'pcs',
  purchase_price numeric(15,4) not null default 0
    constraint products_purchase_price_valid check (purchase_price >= 0 and public.is_finite_numeric(purchase_price)),
  selling_price numeric(15,4) not null default 0
    constraint products_selling_price_valid check (selling_price >= 0 and public.is_finite_numeric(selling_price)),
  stock numeric(15,4) not null default 0
    constraint products_stock_valid check (stock >= 0 and public.is_finite_numeric(stock)),
  minimum_stock numeric(15,4) not null default 0
    constraint products_minimum_stock_valid check (minimum_stock >= 0 and public.is_finite_numeric(minimum_stock)),
  description text not null default '',
  image_path text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint products_name_nonempty check (btrim(name) <> ''),
  constraint products_unit_nonempty check (btrim(unit) <> '')
);

create table if not exists public.product_batches (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id),
  batch_number text not null,
  quantity numeric(15,4) not null default 0
    constraint product_batches_quantity_valid check (quantity >= 0 and public.is_finite_numeric(quantity)),
  purchase_price numeric(15,4) not null
    constraint product_batches_purchase_price_valid check (purchase_price >= 0 and public.is_finite_numeric(purchase_price)),
  purchase_date date not null default current_date,
  expiration_date date,
  supplier_id uuid references public.suppliers(id),
  created_at timestamptz not null default now(),
  constraint product_batches_number_nonempty check (btrim(batch_number) <> '')
);

create table if not exists public.purchases (
  id uuid primary key default gen_random_uuid(),
  supplier_id uuid references public.suppliers(id),
  reference_number text,
  total_amount numeric(15,4) not null default 0
    constraint purchases_total_valid check (total_amount >= 0 and public.is_finite_numeric(total_amount)),
  status public.purchase_status not null default 'completed',
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.purchase_items (
  id uuid primary key default gen_random_uuid(),
  purchase_id uuid not null references public.purchases(id) on delete restrict,
  product_id uuid not null references public.products(id),
  quantity numeric(15,4) not null
    constraint purchase_items_quantity_valid check (quantity > 0 and public.is_finite_numeric(quantity)),
  purchase_price numeric(15,4) not null
    constraint purchase_items_price_valid check (purchase_price >= 0 and public.is_finite_numeric(purchase_price)),
  subtotal numeric(15,4) not null
    constraint purchase_items_subtotal_valid check (subtotal >= 0 and public.is_finite_numeric(subtotal)),
  batch_id uuid references public.product_batches(id)
);

create table if not exists public.sales (
  id uuid primary key default gen_random_uuid(),
  reference_number text,
  total_amount numeric(15,4) not null default 0
    constraint sales_total_valid check (total_amount >= 0 and public.is_finite_numeric(total_amount)),
  payment_method text not null,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  constraint sales_payment_method_nonempty check (btrim(payment_method) <> '')
);

create table if not exists public.sale_items (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id) on delete restrict,
  product_id uuid not null references public.products(id),
  quantity numeric(15,4) not null
    constraint sale_items_quantity_valid check (quantity > 0 and public.is_finite_numeric(quantity)),
  selling_price numeric(15,4) not null
    constraint sale_items_selling_price_valid check (selling_price >= 0 and public.is_finite_numeric(selling_price)),
  cost_price_snapshot numeric(15,4) not null
    constraint sale_items_cost_valid check (cost_price_snapshot >= 0 and public.is_finite_numeric(cost_price_snapshot)),
  subtotal numeric(15,4) not null
    constraint sale_items_subtotal_valid check (subtotal >= 0 and public.is_finite_numeric(subtotal)),
  gross_profit numeric(15,4) not null
    constraint sale_items_profit_finite check (public.is_finite_numeric(gross_profit))
);

create table if not exists public.sale_item_batches (
  id uuid primary key default gen_random_uuid(),
  sale_item_id uuid not null references public.sale_items(id) on delete cascade,
  batch_id uuid not null references public.product_batches(id),
  quantity numeric(15,4) not null
    constraint sale_item_batches_quantity_valid check (quantity > 0 and public.is_finite_numeric(quantity))
);

create table if not exists public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id),
  movement_type public.stock_movement_type not null,
  quantity_change numeric(15,4) not null
    constraint stock_movements_change_finite check (public.is_finite_numeric(quantity_change)),
  previous_stock numeric(15,4) not null
    constraint stock_movements_previous_valid check (previous_stock >= 0 and public.is_finite_numeric(previous_stock)),
  new_stock numeric(15,4) not null
    constraint stock_movements_new_valid check (new_stock >= 0 and public.is_finite_numeric(new_stock)),
  reference_id uuid,
  notes text not null default '',
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.store_settings (
  id smallint primary key default 1 constraint store_settings_singleton check (id = 1),
  store_name text not null default 'Toko Ujang',
  address text not null default '',
  phone text not null default '',
  expiration_warning_days integer not null default 30
    constraint store_settings_warning_valid check (expiration_warning_days >= 0),
  updated_at timestamptz not null default now()
);

insert into public.store_settings (id, store_name)
values (1, 'Toko Ujang')
on conflict (id) do nothing;

create index if not exists categories_name_idx on public.categories (name);
create index if not exists suppliers_active_idx on public.suppliers (is_active);
create index if not exists products_category_idx on public.products (category_id);
create index if not exists products_supplier_idx on public.products (supplier_id);
create index if not exists products_barcode_idx on public.products (barcode);
create index if not exists products_active_idx on public.products (is_active);
create index if not exists product_batches_product_idx on public.product_batches (product_id);
create index if not exists product_batches_expiration_idx on public.product_batches (expiration_date);
create index if not exists purchases_supplier_idx on public.purchases (supplier_id);
create index if not exists purchases_created_at_idx on public.purchases (created_at);
create index if not exists purchase_items_purchase_idx on public.purchase_items (purchase_id);
create index if not exists purchase_items_product_idx on public.purchase_items (product_id);
create index if not exists sales_created_at_idx on public.sales (created_at);
create index if not exists sales_created_by_idx on public.sales (created_by);
create index if not exists sale_items_sale_idx on public.sale_items (sale_id);
create index if not exists sale_items_product_idx on public.sale_items (product_id);
create index if not exists stock_movements_product_idx on public.stock_movements (product_id);
create index if not exists stock_movements_created_at_idx on public.stock_movements (created_at);
create index if not exists stock_movements_created_by_idx on public.stock_movements (created_by);
