insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'product-images',
  'product-images',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = true,
    file_size_limit = 5242880,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists "Product images: public read" on storage.objects;
create policy "Product images: public read"
  on storage.objects for select
  using (bucket_id = 'product-images');

drop policy if exists "Product images: authenticated insert" on storage.objects;
create policy "Product images: authenticated insert"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'product-images'
    and (storage.foldername(name))[1] = 'products'
    and public.is_authenticated_user()
  );

drop policy if exists "Product images: authenticated update" on storage.objects;
create policy "Product images: authenticated update"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'product-images'
    and (storage.foldername(name))[1] = 'products'
    and public.is_authenticated_user()
  )
  with check (
    bucket_id = 'product-images'
    and (storage.foldername(name))[1] = 'products'
    and public.is_authenticated_user()
  );

drop policy if exists "Product images: owner delete" on storage.objects;
create policy "Product images: owner delete"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'product-images'
    and public.is_owner()
  );
