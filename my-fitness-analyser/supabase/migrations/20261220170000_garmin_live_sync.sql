begin;

create table public.garmin_live_state (
  owner_id uuid primary key references public.fitness_garmin_credentials(owner_id) on delete cascade,
  checked_at timestamptz,
  changed_at timestamptz,
  activity_id text,
  revision bigint not null default 0,
  metadata jsonb not null default '{}',
  blocked_until timestamptz not null default '-infinity',
  blocked_reason text,
  bearer text,
  bearer_until timestamptz,
  last_nudge timestamptz not null default '-infinity'
);

create table public.garmin_live_tasks (
  id uuid unique not null default gen_random_uuid(),
  owner_id uuid not null references public.garmin_live_state on delete cascade,
  kind text not null check(kind in ('recent','fit','history','recovery')),
  due_at timestamptz not null,
  dispatched_at timestamptz,
  ticket uuid,
  lease uuid,
  lease_until timestamptz,
  failures integer not null default 0,
  status text,
  cursor jsonb,
  primary key(owner_id,kind)
);

create table public.garmin_live_inbox (
  owner_id uuid not null references public.garmin_live_state on delete cascade,
  provider_id text not null check(provider_id ~ '^[1-9][0-9]{0,15}$'),
  signature text,
  saved_signature text,
  saved boolean not null default false,
  summary jsonb,
  recent boolean not null default false,
  due_at timestamptz not null default now(),
  failures integer not null default 0,
  status text,
  primary key(owner_id,provider_id)
);
create index garmin_live_waiting on public.garmin_live_inbox(owner_id,due_at) where summary is not null;

-- Preserve legacy IDs and originals while writing new recordings individually.
-- A null recording hides a legacy alias merged into another recording.
create function public.project_garmin_live_recording(activity_id text,recording jsonb) returns jsonb
language sql immutable set search_path='' as $$
  select public.project_training_library(jsonb_build_object('activities',jsonb_build_object(activity_id,recording)))
    -> 'activities' -> activity_id
$$;
create table public.fitness_garmin_recordings (
  owner_id uuid not null references public.fitness_owners on delete cascade,
  activity_id text not null,
  recording jsonb,
  summary jsonb generated always as (public.project_garmin_live_recording(activity_id,recording)) stored,
  source_hash text generated always as (recording->>'sourceHash') stored,
  feedback jsonb,
  primary key(owner_id,activity_id)
);
create index fitness_garmin_source_hash on public.fitness_garmin_recordings(owner_id,source_hash);
alter table public.fitness_garmin_recordings enable row level security;
revoke all on public.fitness_garmin_recordings from public,anon,authenticated;
grant select on public.fitness_garmin_recordings to authenticated;
create policy own_garmin_recordings on public.fitness_garmin_recordings for select to authenticated
  using(owner_id=(select auth.uid()));

alter table public.garmin_live_state enable row level security;
alter table public.garmin_live_tasks enable row level security;
alter table public.garmin_live_inbox enable row level security;
revoke all on public.garmin_live_state,public.garmin_live_tasks,public.garmin_live_inbox from public,anon,authenticated;

insert into public.garmin_live_state(owner_id,checked_at,changed_at,activity_id)
select c.owner_id,(l.garmin_job->>'lastSuccessAt')::timestamptz,(l.garmin_job->>'changedAt')::timestamptz,l.garmin_job->>'activityId'
from public.fitness_garmin_credentials c left join public.fitness_sync_leases l using(owner_id);

insert into public.garmin_live_tasks(owner_id,kind,due_at)
select owner_id,k.kind,now()+k.delay from public.garmin_live_state cross join
  (values ('recent',interval '0'),('fit',interval '0'),('history',interval '10 minutes'),('recovery',interval '2 minutes')) k(kind,delay);

-- Record already imported aliases once. Routine discovery reads this small index.
insert into public.garmin_live_inbox(owner_id,provider_id,saved_signature,saved)
select distinct on(l.owner_id,a.value#>>'{provider,id}')
  l.owner_id,a.value#>>'{provider,id}',a.value#>>'{provider,detail,listSignature}',true
from public.fitness_libraries l join public.garmin_live_state s using(owner_id)
cross join lateral jsonb_each(l.state->'activities') a
where a.value#>>'{provider,id}' ~ '^[1-9][0-9]{0,15}$'
order by l.owner_id,a.value#>>'{provider,id}',a.key;

create function public.reset_garmin_live_connection() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into public.garmin_live_state(owner_id) values(new.owner_id) on conflict do nothing;
  insert into public.garmin_live_tasks(owner_id,kind,due_at)
  select new.owner_id,k.kind,now()+k.delay from
    (values ('recent',interval '0'),('fit',interval '0'),('history',interval '10 minutes'),('recovery',interval '2 minutes')) k(kind,delay)
  on conflict(owner_id,kind) do update set due_at=excluded.due_at,dispatched_at=null,ticket=null,
    lease=null,lease_until=null,failures=0,status=null,cursor=null;
  update public.garmin_live_state set blocked_until='-infinity',blocked_reason=null,bearer=null,bearer_until=null,
    checked_at=null,last_nudge='-infinity' where owner_id=new.owner_id;
  delete from public.garmin_live_inbox where owner_id=new.owner_id and not saved;
  update public.garmin_live_inbox set summary=null where owner_id=new.owner_id and summary is not null;
  return new;
end $$;
create trigger reset_garmin_live_connection after insert or update of envelope on public.fitness_garmin_credentials
for each row execute function public.reset_garmin_live_connection();

create function public.dispatch_garmin_live(member uuid default null) returns integer
language plpgsql security definer set search_path='' as $$
declare base text; task record; sent integer:=0;
begin
  select origin into base from public.training_worker_config where singleton;
  if base is null then return 0; end if;
  for task in
    select t.id,gen_random_uuid() as nonce from public.garmin_live_tasks t join public.garmin_live_state s using(owner_id)
    where (member is null or t.owner_id=member) and s.blocked_until<=now() and t.due_at<=now()
      and (t.lease_until is null or t.lease_until<=now())
      and (t.dispatched_at is null or t.dispatched_at<=now()-interval '15 seconds')
      and (t.kind<>'fit' or exists(select 1 from public.garmin_live_inbox i
        where i.owner_id=t.owner_id and i.summary is not null and i.due_at<=now()))
    order by case t.kind when 'recent' then 0 when 'fit' then 1 else 2 end,t.due_at
    limit 8 for update of t skip locked
  loop
    perform net.http_post(url:=base||'/api/garmin-worker',
      body:=jsonb_build_object('version',2,'id',task.id,'capability',task.nonce),timeout_milliseconds:=130000);
    update public.garmin_live_tasks set ticket=task.nonce,dispatched_at=now(),lease=null,lease_until=null where id=task.id;
    sent:=sent+1;
  end loop;
  return sent;
end $$;

create function public.garmin_live_status(nudge boolean,manual boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare member uuid:=auth.uid(); state public.garmin_live_state%rowtype; task public.garmin_live_tasks%rowtype;
  active boolean; waiting jsonb; result_status text; delay integer;
begin
  if member is null or not exists(select 1 from public.fitness_owners where owner_id=member) then raise insufficient_privilege; end if;
  select * into state from public.garmin_live_state where owner_id=member;
  if not found then return jsonb_build_object('status','disconnected'); end if;
  if nudge and state.blocked_until<=now() then
    update public.garmin_live_tasks set due_at=least(due_at,now()) where owner_id=member and kind='recent'
      and (lease_until is null or lease_until<=now()) and dispatched_at is null
      and (manual and state.last_nudge<now()-interval '5 seconds'
        or (status is null or status='current') and coalesce(state.checked_at,'-infinity')<=now()-interval '15 seconds');
    if found and manual then update public.garmin_live_state set last_nudge=now() where owner_id=member; end if;
    perform public.dispatch_garmin_live(member);
  end if;
  select * into strict task from public.garmin_live_tasks where owner_id=member and kind='recent';
  active:=task.lease_until>now() or task.dispatched_at>now()-interval '15 seconds';
  select coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) into waiting from (
    select i.summary->>'activityName' as title, i.summary->>'startTimeLocal' as "startedAt",
      i.summary->>'type' as kind,i.summary->'distance' as distance,i.summary->'duration' as duration,
      coalesce(i.status,'processing') as status
    from public.garmin_live_inbox i where i.owner_id=member and i.recent and not i.saved and i.summary is not null
    order by i.summary->>'startTimeLocal' desc limit 3
  ) q;
  result_status:=case when state.blocked_until>now() then state.blocked_reason
    when active or state.checked_at is null and task.status is null then 'checking' else coalesce(task.status,'current') end;
  delay:=case when result_status='reconnect' then 60
    when result_status='rate-limited' then greatest(5,ceil(extract(epoch from state.blocked_until-now()))::int)
    when result_status='checking' or jsonb_array_length(waiting)>0 then 2
    else 45 end;
  return jsonb_build_object('status',result_status,'phase',case when task.lease_until>now() then 'activities' else 'queued' end,
    'pending',result_status='checking' or jsonb_array_length(waiting)>0,'retryIn',delay,'pendingActivities',waiting,
    'lastSuccessAt',state.checked_at,'changedAt',state.changed_at,'activityId',state.activity_id);
end $$;

create function public.take_garmin_live_task(task_id uuid,nonce uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare task public.garmin_live_tasks%rowtype; state public.garmin_live_state%rowtype; item jsonb;
begin
  update public.garmin_live_tasks t set ticket=null,lease=gen_random_uuid(),lease_until=now()+interval '2 minutes'
  where t.id=task_id and ticket=nonce and due_at<=now() and (lease_until is null or lease_until<=now())
    and exists(select 1 from public.garmin_live_state s where s.owner_id=t.owner_id and s.blocked_until<=now())
  returning * into task;
  if not found then return null; end if;
  select * into strict state from public.garmin_live_state where owner_id=task.owner_id;
  if task.kind='fit' then
    select jsonb_build_object('id',i.provider_id,'signature',i.signature,'summary',i.summary,'failures',i.failures) into item
    from public.garmin_live_inbox i where owner_id=task.owner_id and summary is not null and due_at<=now()
    order by recent desc,summary->>'startTimeLocal' desc limit 1;
  end if;
  return jsonb_build_object('owner',task.owner_id,'kind',task.kind,'lease',task.lease,'envelope',
    (select envelope from public.fitness_garmin_credentials where owner_id=task.owner_id),
    'timezone',(select timezone from public.fitness_profiles where owner_id=task.owner_id),
    'bearer',case when state.bearer_until>now() then state.bearer end,'cursor',task.cursor,'item',item);
end $$;

create function public.garmin_live_owner(task_id uuid,worker_lease uuid) returns uuid
language sql stable security definer set search_path='' as $$
  select owner_id from public.garmin_live_tasks where id=task_id and lease=worker_lease and lease_until>now()
    and kind in ('fit','recovery')
$$;

create function public.read_garmin_live_library(task_id uuid,worker_lease uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare member uuid:=public.garmin_live_owner(task_id,worker_lease); legacy jsonb; data jsonb; live public.garmin_live_state%rowtype;
  overlays record; previous_claim text:=current_setting('request.jwt.claim.sub',true);
begin
  if member is null then raise insufficient_privilege; end if;
  perform set_config('request.jwt.claim.sub',member::text,true);
  legacy:=public.garmin_sync_snapshot();
  perform set_config('request.jwt.claim.sub',coalesce(previous_claim,''),true);
  select * into strict live from public.garmin_live_state where owner_id=member;
  select array_agg(activity_id) as ids,
    jsonb_object_agg(activity_id,jsonb_build_object('id',activity_id,'sourceHash',source_hash,'provider',
      jsonb_build_object('id',recording#>'{provider,id}','detail',jsonb_build_object(
        'listSignature',recording#>'{provider,detail,listSignature}',
        'coachingAnalytics',recording#>'{provider,detail,coachingAnalytics}')))) filter(where recording is not null) as activities,
    jsonb_object_agg(activity_id,feedback) filter(where feedback is not null) as notes,
    jsonb_object_agg(source_hash,jsonb_build_object('key',member::text||'/originals/'||source_hash||'.fit'))
      filter(where source_hash is not null) as originals
  into overlays from public.fitness_garmin_recordings where owner_id=member;
  data:=coalesce(legacy->'state','{}'::jsonb)||live.metadata||jsonb_build_object(
    'activities',(coalesce(legacy#>'{state,activities}','{}')-coalesce(overlays.ids,'{}'))||coalesce(overlays.activities,'{}'),
    'feedback',(coalesce(legacy#>'{state,feedback}','{}')-coalesce(overlays.ids,'{}'))||coalesce(overlays.notes,'{}'),
    'originals',coalesce(legacy#>'{state,originals}','{}')||coalesce(overlays.originals,'{}'));
  return jsonb_build_object('revision',coalesce(legacy->>'revision','0')||':'||live.revision,'state',data);
end $$;

create function public.commit_garmin_live_library(task_id uuid,worker_lease uuid,expected_revision text,
  changed_activities jsonb,removed_activities text[],changed_feedback jsonb,removed_feedback text[],new_originals jsonb,sync_metadata jsonb)
returns boolean language plpgsql security definer set search_path='' set statement_timeout='15s' as $$
declare member uuid; live_rev bigint; legacy_rev bigint; latest text;
begin
  -- Serialize against connection replacement and lease recovery for the commit.
  select owner_id into member from public.garmin_live_tasks where id=task_id and lease=worker_lease
    and lease_until>now() and kind in ('fit','recovery') for update;
  if member is null then raise insufficient_privilege; end if;
  select revision into strict live_rev from public.garmin_live_state where owner_id=member for update;
  select revision into legacy_rev from public.fitness_libraries where owner_id=member for update;
  if expected_revision is distinct from coalesce(legacy_rev,0)||':'||live_rev then
    raise exception 'Concurrent Garmin save' using errcode='PT409';
  end if;
  insert into public.fitness_garmin_recordings as recordings(owner_id,activity_id,recording,feedback)
  select member,a.key,a.value,coalesce(changed_feedback->a.key,
    (select state#>array['feedback',a.key] from public.fitness_libraries where owner_id=member))
  from jsonb_each(changed_activities) a
  union all select member,r,null,null from unnest(removed_activities) r
  on conflict(owner_id,activity_id) do update set recording=excluded.recording,
    feedback=case when excluded.recording is null then null else coalesce(changed_feedback->excluded.activity_id,recordings.feedback) end;
  select key into latest from jsonb_object_keys(changed_activities) key limit 1;
  update public.garmin_live_state set revision=revision+1,metadata=metadata||sync_metadata,
    changed_at=case when latest is not null then clock_timestamp() else changed_at end,
    activity_id=coalesce(latest,activity_id) where owner_id=member;
  return true;
end $$;

create function public.save_garmin_live_feedback(target_activity text,expected_revision bigint,new_state jsonb)
returns bigint language plpgsql security definer set search_path='' as $$
declare member uuid:=auth.uid(); row public.fitness_garmin_recordings%rowtype; revision bigint;
begin
  if member is null then raise insufficient_privilege; end if;
  perform 1 from public.garmin_live_state where owner_id=member for update;
  select * into row from public.fitness_garmin_recordings where owner_id=member and activity_id=target_activity for update;
  if not found then return public.save_legacy_activity_feedback(target_activity,expected_revision,new_state); end if;
  if row.recording is null then raise exception 'Session not found' using errcode='PT404'; end if;
  if expected_revision is null or expected_revision<0 or jsonb_typeof(new_state) is distinct from 'object'
    or new_state->>'complete' is distinct from 'true' or pg_column_size(new_state)>8192 then
    raise exception 'Invalid check-in' using errcode='PT400';
  end if;
  revision:=coalesce((row.feedback->>'revision')::bigint,0)+1;
  if revision<>expected_revision+1 then raise exception 'Concurrent check-in' using errcode='PT409'; end if;
  update public.fitness_garmin_recordings set feedback=new_state||jsonb_build_object('revision',revision)
    where owner_id=member and activity_id=target_activity;
  update public.garmin_live_state set revision=garmin_live_state.revision+1 where owner_id=member;
  return revision;
end $$;

create function public.garmin_live_metadata() returns jsonb
language sql stable security definer set search_path='' as $$
  select metadata||jsonb_build_object('garminSync',jsonb_build_object('lastSuccessAt',checked_at))
  from public.garmin_live_state where owner_id=(select auth.uid())
$$;

alter function public.training_light_snapshot() rename to training_light_snapshot_before_garmin_live;
create function public.training_light_snapshot() returns jsonb
language sql stable security invoker set search_path='' as $$
  select snapshot||jsonb_build_object('legacy',coalesce(nullif(snapshot->'legacy','null'),'{}')||jsonb_build_object(
    'activities',(coalesce(nullif(snapshot#>'{legacy,activities}','null'),'{}')-coalesce(r.ids,'{}'))||coalesce(r.activities,'{}'),
    'feedback',(coalesce(nullif(snapshot#>'{legacy,feedback}','null'),'{}')-coalesce(r.ids,'{}'))||coalesce(r.notes,'{}'),
    'lastSync',coalesce(public.garmin_live_metadata()#>'{garminSync,lastSuccessAt}',snapshot#>'{legacy,lastSync}')))
  from public.training_light_snapshot_before_garmin_live() snapshot
  cross join lateral (select array_agg(activity_id) as ids,
    jsonb_object_agg(activity_id,summary) filter(where summary is not null) as activities,
    jsonb_object_agg(activity_id,jsonb_build_object('complete',feedback->'complete')) filter(where feedback is not null) as notes
    from public.fitness_garmin_recordings where owner_id=(select auth.uid())) r
$$;

-- Storage can only read back or insert a FIT in the member folder while its
-- enrichment lease is valid. It cannot update or remove any object.
create function public.garmin_live_fit_object(object_name text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.garmin_live_tasks where kind='fit' and lease_until>now()
    and lease::text=nullif(current_setting('request.headers',true),'')::jsonb->>'x-garmin-fit-lease'
    and owner_id::text=split_part(object_name,'/',1)
    and object_name ~ '^[0-9a-f-]{36}/originals/[0-9a-f]{64}\.fit$')
$$;
create policy garmin_live_fit_read on storage.objects for select to anon
  using(bucket_id='fitness-private' and public.garmin_live_fit_object(name));
create policy garmin_live_fit_write on storage.objects for insert to anon
  with check(bucket_id='fitness-private' and public.garmin_live_fit_object(name));

create function public.finish_garmin_live_task(task_id uuid,worker_lease uuid,result jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare task public.garmin_live_tasks%rowtype; outcome text:=result->>'status';
  pause_secs integer; retry_secs integer:=least(greatest(coalesce((result->>'retryAfter')::int,0),0),86400);
begin
  select * into task from public.garmin_live_tasks where id=task_id and lease=worker_lease and lease_until>now() for update;
  if not found then return false; end if;
  pause_secs:=case task.kind when 'recent' then 60 when 'history' then 43200 when 'recovery' then 3600 else 0 end;
  if outcome in ('rate-limited','reconnect') then
    update public.garmin_live_state set blocked_reason=case when blocked_until='infinity' then blocked_reason else outcome end,
      blocked_until=greatest(blocked_until,case when outcome='reconnect' then 'infinity'::timestamptz
        else now()+make_interval(secs=>greatest(300,retry_secs)) end),
      bearer=case when outcome='reconnect' then null else bearer end where owner_id=task.owner_id;
  elsif result ? 'bearer' then
    update public.garmin_live_state set bearer=result->>'bearer',bearer_until=now()+interval '50 minutes'
      where owner_id=task.owner_id and blocked_reason is distinct from 'reconnect';
  end if;
  if outcome='current' and task.kind in ('recent','history') then
    insert into public.garmin_live_inbox as inbox(owner_id,provider_id,signature,summary,recent)
    select task.owner_id,v.id,v.signature,v.summary,task.kind='recent'
    from jsonb_to_recordset(result->'items') as v(id text,signature text,summary jsonb)
    on conflict(owner_id,provider_id) do update set signature=excluded.signature,summary=excluded.summary,
      recent=inbox.recent or excluded.recent, due_at=case when inbox.signature is distinct from excluded.signature then now() else inbox.due_at end,
      status=case when inbox.signature is distinct from excluded.signature then null else inbox.status end,
      failures=case when inbox.signature is distinct from excluded.signature then 0 else inbox.failures end
    where (not inbox.saved or inbox.saved_signature is distinct from excluded.signature)
      and (inbox.signature is distinct from excluded.signature or inbox.summary is null or excluded.recent and not inbox.recent);
    if task.kind='recent' then
      update public.garmin_live_state set checked_at=now() where owner_id=task.owner_id;
    elsif result->'cursor' is not null then pause_secs:=10;
    end if;
  elsif task.kind='fit' and result ? 'item' then
    if outcome='current' then
      update public.garmin_live_inbox set saved=true,saved_signature=signature,summary=null,failures=0,status=null
      where owner_id=task.owner_id and provider_id=result->'item'->>'id' and signature=result->'item'->>'signature';
    else
      update public.garmin_live_inbox set failures=least(failures+1,10),status=outcome,
        due_at=now()+make_interval(secs=>greatest(retry_secs,case when outcome='original-pending'
          then least(600,10*2^least(failures,6))::int else least(3600,30*2^least(failures,7))::int end))
      where owner_id=task.owner_id and provider_id=result->'item'->>'id' and signature=result->'item'->>'signature';
    end if;
  elsif outcome<>'current' then pause_secs:=greatest(30,least(600,30*2^least(task.failures,5))::int);
  end if;
  update public.garmin_live_tasks set due_at=now()+make_interval(secs=>pause_secs),ticket=null,
    dispatched_at=null,lease=null,lease_until=null,failures=case when outcome='current' then 0 else least(failures+1,10) end,
    status=outcome,cursor=case when outcome='current' then result->'cursor' else cursor end where id=task_id;
  if task.kind in ('recent','history','fit') then perform public.dispatch_garmin_live(task.owner_id); end if;
  return true;
end $$;

revoke all on function public.project_garmin_live_recording(text,jsonb),public.reset_garmin_live_connection(),public.dispatch_garmin_live(uuid),
  public.garmin_live_status(boolean,boolean),public.take_garmin_live_task(uuid,uuid),public.garmin_live_owner(uuid,uuid),
  public.read_garmin_live_library(uuid,uuid),public.garmin_live_fit_object(text),
  public.commit_garmin_live_library(uuid,uuid,text,jsonb,text[],jsonb,text[],jsonb,jsonb),public.finish_garmin_live_task(uuid,uuid,jsonb),
  public.garmin_live_metadata(),public.save_garmin_live_feedback(text,bigint,jsonb),public.training_light_snapshot()
  from public,anon,authenticated;
grant execute on function public.garmin_live_status(boolean,boolean),public.garmin_live_metadata(),
  public.save_garmin_live_feedback(text,bigint,jsonb),public.training_light_snapshot() to authenticated;
grant execute on function public.take_garmin_live_task(uuid,uuid),public.read_garmin_live_library(uuid,uuid),
  public.garmin_live_fit_object(text),public.commit_garmin_live_library(uuid,uuid,text,jsonb,text[],jsonb,text[],jsonb,jsonb),
  public.finish_garmin_live_task(uuid,uuid,jsonb) to anon;

notify pgrst,'reload schema';
commit;
