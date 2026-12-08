begin;

create or replace function public.delete_category(p_category_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_category_id uuid;
begin
  if not public.is_owner() then
    raise exception 'Only an owner can delete categories';
  end if;
  if p_category_id is null then
    raise exception 'Category ID is required';
  end if;

  select id
  into v_category_id
  from public.categories
  where id = p_category_id
  for update;

  if v_category_id is null then
    raise exception 'Category not found';
  end if;
  if exists (
    select 1
    from public.products
    where category_id = p_category_id
  ) then
    raise exception 'Category is still assigned to one or more products';
  end if;

  delete from public.categories
  where id = p_category_id;
end;
$$;

revoke execute on function public.delete_category(uuid) from public;
grant execute on function public.delete_category(uuid) to authenticated;

commit;
