-- ============================================================
--  Axhenda Online — Konfigurimi i databazës Supabase (FALAS)
--  Ekzekutoje këtë te: Supabase → SQL Editor → New query → Run
--  (I sigurt për t'u ekzekutuar disa herë — nuk jep gabim.)
-- ============================================================

-- 1) Tabela ku ruhet e gjithë "dhoma" e ekipit (një rresht për çdo Kod ekipi)
create table if not exists public.axhenda (
  id          text primary key,        -- Kodi i ekipit (dhoma), p.sh. 'ekipi-im-2026'
  data        jsonb,                   -- të gjitha detyrat, mesazhet, sms (JSON)
  by          text,                    -- kush e bëri ndryshimin e fundit (client id)
  updated_at  timestamptz default now()
);

-- 2) Aktivizo Row Level Security
alter table public.axhenda enable row level security;

-- 3) Politika për PROTOTIP: kushdo me anon key + Kod ekipi mund të lexojë/shkruajë
--    (Për prodhim, zëvendësoje me politika që kërkojnë login/auth.)
drop policy if exists "axhenda_public_rw" on public.axhenda;
create policy "axhenda_public_rw"
  on public.axhenda
  for all
  using (true)
  with check (true);

-- 4) Aktivizo Realtime — VETËM nëse tabela s'është shtuar tashmë
--    (kjo shmang gabimin "already member of publication")
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'axhenda'
  ) then
    alter publication supabase_realtime add table public.axhenda;
  end if;
end $$;

-- ============================================================
--  CHAT 1:1 SI WHATSAPP — Read receipts, typing, online status
--  (Shtesat më poshtë janë të sigurta për t'u ekzekutuar disa herë.)
-- ============================================================

-- 5) Kolona `is_read` te chat_messages — tregon nëse marrësi e ka lexuar mesazhin
--    (Shtohet vetëm nëse tabela 'chat_messages' ekziston dhe kolona mungon.)
do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'chat_messages'
  ) and not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'chat_messages' and column_name = 'is_read'
  ) then
    alter table public.chat_messages add column is_read boolean default false;
  end if;
end $$;

-- 5b) Politikë RLS: lejo MARRËSIN e mesazhit të përditësojë is_read (read receipts)
--     (Shtohet vetëm nëse tabela 'chat_messages' ekziston.)
do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'chat_messages'
  ) then
    drop policy if exists "chat_mark_read" on public.chat_messages;
    create policy "chat_mark_read"
      on public.chat_messages
      for update
      using (auth.uid() = recipient_id)
      with check (auth.uid() = recipient_id);
  end if;
end $$;

-- 6) Tabela `user_presence` — ruan statusin online/offline dhe "po shkruan..."
--    user_id            = përdoruesi (lidhet me auth.users)
--    is_online          = a është aktualisht online
--    last_seen          = koha e fundit që u pa aktiv
--    is_typing_to       = te kush po shkruan tani (null kur s'po shkruan)
--    typing_updated_at   = koha kur u përditësua statusi i të shkruarit
create table if not exists public.user_presence (
  user_id            uuid references auth.users primary key,
  is_online          boolean default false,
  last_seen          timestamptz default now(),
  is_typing_to       uuid references auth.users,
  typing_updated_at  timestamptz
);

-- 7) Aktivizo Row Level Security për user_presence
alter table public.user_presence enable row level security;

-- 8) Politikat RLS për user_presence
--    - Çdo përdorues i loguar mund të LEXOJË prezencën e të gjithëve
--      (që të shfaqet dot-i online/offline dhe "po shkruan...")
drop policy if exists "presence_select_all" on public.user_presence;
create policy "presence_select_all"
  on public.user_presence
  for select
  using (auth.role() = 'authenticated');

--    - Çdo përdorues mund të SHKRUAJË (insert) vetëm rreshtin e vet
drop policy if exists "presence_insert_own" on public.user_presence;
create policy "presence_insert_own"
  on public.user_presence
  for insert
  with check (auth.uid() = user_id);

--    - Çdo përdorues mund të PËRDITËSOJË (update) vetëm rreshtin e vet
drop policy if exists "presence_update_own" on public.user_presence;
create policy "presence_update_own"
  on public.user_presence
  for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 9) Aktivizo Realtime për user_presence (vetëm nëse s'është shtuar tashmë)
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'user_presence'
  ) then
    alter publication supabase_realtime add table public.user_presence;
  end if;
end $$;

-- 10) Sigurohu që chat_messages është në Realtime (për read receipts në kohë reale)
do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'chat_messages'
  ) and not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'chat_messages'
  ) then
    alter publication supabase_realtime add table public.chat_messages;
  end if;
end $$;

-- ============================================================
-- 11) MENAXHIMI I PUNONJËSVE (tabela + foto në Storage)
-- ============================================================

-- 11a) Tabela e punonjësve me të dhëna të plota
create table if not exists public.punonjesit (
  id            uuid default gen_random_uuid() primary key,
  team_id       text not null,            -- Kodi i ekipit (i njëjti si "dhoma")
  emri          text not null,
  mbiemri       text not null,
  email         text,
  telefon       text,
  roli          text default 'punonjes',  -- 'pronar' | 'menaxher' | 'punonjes'
  foto_url      text,                     -- URL publike e fotos nga Supabase Storage
  departamenti  text,
  data_fillimit date,
  shenim        text,
  aktiv         boolean default true,
  krijuar_me    timestamptz default now(),
  perdorues_id  text                      -- (opsionale) lidhja me chat user id
);

create index if not exists punonjesit_team_idx on public.punonjesit(team_id);

alter table public.punonjesit enable row level security;

-- Policy e hapur (si tabelat e tjera të këtij projekti). Mund ta ngushtosh më vonë.
drop policy if exists "punonjesit_public_rw" on public.punonjesit;
create policy "punonjesit_public_rw"
  on public.punonjesit for all
  using (true) with check (true);

-- 11b) Aktivizo Realtime për punonjesit
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public' and tablename = 'punonjesit'
  ) then
    alter publication supabase_realtime add table public.punonjesit;
  end if;
end $$;

-- 11c) Storage bucket publik për fotot e punonjësve
insert into storage.buckets (id, name, public)
values ('employee-photos', 'employee-photos', true)
on conflict (id) do nothing;

-- Lexim publik i fotove
drop policy if exists "photos_public_read" on storage.objects;
create policy "photos_public_read"
  on storage.objects for select
  using (bucket_id = 'employee-photos');

-- Ngarkim fotosh
drop policy if exists "photos_public_upload" on storage.objects;
create policy "photos_public_upload"
  on storage.objects for insert
  with check (bucket_id = 'employee-photos');

-- Përditësim fotosh
drop policy if exists "photos_public_update" on storage.objects;
create policy "photos_public_update"
  on storage.objects for update
  using (bucket_id = 'employee-photos');

-- Fshirje fotosh
drop policy if exists "photos_public_delete" on storage.objects;
create policy "photos_public_delete"
  on storage.objects for delete
  using (bucket_id = 'employee-photos');

-- Gati! Kthehu te aplikacioni → butoni "☁️" → vendos:
--   Supabase URL   = Settings → API → Project URL
--   anon key       = Settings → API → Project API keys → anon public
--   Kodi i ekipit  = çfarëdo teksti (i njëjti për të gjithë punonjësit)
--
-- SHËNIM: Pas ekzekutimit të seksionit 11, seksioni "👥 Punonjësit" në aplikacion
-- (i dukshëm vetëm për pronarin/menaxherin) do të funksionojë plotësisht:
-- shtim/ndryshim/fshirje punonjësish me foto (ngarkohen në bucket-in employee-photos).



-- ═══════════════════════════════════════════════════════════════════════════
-- === SEKSIONI 12: Team Settings (Cilësimet e ekipit: SMS / WhatsApp) ===
-- ═══════════════════════════════════════════════════════════════════════════
-- Ruaj çelësa konfigurimi për çdo ekip (team_id), p.sh.:
--   key = 'sms_api_url'  -> URL e Edge Function send-sms
--   key = 'owner_phone'  -> numri i WhatsApp/telefonit të pronarit
create table if not exists public.settings (
  id        uuid default gen_random_uuid() primary key,
  team_id   text not null,
  key       text not null,
  value     text,
  krijuar_me timestamptz default now(),
  unique (team_id, key)
);
alter table public.settings enable row level security;
drop policy if exists "settings_public_rw" on public.settings;
create policy "settings_public_rw"
  on public.settings for all
  using (true) with check (true);

-- SHËNIM: Pas ekzekutimit të seksionit 12, pronari mund të konfigurojë
-- numrin e WhatsApp dhe URL-në e SMS API nga "👥 Punonjësit → ⚙️ Cilësimet SMS".
-- Për Edge Function-in e SMS-it shih: supabase/functions/send-sms/README.md


-- ═══════════════════════════════════════════════════════════════════════════
-- === SEKSIONI 13: PROFILET E PËRDORUESVE + RIVENDOSJA E FJALËKALIMIT ===
-- ═══════════════════════════════════════════════════════════════════════════
-- Këto dy tabela i përdorin: login/rolet (owner/employee), asistenti me avatar,
-- njoftimet (SMS/Email) dhe rrjedha "Kam harruar password-in".
-- (I sigurt për t'u ekzekutuar disa herë — nuk jep gabim.)

create table if not exists public.profiles (
  id                   uuid primary key references auth.users(id) on delete cascade,
  role                 text not null default 'employee',
  display_name         text,
  username             text,
  phone                text,
  notification_email   text,
  must_change_password boolean not null default false,
  created_at           timestamptz not null default now()
);
alter table public.profiles enable row level security;

drop policy if exists "profiles_select_authenticated" on public.profiles;
create policy "profiles_select_authenticated"
  on public.profiles for select
  to authenticated
  using (true);
drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using (id = auth.uid()) with check (id = auth.uid());
drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
  on public.profiles for insert
  to authenticated
  with check (id = auth.uid());

-- Kodi 6-shifror i rivendosjes (SMS/Email). E lexon/shkruan VETËM service role
-- (Edge Functions), prandaj RLS është i aktivizuar PA asnjë politikë për anon.
create table if not exists public.password_reset_tokens (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null,
  channel    text not null,
  destination text not null,
  token_hash text not null,
  attempts   integer not null default 0,
  used_at    timestamptz,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists password_reset_tokens_user_idx
  on public.password_reset_tokens (user_id, channel, used_at);
alter table public.password_reset_tokens enable row level security;

-- Profil automatik për çdo përdorues të ri (nuk mbishkruan atë që krijon
-- Edge Function "create-employee", falë ON CONFLICT DO NOTHING).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, role, display_name, username, phone, notification_email)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'role', 'employee'),
    coalesce(new.raw_user_meta_data ->> 'display_name', split_part(coalesce(new.email, ''), '@', 1)),
    new.raw_user_meta_data ->> 'username',
    new.raw_user_meta_data ->> 'phone',
    new.raw_user_meta_data ->> 'notification_email'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();


-- ═══════════════════════════════════════════════════════════════════════════
-- === SEKSIONI 14: CHAT 1:1 + SKEDARËT E BISEDAVE (për klonim të plotë) ===
-- ═══════════════════════════════════════════════════════════════════════════
-- Tabela e mesazheve dhe bucket-i i skedarëve, që chat-i si WhatsApp të punojë
-- edhe në një projekt krejtësisht të ri. (I sigurt për t'u ekzekutuar disa herë.)

create table if not exists public.chat_messages (
  id           uuid primary key default gen_random_uuid(),
  sender_id    uuid not null,
  recipient_id uuid,
  message      text not null default '',
  file_path    text,
  file_name    text,
  file_type    text,
  file_size    bigint,
  is_read      boolean not null default false,
  created_at   timestamptz not null default now()
);
create index if not exists chat_messages_order_idx on public.chat_messages (created_at);
create index if not exists chat_messages_read_idx on public.chat_messages (recipient_id, sender_id, is_read);
alter table public.chat_messages enable row level security;

drop policy if exists "chat_select_authenticated" on public.chat_messages;
create policy "chat_select_authenticated"
  on public.chat_messages for select
  to authenticated
  using (true);
drop policy if exists "chat_insert_own" on public.chat_messages;
create policy "chat_insert_own"
  on public.chat_messages for insert
  to authenticated
  with check (sender_id = auth.uid());
drop policy if exists "chat_delete_own" on public.chat_messages;
create policy "chat_delete_own"
  on public.chat_messages for delete
  to authenticated
  using (sender_id = auth.uid());
drop policy if exists "chat_update_read_receipt" on public.chat_messages;
create policy "chat_update_read_receipt"
  on public.chat_messages for update
  to authenticated
  using (recipient_id = auth.uid()) with check (recipient_id = auth.uid());

-- Realtime për read receipts / typing në chat
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'chat_messages'
  ) then
    alter publication supabase_realtime add table public.chat_messages;
  end if;
end $$;

-- Bucket privat për skedarët e dërguar në chat
insert into storage.buckets (id, name, public)
values ('chat-files', 'chat-files', false)
on conflict (id) do nothing;

drop policy if exists "chat_files_select_authenticated" on storage.objects;
create policy "chat_files_select_authenticated"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'chat-files');
drop policy if exists "chat_files_insert_own_folder" on storage.objects;
create policy "chat_files_insert_own_folder"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'chat-files' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "chat_files_delete_own_folder" on storage.objects;
create policy "chat_files_delete_own_folder"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'chat-files' and (storage.foldername(name))[1] = auth.uid()::text);
