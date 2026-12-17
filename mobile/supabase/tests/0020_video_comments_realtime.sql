\set ON_ERROR_STOP on

-- Minimal PostgreSQL 16 fixture for the idempotent comments Realtime migration.
create role authenticated nologin;
create table public.comments (
  id uuid primary key,
  video_id uuid not null,
  user_id uuid not null,
  body text not null,
  created_at timestamptz not null default now()
);
alter table public.comments enable row level security;
create policy "Comments readable for visible videos"
  on public.comments for select to authenticated using (true);
create publication supabase_realtime;

\ir ../migrations/0020_video_comments_realtime.sql
\ir ../migrations/0020_video_comments_realtime.sql

do $$
declare
  comments_oid oid := 'public.comments'::regclass;
  rls_enabled boolean;
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'comments'
  ) then
    raise exception 'comments was not added to supabase_realtime';
  end if;

  select relrowsecurity into rls_enabled
  from pg_class where oid = comments_oid;
  if not coalesce(rls_enabled, false) then
    raise exception 'comments row-level security was unexpectedly disabled';
  end if;

  if not exists (
    select 1 from pg_policy
    where polrelid = comments_oid
      and polname = 'Comments readable for visible videos'
      and polcmd = 'r'
      and 'authenticated'::regrole::oid = any(polroles)
  ) then
    raise exception 'the authenticated comments SELECT policy was not preserved';
  end if;

  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and tablename = 'comments'
      and indexname = 'comments_video_created_id_idx'
  ) then
    raise exception 'the comments video/timestamp cursor index is missing';
  end if;
end;
$$;

select 'video comments Realtime migration passed' as result;
