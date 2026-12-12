-- Enable live INSERT notifications for comments without changing comment or video RLS.
-- Supabase Realtime still evaluates the subscriber's SELECT policy for each row.
create index if not exists comments_video_created_id_idx
  on public.comments (video_id, created_at desc, id desc);

do $$
begin
  if not exists (
    select 1
    from pg_publication
    where pubname = 'supabase_realtime'
  ) then
    raise exception 'The supabase_realtime publication is missing; enable Supabase Realtime before applying migration 0020';
  end if;

  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'comments'
  ) then
    alter publication supabase_realtime add table public.comments;
  end if;
end;
$$;
