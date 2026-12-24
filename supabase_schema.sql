-- Katha · කතා — Supabase Cloud Schema (PostgreSQL + Realtime + Storage + Strict RLS)
-- Paste this entire file into Supabase Dashboard -> SQL Editor -> New Query -> Run

-- 1. Grants for explicit access (Data API auto-grant was unchecked)
grant usage on schema public to anon, authenticated;

-- 2. User Profiles (indexed by phone number for instant WhatsApp-style lookup)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  phone text unique not null,
  name text not null,
  about text not null default 'Hey there! I am using Katha.',
  avatar_url text not null default '',
  avatar_color text not null default '#00a884',
  last_seen timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists idx_profiles_phone on public.profiles(phone);

-- 3. Direct Messages (offline-capable, delivered/read blue ticks, reactions, edits, deletes)
create table if not exists public.messages (
  id bigserial primary key,
  from_id uuid not null references public.profiles(id) on delete cascade,
  to_id uuid not null references public.profiles(id) on delete cascade,
  msg_type text not null default 'text' check (msg_type in ('text', 'image', 'voice', 'call')),
  body text not null default '',
  media_url text not null default '',
  media_meta jsonb not null default '{}'::jsonb,
  reply_to jsonb,
  reactions jsonb not null default '[]'::jsonb,
  delivered_at timestamptz,
  read_at timestamptz,
  edited_at timestamptz,
  deleted_for_all boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_messages_pair on public.messages(from_id, to_id, id desc);
create index if not exists idx_messages_to_unread on public.messages(to_id, read_at);

-- 4. Real-time WebRTC Call Signaling (works across 100% of mobile carriers/CGNAT)
create table if not exists public.call_signals (
  id bigserial primary key,
  call_id text not null,
  from_id uuid not null references public.profiles(id) on delete cascade,
  to_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('offer', 'answer', 'ice', 'ringing', 'decline', 'cancel', 'end', 'busy')),
  call_type text not null default 'audio' check (call_type in ('audio', 'video')),
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_call_signals_to on public.call_signals(to_id, id desc);

-- 5. Table Grants
grant select, insert, update on public.profiles to authenticated;
grant select, insert, update, delete on public.messages to authenticated;
grant select, insert, delete on public.call_signals to authenticated;
grant usage, select on sequence public.messages_id_seq to authenticated;
grant usage, select on sequence public.call_signals_id_seq to authenticated;

-- 6. Prevent recipients from editing sender's message text/media
create or replace function public.protect_message_update()
returns trigger
language plpgsql
as $$
begin
  if auth.uid() is not null and auth.uid() <> old.from_id then
    new.from_id := old.from_id;
    new.to_id := old.to_id;
    new.msg_type := old.msg_type;
    new.body := old.body;
    new.media_url := old.media_url;
    new.media_meta := old.media_meta;
    new.reply_to := old.reply_to;
    new.edited_at := old.edited_at;
    new.deleted_for_all := old.deleted_for_all;
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_message_update on public.messages;
create trigger trg_protect_message_update
  before update on public.messages
  for each row execute function public.protect_message_update();

-- 7. Row Level Security (RLS)
alter table public.profiles enable row level security;
alter table public.messages enable row level security;
alter table public.call_signals enable row level security;

drop policy if exists "profiles_read_auth" on public.profiles;
create policy "profiles_read_auth" on public.profiles
  for select to authenticated using (true);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles
  for insert to authenticated with check (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists "messages_read_participants" on public.messages;
create policy "messages_read_participants" on public.messages
  for select to authenticated using (auth.uid() = from_id or auth.uid() = to_id);

drop policy if exists "messages_insert_sender" on public.messages;
create policy "messages_insert_sender" on public.messages
  for insert to authenticated with check (auth.uid() = from_id);

drop policy if exists "messages_update_participants" on public.messages;
create policy "messages_update_participants" on public.messages
  for update to authenticated using (auth.uid() = from_id or auth.uid() = to_id);

drop policy if exists "call_signals_read" on public.call_signals;
create policy "call_signals_read" on public.call_signals
  for select to authenticated using (auth.uid() = from_id or auth.uid() = to_id);

drop policy if exists "call_signals_insert" on public.call_signals;
create policy "call_signals_insert" on public.call_signals
  for insert to authenticated with check (auth.uid() = from_id);

drop policy if exists "call_signals_delete" on public.call_signals;
create policy "call_signals_delete" on public.call_signals
  for delete to authenticated using (auth.uid() = from_id or auth.uid() = to_id);

-- 8. Storage bucket for photos, avatars, and voice notes
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'katha-media',
  'katha-media',
  true,
  12582912,
  array['image/jpeg','image/png','image/webp','image/gif','audio/webm','audio/ogg','audio/mp4','audio/mpeg','audio/wav']
)
on conflict (id) do nothing;

drop policy if exists "katha_media_read" on storage.objects;
create policy "katha_media_read" on storage.objects
  for select to public using (bucket_id = 'katha-media');

drop policy if exists "katha_media_upload" on storage.objects;
create policy "katha_media_upload" on storage.objects
  for insert to authenticated with check (bucket_id = 'katha-media');

-- 9. Enable Supabase Realtime on tables
do $$
begin
  begin alter publication supabase_realtime add table public.messages; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.call_signals; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.profiles; exception when duplicate_object then null; end;
end $$;
