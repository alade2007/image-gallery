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
  created_at timestamptz not null default now()
);

alter table public.images enable row level security;

create policy "Users can manage their images"
on public.images for all
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

create policy "Public images are readable"
on public.images for select
using (is_public = true);

insert into storage.buckets (id, name, public)
values ('gallery-images', 'gallery-images', false)
on conflict (id) do nothing;

create policy "Users manage own gallery storage"
on storage.objects for all
using (bucket_id = 'gallery-images' and auth.uid()::text = (storage.foldername(name))[1])
with check (bucket_id = 'gallery-images' and auth.uid()::text = (storage.foldername(name))[1]);

create policy "Public gallery storage is readable"
on storage.objects for select
using (
  bucket_id = 'gallery-images'
  and exists (
    select 1
    from public.images
    where public.images.storage_path = storage.objects.name
      and public.images.is_public = true
  )
);
