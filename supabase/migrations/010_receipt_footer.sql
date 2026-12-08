begin;

alter table public.store_settings
  add column if not exists receipt_footer text not null default '';

commit;
