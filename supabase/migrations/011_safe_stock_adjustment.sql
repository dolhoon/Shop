begin;

create or replace function public.adjust_stock_safe(
  p_product_id uuid,
  p_corrected_quantity numeric,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_product public.products;
begin
  if not public.is_authenticated_user() then
    raise exception 'Authentication required';
  end if;

  v_product := public.adjust_stock(
    p_product_id,
    p_corrected_quantity,
    p_reason,
    null
  );

  return jsonb_build_object(
    'id', v_product.id,
    'name', v_product.name,
    'unit', v_product.unit,
    'stock', v_product.stock::text,
    'minimum_stock', v_product.minimum_stock::text,
    'updated_at', v_product.updated_at
  );
end;
$$;

revoke execute on function public.adjust_stock(uuid, numeric, text, uuid)
  from public, anon, authenticated;
revoke execute on function public.adjust_stock_safe(uuid, numeric, text)
  from public, anon;
grant execute on function public.adjust_stock_safe(uuid, numeric, text)
  to authenticated;

commit;
