begin;

create table if not exists public.images (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  name text not null,
  storage_path text not null,
  collection text not null default 'Unsorted',
  favorite boolean not null default false,
  size_bytes bigint not null default 0,
  mime_type text,
  is_public boolean not null default false,
  share_token uuid unique,
  metadata_stripped boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.images add column if not exists share_token uuid;
alter table public.images add column if not exists metadata_stripped boolean not null default false;
create unique index if not exists images_share_token_unique
  on public.images (share_token) where share_token is not null;

update public.images
set is_public = false, share_token = null
where is_public = true and share_token is null;

alter table public.images enable row level security;

drop policy if exists "Users can manage their images" on public.images;
drop policy if exists "Public images are readable" on public.images;
drop policy if exists "Users manage own images" on public.images;

create policy "Users manage own images"
on public.images for all to authenticated
using ((select auth.uid()) = user_id)
with check (
  (select auth.uid()) = user_id
  and (storage.foldername(storage_path))[1] = user_id::text
);

revoke all on table public.images from anon, public;
grant select, insert, update, delete on table public.images to authenticated;

create table if not exists public.collections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  created_at timestamptz not null default now(),
  unique (user_id, name)
);

create index if not exists collections_user_created_idx
  on public.collections (user_id, created_at);

alter table public.collections enable row level security;
drop policy if exists "Users manage own collections" on public.collections;

create policy "Users manage own collections"
on public.collections for all to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

revoke all on table public.collections from anon, public;
grant select, insert, update, delete on table public.collections to authenticated;

insert into storage.buckets (id, name, public)
values ('gallery-images', 'gallery-images', false)
on conflict (id) do update set public = false;

drop policy if exists "Users manage own gallery storage" on storage.objects;
drop policy if exists "Public gallery storage is readable" on storage.objects;
drop policy if exists "Authenticated users upload gallery images" on storage.objects;
drop policy if exists "Users read own gallery images" on storage.objects;
drop policy if exists "Users update own gallery images" on storage.objects;
drop policy if exists "Users delete own gallery images" on storage.objects;

create policy "Authenticated users upload gallery images"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'gallery-images'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy "Users read own gallery images"
on storage.objects for select to authenticated
using (
  bucket_id = 'gallery-images'
  and (
    owner_id = (select auth.uid())::text
    or (storage.foldername(name))[1] = (select auth.uid())::text
  )
);

create policy "Users update own gallery images"
on storage.objects for update to authenticated
using (
  bucket_id = 'gallery-images'
  and (
    owner_id = (select auth.uid())::text
    or (storage.foldername(name))[1] = (select auth.uid())::text
  )
)
with check (
  bucket_id = 'gallery-images'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy "Users delete own gallery images"
on storage.objects for delete to authenticated
using (
  bucket_id = 'gallery-images'
  and (
    owner_id = (select auth.uid())::text
    or (storage.foldername(name))[1] = (select auth.uid())::text
  )
);

update public.images i
set is_public = false, share_token = null
where (i.is_public or i.share_token is not null)
  and not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'gallery-images'
      and o.name = i.storage_path
      and o.owner_id = i.user_id::text
  );

commit;