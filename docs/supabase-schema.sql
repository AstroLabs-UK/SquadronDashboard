-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- The dashboard writes with the SERVICE key (server side only). Row Level Security is switched on
-- with no policies, so the public anon key can read or write nothing.

create table if not exists public.awards (
  id             text primary key,            -- the dashboard's award id (dedupes retries)
  name           text not null,
  category_id    text not null,
  category_label text,
  points         integer not null,
  reason         text,
  created_at     timestamptz not null,
  device         text,
  received_at    timestamptz not null default now()
);

create index if not exists awards_name_idx on public.awards (name);
create index if not exists awards_created_idx on public.awards (created_at);

alter table public.awards enable row level security;
