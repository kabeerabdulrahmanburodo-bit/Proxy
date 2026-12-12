-- Trusted moderation queue and audited video takedown decisions.
-- Mobile clients can submit reports but cannot read reports, assign moderators,
-- or change video visibility through this workflow.

create table if not exists public.video_moderators (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid
);

alter table public.video_moderators enable row level security;
revoke all on table public.video_moderators from public, anon, authenticated, service_role;
grant select on table public.video_moderators to service_role;

create table if not exists public.video_moderation_actions (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null unique,
  video_id uuid not null,
  moderator_id uuid not null,
  decision text not null check (decision in ('remove', 'dismiss')),
  note text check (note is null or char_length(note) <= 500),
  previous_visibility text not null check (previous_visibility in ('public', 'followers', 'private')),
  resulting_visibility text not null check (resulting_visibility in ('public', 'followers', 'private')),
  created_at timestamptz not null default now()
);

create index if not exists video_moderation_actions_video_created_idx
  on public.video_moderation_actions(video_id, created_at desc);

alter table public.video_moderation_actions enable row level security;
revoke all on table public.video_moderation_actions from public, anon, authenticated, service_role;
grant select on table public.video_moderation_actions to service_role;

-- The service-only Edge Function reads creator metadata and signs private media
-- after verifying both the caller's JWT and active moderator membership.
grant select on table public.profiles, public.videos to service_role;

create or replace function public.resolve_video_report(
  p_report_id uuid,
  p_moderator_id uuid,
  p_decision text,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  target_video_id uuid;
  current_status text;
  current_visibility text;
  previous_decision text;
  clean_note text := nullif(btrim(p_note), '');
  next_status text;
  next_visibility text;
begin
  if p_report_id is null or p_moderator_id is null then
    raise exception 'A report and moderator are required';
  end if;
  if p_decision is null or p_decision not in ('remove', 'dismiss') then
    raise exception 'Choose a valid moderation decision';
  end if;
  if char_length(coalesce(clean_note, '')) > 500 then
    raise exception 'Moderation notes must be 500 characters or fewer';
  end if;
  if not exists (
    select 1 from public.video_moderators m
    where m.user_id = p_moderator_id and m.active
  ) then
    raise exception 'Active moderator access is required';
  end if;

  -- Serialize decisions for one report. A repeated identical decision is safe
  -- to retry; a conflicting decision must be reviewed by a moderator.
  select r.video_id, r.status
  into target_video_id, current_status
  from public.video_reports r
  where r.id = p_report_id
  for update;

  if not found then
    raise exception 'Report not found';
  end if;

  select v.visibility
  into current_visibility
  from public.videos v
  where v.id = target_video_id
  for update;

  if not found then
    raise exception 'Reported video is no longer available';
  end if;

  if current_status <> 'pending' then
    select a.decision, a.resulting_visibility
    into previous_decision, current_visibility
    from public.video_moderation_actions a
    where a.report_id = p_report_id;

    if found and previous_decision = p_decision then
      return jsonb_build_object(
        'report_id', p_report_id,
        'video_id', target_video_id,
        'status', current_status,
        'visibility', current_visibility,
        'idempotent', true
      );
    end if;
    raise exception 'This report has already been resolved';
  end if;

  next_visibility := current_visibility;
  if p_decision = 'remove' then
    next_visibility := 'private';
    next_status := 'actioned';
    update public.videos
    set visibility = 'private'
    where id = target_video_id;
  else
    next_status := 'dismissed';
  end if;

  insert into public.video_moderation_actions (
    report_id, video_id, moderator_id, decision, note,
    previous_visibility, resulting_visibility
  ) values (
    p_report_id, target_video_id, p_moderator_id, p_decision, clean_note,
    current_visibility, next_visibility
  );

  update public.video_reports
  set status = next_status
  where id = p_report_id;

  return jsonb_build_object(
    'report_id', p_report_id,
    'video_id', target_video_id,
    'status', next_status,
    'visibility', next_visibility,
    'idempotent', false
  );
end;
$$;

revoke all on function public.resolve_video_report(uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.resolve_video_report(uuid, uuid, text, text)
  to service_role;
