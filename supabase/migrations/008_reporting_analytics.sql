begin;

revoke select on public.product_batches from public, anon, authenticated;
grant select (
  id, product_id, batch_number, quantity, purchase_date,
  expiration_date, supplier_id, created_at
) on public.product_batches to authenticated;

create index if not exists product_batches_active_expiration_idx
  on public.product_batches (expiration_date, product_id)
  where quantity > 0;
create index if not exists sales_payment_created_at_idx
  on public.sales (payment_method, created_at desc);

create or replace function public.get_staff_operational_dashboard()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_today date;
  v_warning_days integer;
  v_result jsonb;
begin
  if not public.is_authenticated_user() then
    raise exception 'Authentication required';
  end if;

  v_today := (clock_timestamp() at time zone 'Asia/Jakarta')::date;
  select expiration_warning_days
  into v_warning_days
  from public.store_settings
  where id = 1;
  v_warning_days := coalesce(v_warning_days, 30);

  select jsonb_build_object(
    'as_of', v_today::text,
    'active_products', (
      select count(*) from public.products p where p.is_active
    ),
    'low_stock_count', (
      select count(*)
      from public.products p
      where p.is_active and p.stock > 0
        and p.minimum_stock > 0 and p.stock <= p.minimum_stock
    ),
    'out_of_stock_count', (
      select count(*)
      from public.products p
      where p.is_active and p.stock = 0
    ),
    'stock_movement_mismatch_count', (
      select count(*)
      from (
        select p.id, p.stock, coalesce(sum(m.quantity_change), 0) as movement_stock
        from public.products p
        left join public.stock_movements m on m.product_id = p.id
        where p.is_active
        group by p.id, p.stock
      ) movement_check
      where movement_check.stock is distinct from movement_check.movement_stock
    ),
    'expired_batch_count', (
      select count(*)
      from public.product_batches b
      join public.products p on p.id = b.product_id
      where p.is_active and b.quantity > 0
        and b.expiration_date < v_today
    ),
    'expiring_batch_count', (
      select count(*)
      from public.product_batches b
      join public.products p on p.id = b.product_id
      where p.is_active and b.quantity > 0
        and b.expiration_date >= v_today
        and b.expiration_date <= v_today + v_warning_days
    ),
    'low_stock', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', low.name,
        'stock', low.stock::text,
        'unit', low.unit,
        'minimum_stock', low.minimum_stock::text
      ) order by low.stock, low.name)
      from (
        select p.name, p.stock, p.unit, p.minimum_stock
        from public.products p
        where p.is_active and p.stock > 0
          and p.minimum_stock > 0 and p.stock <= p.minimum_stock
        order by p.stock, p.name
        limit 10
      ) low
    ), '[]'::jsonb),
    'expiration_alerts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_name', alert.product_name,
        'batch_number', alert.batch_number,
        'quantity', alert.quantity::text,
        'unit', alert.unit,
        'expiration_date', alert.expiration_date::text,
        'status', case when alert.expiration_date < v_today then 'expired' else 'soon' end
      ) order by alert.expiration_date, alert.product_name)
      from (
        select p.name as product_name, b.batch_number, b.quantity,
          p.unit, b.expiration_date
        from public.product_batches b
        join public.products p on p.id = b.product_id
        where p.is_active and b.quantity > 0
          and b.expiration_date is not null
          and b.expiration_date <= v_today + v_warning_days
        order by b.expiration_date, p.name
        limit 10
      ) alert
    ), '[]'::jsonb)
  )
  into v_result;

  return v_result;
end;
$$;

create or replace function public.get_owner_dashboard()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_today date;
  v_week_start date;
  v_month_start date;
  v_sales_start date;
  v_previous_month_start date;
  v_previous_month_end date;
  v_previous_week_start date;
  v_previous_week_end date;
  v_result jsonb;
begin
  if not public.is_owner() then
    raise exception 'Only an owner can view financial analytics';
  end if;

  v_today := (clock_timestamp() at time zone 'Asia/Jakarta')::date;
  v_week_start := date_trunc('week', v_today::timestamp)::date;
  v_month_start := date_trunc('month', v_today::timestamp)::date;
  v_previous_month_start := (v_month_start - interval '1 month')::date;
  v_sales_start := least(v_previous_month_start, v_week_start - 7, v_today - 13);
  v_previous_month_end := least(
    v_month_start,
    v_previous_month_start + (v_today - v_month_start) + 1
  );
  v_previous_week_start := v_week_start - 7;
  v_previous_week_end := v_previous_week_start + (v_today - v_week_start) + 1;

  with sale_facts as (
    select
      (s.created_at at time zone 'Asia/Jakarta')::date as local_date,
      s.total_amount,
      coalesce(sum(si.net_subtotal - (si.quantity * si.cost_price_snapshot)), 0) as gross_profit
    from public.sales s
    left join public.sale_items si on si.sale_id = s.id
    where s.created_at >= (v_sales_start::timestamp at time zone 'Asia/Jakarta')
      and s.created_at < ((v_today + 1)::timestamp at time zone 'Asia/Jakarta')
    group by s.id, s.created_at, s.total_amount
  ),
  rollup as (
    select
      coalesce(sum(total_amount) filter (where local_date = v_today), 0) as today_revenue,
      count(*) filter (where local_date = v_today) as today_count,
      coalesce(sum(gross_profit) filter (where local_date = v_today), 0) as today_profit,
      coalesce(sum(total_amount) filter (where local_date = v_today - 1), 0) as previous_day_revenue,
      count(*) filter (where local_date = v_today - 1) as previous_day_count,
      coalesce(sum(gross_profit) filter (where local_date = v_today - 1), 0) as previous_day_profit,
      coalesce(sum(total_amount) filter (where local_date between v_week_start and v_today), 0) as week_revenue,
      count(*) filter (where local_date between v_week_start and v_today) as week_count,
      coalesce(sum(gross_profit) filter (where local_date between v_week_start and v_today), 0) as week_profit,
      coalesce(sum(total_amount) filter (where local_date >= v_previous_week_start and local_date < v_previous_week_end), 0) as previous_week_revenue,
      count(*) filter (where local_date >= v_previous_week_start and local_date < v_previous_week_end) as previous_week_count,
      coalesce(sum(gross_profit) filter (where local_date >= v_previous_week_start and local_date < v_previous_week_end), 0) as previous_week_profit,
      coalesce(sum(total_amount) filter (where local_date between v_month_start and v_today), 0) as month_revenue,
      count(*) filter (where local_date between v_month_start and v_today) as month_count,
      coalesce(sum(gross_profit) filter (where local_date between v_month_start and v_today), 0) as month_profit,
      coalesce(sum(total_amount) filter (where local_date >= v_previous_month_start and local_date < v_previous_month_end), 0) as previous_month_revenue,
      count(*) filter (where local_date >= v_previous_month_start and local_date < v_previous_month_end) as previous_month_count,
      coalesce(sum(gross_profit) filter (where local_date >= v_previous_month_start and local_date < v_previous_month_end), 0) as previous_month_profit
    from sale_facts
  ),
  daily as (
    select local_date, sum(total_amount) as revenue, sum(gross_profit) as gross_profit, count(*) as transaction_count
    from sale_facts
    group by local_date
  ),
  trend as (
    select coalesce(jsonb_agg(jsonb_build_object(
      'date', calendar.day::date::text,
      'revenue', coalesce(daily.revenue, 0)::text,
      'gross_profit', coalesce(daily.gross_profit, 0)::text,
      'transaction_count', coalesce(daily.transaction_count, 0)
    ) order by calendar.day), '[]'::jsonb) as trend_rows
    from generate_series(
      (v_today - 13)::timestamp,
      v_today::timestamp,
      interval '1 day'
    ) calendar(day)
    left join daily on daily.local_date = calendar.day::date
  )
  select jsonb_build_object(
    'as_of', v_today::text,
    'timezone', 'Asia/Jakarta',
    'periods', jsonb_build_object(
      'today', jsonb_build_object(
        'revenue', r.today_revenue::text,
        'transaction_count', r.today_count,
        'average_transaction', coalesce(r.today_revenue / nullif(r.today_count, 0), 0)::text,
        'gross_profit', r.today_profit::text,
        'previous_revenue', r.previous_day_revenue::text,
        'previous_transaction_count', r.previous_day_count,
        'previous_gross_profit', r.previous_day_profit::text,
        'revenue_change_percent', case when r.previous_day_revenue = 0 then null
          else round((r.today_revenue - r.previous_day_revenue) / r.previous_day_revenue * 100, 2)::text end
      ),
      'week', jsonb_build_object(
        'revenue', r.week_revenue::text,
        'transaction_count', r.week_count,
        'average_transaction', coalesce(r.week_revenue / nullif(r.week_count, 0), 0)::text,
        'gross_profit', r.week_profit::text,
        'previous_revenue', r.previous_week_revenue::text,
        'previous_transaction_count', r.previous_week_count,
        'previous_gross_profit', r.previous_week_profit::text,
        'revenue_change_percent', case when r.previous_week_revenue = 0 then null
          else round((r.week_revenue - r.previous_week_revenue) / r.previous_week_revenue * 100, 2)::text end
      ),
      'month', jsonb_build_object(
        'revenue', r.month_revenue::text,
        'transaction_count', r.month_count,
        'average_transaction', coalesce(r.month_revenue / nullif(r.month_count, 0), 0)::text,
        'gross_profit', r.month_profit::text,
        'previous_revenue', r.previous_month_revenue::text,
        'previous_transaction_count', r.previous_month_count,
        'previous_gross_profit', r.previous_month_profit::text,
        'revenue_change_percent', case when r.previous_month_revenue = 0 then null
          else round((r.month_revenue - r.previous_month_revenue) / r.previous_month_revenue * 100, 2)::text end
      )
    ),
    'trend', trend.trend_rows
  )
  into v_result
  from rollup r cross join trend;

  return v_result;
end;
$$;

create or replace function public.get_owner_product_analytics(
  p_from date,
  p_to date,
  p_page integer,
  p_page_size integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_page integer;
  v_page_size integer;
  v_result jsonb;
begin
  if not public.is_owner() then
    raise exception 'Only an owner can view product analytics';
  end if;
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'A valid report date range is required';
  end if;
  v_page := least(greatest(coalesce(p_page, 1), 1), 1000000);
  v_page_size := least(greatest(coalesce(p_page_size, 100), 1), 500);

  with sold as (
    select
      si.product_id,
      sum(si.quantity) as quantity_sold,
      sum(si.net_subtotal) as revenue,
      sum(si.net_subtotal - (si.quantity * si.cost_price_snapshot)) as gross_profit,
      count(distinct s.id) as transaction_count
    from public.sales s
    join public.sale_items si on si.sale_id = s.id
    where s.created_at >= (p_from::timestamp at time zone 'Asia/Jakarta')
      and s.created_at < ((p_to + 1)::timestamp at time zone 'Asia/Jakarta')
    group by si.product_id
  ),
  performance as (
    select
      p.id,
      p.name,
      p.unit,
      p.is_active,
      coalesce(sold.quantity_sold, 0) as quantity_sold,
      coalesce(sold.revenue, 0) as revenue,
      coalesce(sold.gross_profit, 0) as gross_profit,
      coalesce(sold.transaction_count, 0) as transaction_count,
      case when coalesce(sold.revenue, 0) = 0 then null
        else round(sold.gross_profit / sold.revenue * 100, 2) end as margin_percent
    from public.products p
    left join sold on sold.product_id = p.id
    where p.is_active or coalesce(sold.transaction_count, 0) > 0
  ),
  summary as (
    select
      count(*) as product_count,
      count(*) filter (where transaction_count > 0) as sold_product_count,
      count(*) filter (where is_active and transaction_count = 0) as unsold_product_count,
      coalesce(sum(quantity_sold), 0) as quantity_sold,
      coalesce(sum(revenue), 0) as revenue,
      coalesce(sum(gross_profit), 0) as gross_profit
    from performance
  ),
  page_rows as (
    select *
    from performance
    order by revenue desc, quantity_sold desc, name, id
    limit v_page_size offset ((v_page - 1) * v_page_size)
  )
  select jsonb_build_object(
    'from', p_from::text,
    'to', p_to::text,
    'page', v_page,
    'page_size', v_page_size,
    'summary', (
      select jsonb_build_object(
        'product_count', product_count,
        'sold_product_count', sold_product_count,
        'unsold_product_count', unsold_product_count,
        'quantity_sold', quantity_sold::text,
        'revenue', revenue::text,
        'gross_profit', gross_profit::text
      ) from summary
    ),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id', id,
        'product_name', name,
        'base_unit', unit,
        'is_active', is_active,
        'quantity_sold', quantity_sold::text,
        'revenue', revenue::text,
        'gross_profit', gross_profit::text,
        'margin_percent', margin_percent::text,
        'transaction_count', transaction_count
      ) order by revenue desc, quantity_sold desc, name, id)
      from page_rows
    ), '[]'::jsonb),
    'rankings', jsonb_build_object(
      'top_quantity', coalesce((
        select jsonb_agg(jsonb_build_object(
          'product_id', ranked.id, 'product_name', ranked.name,
          'base_unit', ranked.unit, 'quantity_sold', ranked.quantity_sold::text,
          'revenue', ranked.revenue::text, 'gross_profit', ranked.gross_profit::text
        ) order by ranked.quantity_sold desc, ranked.name)
        from (
          select * from performance where transaction_count > 0
          order by quantity_sold desc, name, id limit 10
        ) ranked
      ), '[]'::jsonb),
      'top_revenue', coalesce((
        select jsonb_agg(jsonb_build_object(
          'product_id', ranked.id, 'product_name', ranked.name,
          'base_unit', ranked.unit, 'quantity_sold', ranked.quantity_sold::text,
          'revenue', ranked.revenue::text, 'gross_profit', ranked.gross_profit::text
        ) order by ranked.revenue desc, ranked.name)
        from (
          select * from performance where transaction_count > 0
          order by revenue desc, name, id limit 10
        ) ranked
      ), '[]'::jsonb),
      'top_gross_profit', coalesce((
        select jsonb_agg(jsonb_build_object(
          'product_id', ranked.id, 'product_name', ranked.name,
          'base_unit', ranked.unit, 'quantity_sold', ranked.quantity_sold::text,
          'revenue', ranked.revenue::text, 'gross_profit', ranked.gross_profit::text
        ) order by ranked.gross_profit desc, ranked.name)
        from (
          select * from performance where transaction_count > 0
          order by gross_profit desc, name, id limit 10
        ) ranked
      ), '[]'::jsonb),
      'highest_margin', coalesce((
        select jsonb_agg(jsonb_build_object(
          'product_id', ranked.id, 'product_name', ranked.name,
          'margin_percent', ranked.margin_percent::text,
          'revenue', ranked.revenue::text, 'gross_profit', ranked.gross_profit::text
        ) order by ranked.margin_percent desc, ranked.name)
        from (
          select * from performance
          where transaction_count > 0 and revenue > 0
          order by margin_percent desc, name, id limit 5
        ) ranked
      ), '[]'::jsonb),
      'lowest_margin', coalesce((
        select jsonb_agg(jsonb_build_object(
          'product_id', ranked.id, 'product_name', ranked.name,
          'margin_percent', ranked.margin_percent::text,
          'revenue', ranked.revenue::text, 'gross_profit', ranked.gross_profit::text
        ) order by ranked.margin_percent, ranked.name)
        from (
          select * from performance
          where transaction_count > 0 and revenue > 0
          order by margin_percent, name, id limit 5
        ) ranked
      ), '[]'::jsonb),
      'unsold', coalesce((
        select jsonb_agg(jsonb_build_object(
          'product_id', unsold.id, 'product_name', unsold.name, 'base_unit', unsold.unit
        ) order by unsold.name)
        from (
          select id, name, unit
          from performance
          where is_active and transaction_count = 0
          order by name, id limit 10
        ) unsold
      ), '[]'::jsonb),
      'lowest_quantity_sold', coalesce((
        select jsonb_agg(jsonb_build_object(
          'product_id', ranked.id, 'product_name', ranked.name,
          'base_unit', ranked.unit, 'quantity_sold', ranked.quantity_sold::text,
          'revenue', ranked.revenue::text
        ) order by ranked.quantity_sold, ranked.name)
        from (
          select * from performance where transaction_count > 0
          order by quantity_sold, name, id limit 10
        ) ranked
      ), '[]'::jsonb)
    ),
    'total_rows', (select product_count from summary),
    'total_pages', greatest(1, ceil((select product_count from summary)::numeric / v_page_size)::integer)
  )
  into v_result;

  return v_result;
end;
$$;

create or replace function public.get_owner_inventory_report(
  p_page integer,
  p_page_size integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_today date;
  v_warning_days integer;
  v_page integer;
  v_page_size integer;
  v_result jsonb;
begin
  if not public.is_owner() then
    raise exception 'Only an owner can view inventory valuation';
  end if;
  v_today := (clock_timestamp() at time zone 'Asia/Jakarta')::date;
  select expiration_warning_days
  into v_warning_days
  from public.store_settings
  where id = 1;
  v_warning_days := coalesce(v_warning_days, 30);
  v_page := least(greatest(coalesce(p_page, 1), 1), 1000000);
  v_page_size := least(greatest(coalesce(p_page_size, 100), 1), 500);

  with batch_totals as (
    select
      b.product_id,
      sum(b.quantity) as batch_quantity,
      sum(b.quantity * b.purchase_price) as batch_value
    from public.product_batches b
    group by b.product_id
  ),
  movement_totals as (
    select m.product_id, sum(m.quantity_change) as movement_stock
    from public.stock_movements m
    group by m.product_id
  ),
  inventory as (
    select
      p.id,
      p.name,
      p.unit,
      p.stock,
      p.minimum_stock,
      coalesce(batch_totals.batch_quantity, 0) as batch_quantity,
      coalesce(batch_totals.batch_value, 0) as batch_value,
      coalesce(batch_totals.batch_quantity, 0) = p.stock as batch_stock_consistent,
      coalesce(movement_totals.movement_stock, 0) as movement_stock,
      coalesce(movement_totals.movement_stock, 0) = p.stock as movement_stock_consistent
    from public.products p
    left join batch_totals on batch_totals.product_id = p.id
    left join movement_totals on movement_totals.product_id = p.id
    where p.is_active
  ),
  summary as (
    select
      count(*) as product_count,
      count(*) filter (where stock = 0) as out_of_stock_count,
      count(*) filter (where stock > 0 and minimum_stock > 0 and stock <= minimum_stock) as low_stock_count,
      coalesce(sum(batch_value) filter (where batch_stock_consistent), 0) as stock_value,
      count(*) filter (where not batch_stock_consistent) as inconsistent_product_count,
      count(*) filter (where not movement_stock_consistent) as movement_mismatch_count
    from inventory
  ),
  page_rows as (
    select *
    from inventory
    order by
      case when stock = 0 then 0 when minimum_stock > 0 and stock <= minimum_stock then 1 else 2 end,
      name, id
    limit v_page_size offset ((v_page - 1) * v_page_size)
  ),
  expiration_alerts as (
    select b.id, b.product_id, p.name as product_name, p.unit, b.batch_number,
      b.quantity, b.expiration_date
    from public.product_batches b
    join public.products p on p.id = b.product_id
    where p.is_active and b.quantity > 0
      and b.expiration_date is not null
      and b.expiration_date <= v_today + v_warning_days
  )
  select jsonb_build_object(
    'as_of', v_today::text,
    'warning_days', v_warning_days,
    'page', v_page,
    'page_size', v_page_size,
    'summary', (
      select jsonb_build_object(
        'active_products', product_count,
        'out_of_stock_count', out_of_stock_count,
        'low_stock_count', low_stock_count,
        'stock_value', stock_value::text,
        'inconsistent_product_count', inconsistent_product_count,
        'movement_mismatch_count', movement_mismatch_count
      ) from summary
    ),
    'low_stock', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', low.name,
        'stock', low.stock::text,
        'unit', low.unit,
        'minimum_stock', low.minimum_stock::text
      ) order by low.stock, low.name)
      from (
        select name, stock, unit, minimum_stock
        from inventory
        where stock > 0 and minimum_stock > 0 and stock <= minimum_stock
        order by stock, name, id
        limit 10
      ) low
    ), '[]'::jsonb),
    'total_rows', (select product_count from summary),
    'total_pages', greatest(1, ceil((select product_count from summary)::numeric / v_page_size)::integer),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id', id,
        'product_name', name,
        'base_unit', unit,
        'stock', stock::text,
        'minimum_stock', minimum_stock::text,
        'batch_stock', batch_quantity::text,
        'batch_stock_consistent', batch_stock_consistent,
        'movement_stock', movement_stock::text,
        'movement_stock_consistent', movement_stock_consistent,
        'stock_value', case when batch_stock_consistent then batch_value::text else null end,
        'stock_status', case
          when stock = 0 then 'out'
          when minimum_stock > 0 and stock <= minimum_stock then 'low'
          else 'normal'
        end
      ) order by
        case when stock = 0 then 0 when minimum_stock > 0 and stock <= minimum_stock then 1 else 2 end,
        name, id)
      from page_rows
    ), '[]'::jsonb),
    'expiration_summary', jsonb_build_object(
      'expired_count', (select count(*) from expiration_alerts where expiration_date < v_today),
      'warning_count', (select count(*) from expiration_alerts where expiration_date >= v_today),
      'alerts', coalesce((
        select jsonb_agg(jsonb_build_object(
          'product_name', product_name,
          'base_unit', unit,
          'batch_number', batch_number,
          'quantity', quantity::text,
          'expiration_date', expiration_date::text,
          'status', case when expiration_date < v_today then 'expired' else 'soon' end
        ) order by expiration_date, product_name)
        from (
          select * from expiration_alerts
          order by expiration_date, product_name, id
          limit 100
        ) alerts
      ), '[]'::jsonb)
    ),
    'overstock_available', false
  )
  into v_result;

  return v_result;
end;
$$;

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
  v_start timestamptz;
  v_end timestamptz;
  v_search text;
  v_payment_method text;
  v_page integer;
  v_page_size integer;
  v_result jsonb;
begin
  if not public.is_owner() then
    raise exception 'Only an owner can view sales reports';
  end if;
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'A valid report date range is required';
  end if;
  v_payment_method := nullif(lower(btrim(coalesce(p_payment_method, ''))), 'all');
  if v_payment_method not in ('cash', 'transfer', 'qris') then
    raise exception 'Payment method filter is invalid';
  end if;
  v_search := nullif(btrim(coalesce(p_search, '')), '');
  v_start := p_from::timestamp at time zone 'Asia/Jakarta';
  v_end := (p_to + 1)::timestamp at time zone 'Asia/Jakarta';
  v_page := least(greatest(coalesce(p_page, 1), 1), 1000000);
  v_page_size := least(greatest(coalesce(p_page_size, 50), 1), 200);

  with filtered as (
    select
      s.id,
      s.reference_number,
      s.created_at,
      s.subtotal_amount,
      s.discount_type,
      s.discount_value,
      s.discount_amount,
      s.total_amount,
      s.payment_method,
      coalesce(sum(si.net_subtotal - (si.quantity * si.cost_price_snapshot)), 0) as gross_profit,
      count(si.id) as item_count
    from public.sales s
    left join public.sale_items si on si.sale_id = s.id
    where s.created_at >= v_start and s.created_at < v_end
      and (v_payment_method is null or s.payment_method = v_payment_method)
      and (
        v_search is null
        or strpos(lower(coalesce(s.reference_number, '')), lower(v_search)) > 0
        or strpos(lower(s.id::text), lower(v_search)) > 0
      )
    group by
      s.id, s.reference_number, s.created_at, s.subtotal_amount,
      s.discount_type, s.discount_value, s.discount_amount,
      s.total_amount, s.payment_method
  ),
  summary as (
    select
      count(*) as transaction_count,
      coalesce(sum(total_amount), 0) as revenue,
      coalesce(sum(gross_profit), 0) as gross_profit,
      coalesce(sum(total_amount) / nullif(count(*), 0), 0) as average_transaction,
      coalesce(sum(discount_amount), 0) as discount_amount
    from filtered
  ),
  page_rows as (
    select *
    from filtered
    order by created_at desc, id desc
    limit v_page_size offset ((v_page - 1) * v_page_size)
  )
  select jsonb_build_object(
    'from', p_from::text,
    'to', p_to::text,
    'page', v_page,
    'page_size', v_page_size,
    'summary', (
      select jsonb_build_object(
        'transaction_count', transaction_count,
        'revenue', revenue::text,
        'discount_amount', discount_amount::text,
        'gross_profit', gross_profit::text,
        'average_transaction', average_transaction::text
      ) from summary
    ),
    'total_rows', (select transaction_count from summary),
    'total_pages', greatest(1, ceil((select transaction_count from summary)::numeric / v_page_size)::integer),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'sale_id', page_rows.id,
        'reference_number', page_rows.reference_number,
        'created_at', page_rows.created_at,
        'subtotal_amount', page_rows.subtotal_amount::text,
        'discount_type', page_rows.discount_type,
        'discount_value', page_rows.discount_value::text,
        'discount_amount', page_rows.discount_amount::text,
        'total_amount', page_rows.total_amount::text,
        'payment_method', page_rows.payment_method,
        'gross_profit', page_rows.gross_profit::text,
        'item_count', page_rows.item_count,
        'items', coalesce((
          select jsonb_agg(jsonb_build_object(
            'product_name', si.product_name_snapshot,
            'quantity', si.transaction_quantity::text,
            'base_quantity', si.quantity::text,
            'unit_name', si.unit_name_snapshot,
            'conversion_factor', si.conversion_factor_snapshot::text,
            'unit_price', si.selling_price_per_unit_snapshot::text,
            'subtotal', si.subtotal::text,
            'discount_amount', si.discount_amount::text,
            'total', si.net_subtotal::text,
            'gross_profit', (si.net_subtotal - (si.quantity * si.cost_price_snapshot))::text
          ) order by si.line_number)
          from public.sale_items si
          where si.sale_id = page_rows.id
        ), '[]'::jsonb)
      ) order by page_rows.created_at desc, page_rows.id desc)
      from page_rows
    ), '[]'::jsonb)
  )
  into v_result;

  return v_result;
end;
$$;

revoke execute on function public.get_staff_operational_dashboard() from public, anon;
revoke execute on function public.get_owner_dashboard() from public, anon;
revoke execute on function public.get_owner_product_analytics(date, date, integer, integer) from public, anon;
revoke execute on function public.get_owner_inventory_report(integer, integer) from public, anon;
revoke execute on function public.get_owner_sales_report(date, date, text, text, integer, integer) from public, anon;
grant execute on function public.get_staff_operational_dashboard() to authenticated;
grant execute on function public.get_owner_dashboard() to authenticated;
grant execute on function public.get_owner_product_analytics(date, date, integer, integer) to authenticated;
grant execute on function public.get_owner_inventory_report(integer, integer) to authenticated;
grant execute on function public.get_owner_sales_report(date, date, text, text, integer, integer) to authenticated;

commit;
