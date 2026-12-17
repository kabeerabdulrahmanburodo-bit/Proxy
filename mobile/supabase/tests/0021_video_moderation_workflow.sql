\set ON_ERROR_STOP on

-- Reuse the isolated reporting/blocking fixture, then exercise trusted review.
\ir 0014_video_safety_controls.sql
\ir ../migrations/0021_video_moderation_workflow.sql

-- Supabase's service_role bypasses RLS. Mirror that property in this isolated fixture.
alter role service_role bypassrls;

insert into public.profiles(id, username, avatar_url) values
  ('00000000-0000-0000-0000-000000000005', 'moderator', null),
  ('00000000-0000-0000-0000-000000000006', 'second_viewer', null);

insert into public.videos(id,user_id,caption,video_url,thumbnail_url,visibility,created_at)
values (
  '10000000-0000-0000-0000-000000000006',
  '00000000-0000-0000-0000-000000000004',
  'dismiss target',
  '00000000-0000-0000-0000-000000000004/dismiss.mp4',
  null,
  'public',
  now()
);

insert into public.video_moderators(user_id, active)
values ('00000000-0000-0000-0000-000000000005', true);

set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000006';
set role authenticated;
select public.report_video('10000000-0000-0000-0000-000000000003', 'spam', 'Review this clip');
select public.report_video('10000000-0000-0000-0000-000000000006', 'other', null);
reset role;

do $$
begin
  if has_table_privilege('authenticated', 'public.video_moderators', 'SELECT')
     or has_table_privilege('authenticated', 'public.video_moderators', 'INSERT')
     or has_table_privilege('authenticated', 'public.video_moderation_actions', 'SELECT')
     or has_table_privilege('authenticated', 'public.video_moderation_actions', 'INSERT') then
    raise exception 'Mobile clients must not read or write moderator membership or audit rows';
  end if;
  if not has_table_privilege('service_role', 'public.video_moderators', 'SELECT')
     or not has_table_privilege('service_role', 'public.video_moderation_actions', 'SELECT') then
    raise exception 'The trusted server must be able to verify moderators and inspect audit rows';
  end if;
  if has_table_privilege('service_role', 'public.video_moderation_actions', 'INSERT')
     or has_table_privilege('service_role', 'public.video_moderation_actions', 'UPDATE')
     or has_table_privilege('service_role', 'public.video_moderation_actions', 'DELETE') then
    raise exception 'Audit rows must only be written by the SECURITY DEFINER resolver';
  end if;
  if has_function_privilege('anon', 'public.resolve_video_report(uuid,uuid,text,text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.resolve_video_report(uuid,uuid,text,text)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.resolve_video_report(uuid,uuid,text,text)', 'EXECUTE') then
    raise exception 'Only the trusted service role may execute the report resolver';
  end if;
end;
$$;

set role service_role;
do $$
declare
  remove_report uuid;
  dismiss_report uuid;
  result jsonb;
  action_count integer;
begin
  select id into remove_report
  from public.video_reports
  where reporter_id = '00000000-0000-0000-0000-000000000006'
    and video_id = '10000000-0000-0000-0000-000000000003';

  select id into dismiss_report
  from public.video_reports
  where reporter_id = '00000000-0000-0000-0000-000000000006'
    and video_id = '10000000-0000-0000-0000-000000000006';

  if remove_report is null or dismiss_report is null then
    raise exception 'Expected both moderation report fixtures to exist';
  end if;

  begin
    perform public.resolve_video_report(
      dismiss_report,
      '00000000-0000-0000-0000-000000000006',
      'dismiss',
      null
    );
    raise exception 'Expected non-moderator resolution to be rejected';
  exception when raise_exception then
    if sqlerrm = 'Expected non-moderator resolution to be rejected' then raise; end if;
  end;

  result := public.resolve_video_report(
    remove_report,
    '00000000-0000-0000-0000-000000000005',
    'remove',
    'Confirmed policy violation'
  );
  if result->>'status' <> 'actioned'
     or result->>'visibility' <> 'private'
     or result->>'idempotent' <> 'false' then
    raise exception 'Remove decision must privately hide the video and action its report';
  end if;

  result := public.resolve_video_report(
    remove_report,
    '00000000-0000-0000-0000-000000000005',
    'remove',
    'Retry'
  );
  if result->>'idempotent' <> 'true' then
    raise exception 'Repeating the same decision must be idempotent';
  end if;

  select count(*) into action_count
  from public.video_moderation_actions
  where report_id = remove_report;
  if action_count <> 1 then
    raise exception 'Idempotent retries must not duplicate the audit record';
  end if;

  begin
    perform public.resolve_video_report(
      remove_report,
      '00000000-0000-0000-0000-000000000005',
      'dismiss',
      null
    );
    raise exception 'Expected conflicting decision to be rejected';
  exception when raise_exception then
    if sqlerrm = 'Expected conflicting decision to be rejected' then raise; end if;
  end;

  result := public.resolve_video_report(
    dismiss_report,
    '00000000-0000-0000-0000-000000000005',
    'dismiss',
    'No policy violation found'
  );
  if result->>'status' <> 'dismissed'
     or result->>'visibility' <> 'public' then
    raise exception 'Dismiss must preserve the video''s existing visibility';
  end if;
end;
$$;
reset role;

do $$
declare
  report_status text;
  video_visibility text;
  action_count integer;
begin
  select status into report_status
  from public.video_reports
  where reporter_id = '00000000-0000-0000-0000-000000000006'
    and video_id = '10000000-0000-0000-0000-000000000003';
  select visibility into video_visibility
  from public.videos where id = '10000000-0000-0000-0000-000000000003';
  if report_status <> 'actioned' or video_visibility <> 'private' then
    raise exception 'Removal must be persisted as an actioned report and private video';
  end if;

  select status into report_status
  from public.video_reports
  where reporter_id = '00000000-0000-0000-0000-000000000006'
    and video_id = '10000000-0000-0000-0000-000000000006';
  select visibility into video_visibility
  from public.videos where id = '10000000-0000-0000-0000-000000000006';
  if report_status <> 'dismissed' or video_visibility <> 'public' then
    raise exception 'Dismissal must preserve the video and close only its report';
  end if;

  select count(*) into action_count
  from public.video_moderation_actions;
  if action_count <> 2 then
    raise exception 'Expected one immutable audit row per resolved report';
  end if;
end;
$$;

select '0021 video moderation workflow SQL checks passed' as result;
