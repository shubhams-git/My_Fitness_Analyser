begin;

create table public.analysis_refresh_policy (
  kind text primary key check(kind in ('training','weight','lift')),
  mode text not null check(mode in ('legacy','recorded','durable')),
  routes text[] not null default '{}' check(routes <@ array['ergo','glm','intellect','liquid']::text[])
);
insert into public.analysis_refresh_policy(kind,mode) values ('training','legacy'),('weight','legacy'),('lift','legacy');

create table public.analysis_refresh_jobs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.fitness_owners on delete cascade,
  kind text not null references public.analysis_refresh_policy,
  evidence_hash text not null check(evidence_hash ~ '^[0-9a-f]{64}$'),
  consent_revision bigint not null,
  revision jsonb not null,
  input jsonb,
  signature text,
  state text not null default 'queued' check(state in ('queued','running','ready','recorded','cancelled')),
  reason text,
  attempts jsonb not null default '[]',
  reserved_routes text[] not null default '{}',
  ticket uuid,
  lease uuid,
  lease_until timestamptz,
  dispatched_at timestamptz,
  started_at timestamptz not null default now(),
  deadline timestamptz not null default now()+interval '90 seconds',
  finished_at timestamptz
);
create unique index one_live_analysis_refresh on public.analysis_refresh_jobs(owner_id,kind) where input is not null;
create index analysis_refresh_owner_status on public.analysis_refresh_jobs(owner_id,kind,started_at desc);
create index analysis_refresh_runnable on public.analysis_refresh_jobs(deadline) where input is not null;

create table public.analysis_refresh_results (
  owner_id uuid not null references public.fitness_owners on delete cascade,
  kind text not null references public.analysis_refresh_policy,
  evidence_hash text not null,
  consent_revision bigint not null,
  result jsonb not null,
  primary key(owner_id,kind)
);

create table public.analysis_route_health (
  route text primary key check(route in ('ergo','glm','intellect','liquid')),
  retry_at timestamptz not null,
  outcome text not null
);

alter table public.analysis_refresh_policy enable row level security;
alter table public.analysis_refresh_jobs enable row level security;
alter table public.analysis_refresh_results enable row level security;
alter table public.analysis_route_health enable row level security;
revoke all on public.analysis_refresh_policy,public.analysis_refresh_jobs,public.analysis_refresh_results,public.analysis_route_health
  from public,anon,authenticated;

-- Only version markers cross the RPC. Read the winning workout object name
-- from Storage, since a workout save can finish before lift extraction starts.
create function public.analysis_source_version(member uuid,subject text) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object(
    'journal',(select revision from public.journal_heads where owner_id=member),
    'day',(now() at time zone coalesce((select timezone from public.fitness_profiles where owner_id=member),'Australia/Sydney'))::date,
    'goals',(select jsonb_object_agg(kind,revision) from
        (select kind,max(revision) revision from public.training_goal_versions where owner_id=member group by kind) goals)) ||
    case when subject='training' then jsonb_build_object(
      'library',(select revision from public.fitness_libraries where owner_id=member),
      'garmin',(select revision from public.garmin_live_state where owner_id=member),
      'zones',(select md5(string_agg(xmin::text,',' order by xmin::text)) from public.training_zone_versions where owner_id=member),
      'workouts',(select max(name) from storage.objects where bucket_id='fitness-private' and name like member::text||'/workouts/%'),
      'planGoal',(select follow_through from public.plan_goal_choices where owner_id=member),
      'lift',(select md5(string_agg(session_key||':'||digest||':'||coalesce(model,''),',' order by session_key)) from public.lift_records where owner_id=member),
      'strength',(select md5(string_agg(xmin::text,',' order by xmin::text)) from public.strength_entries where owner_id=member),
      'activities',(select md5(string_agg(xmin::text,',' order by xmin::text)) from public.activities where owner_id=member),
      'sources',(select md5(string_agg(xmin::text,',' order by xmin::text)) from public.activity_sources where owner_id=member),
      'segments',(select md5(string_agg(xmin::text,',' order by xmin::text)) from public.activity_segments where owner_id=member),
      'feedback',(select md5(string_agg(xmin::text,',' order by xmin::text)) from public.activity_feedback where owner_id=member),
      'timezone',(select timezone from public.fitness_profiles where owner_id=member))
    else '{}'::jsonb end
$$;

create function public.analysis_job_view(j public.analysis_refresh_jobs) returns jsonb
language sql stable set search_path='' as $$
  select case when j.id is null then null else jsonb_build_object('jobId',j.id,'evidenceHash',j.evidence_hash,
    'state',case when j.input is not null and j.deadline<=now() then 'recorded' else j.state end,
    'reason',case when j.input is not null and j.deadline<=now() then 'deadline' else j.reason end,
    'pollAfterMs',2000,'attempts',j.attempts) end
$$;

create function public.analysis_refresh_view(subject text,job_id uuid default null,status_only boolean default false) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('mode',p.mode,'routes',p.routes,
    'revision',case when not status_only and p.mode='durable' then public.analysis_source_version(auth.uid(),subject) end,
    'job',(select public.analysis_job_view(j) from public.analysis_refresh_jobs j
      where j.owner_id=auth.uid() and j.kind=subject and j.consent_revision=a.revision and a.enabled
        and (job_id is null or j.id=job_id) order by j.started_at desc limit 1),
    'saved',case when not status_only and a.enabled and a.disclosure_version='fitness-ai-sharing-v1' then
      (select jsonb_build_object('evidenceHash',r.evidence_hash,'result',r.result) from public.analysis_refresh_results r
       where r.owner_id=auth.uid() and r.kind=subject and r.consent_revision=a.revision) end)
  from public.analysis_refresh_policy p join public.fitness_owners o on o.owner_id=auth.uid()
  left join public.ai_preferences a using(owner_id) where p.kind=subject
$$;

create function public.dispatch_analysis_refresh(member uuid default null) returns integer
language plpgsql security definer set search_path='' as $$
declare base text; j record; sent integer:=0;
begin
  update public.analysis_refresh_jobs set input=null,signature=null,ticket=null,lease=null,lease_until=null,
    state='recorded',reason='deadline',finished_at=now() where input is not null and deadline<=now();
  delete from public.analysis_refresh_jobs where finished_at<now()-interval '30 days';
  select origin into base from public.training_worker_config where singleton;
  if base is null then return 0; end if;
  for j in select q.id,gen_random_uuid() as capability from public.analysis_refresh_jobs q
    join public.analysis_refresh_policy p using(kind)
    where (member is null or q.owner_id=member) and q.input is not null and p.mode='durable' and q.deadline>now()
      and (q.lease_until is null or q.lease_until<=now())
      and (q.dispatched_at is null or q.dispatched_at<=now()-interval '10 seconds')
    order by q.started_at limit 5 for update of q skip locked
  loop
    perform net.http_post(url:=base||'/api/training-worker',body:=jsonb_build_object('version',2,'id',j.id,'capability',j.capability),
      timeout_milliseconds:=90000);
    update public.analysis_refresh_jobs set ticket=j.capability,lease=null,lease_until=null,dispatched_at=now() where id=j.id;
    sent:=sent+1;
  end loop;
  return sent;
end $$;

create function public.enqueue_analysis_refresh(subject text,target_hash text,consent_version bigint,source_version jsonb,
  evidence_input jsonb,signed_input text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare member uuid:=auth.uid(); j public.analysis_refresh_jobs%rowtype;
begin
  if member is null or not public.openrouter_consent(subject,consent_version) or not exists(
    select 1 from public.analysis_refresh_policy where kind=subject and mode='durable' and cardinality(routes)>0) then return null; end if;
  if target_hash is null or jsonb_typeof(evidence_input) is distinct from 'object' or pg_column_size(evidence_input)>65536
    or signed_input is null or signed_input !~ '^[0-9a-f]{64}$' then raise invalid_parameter_value; end if;
  if source_version is distinct from public.analysis_source_version(member,subject) then
    return jsonb_build_object('state','cancelled','reason','evidence-changed');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(member::text||':'||subject,10291));
  if not public.openrouter_consent(subject,consent_version) then return null; end if;
  select * into j from public.analysis_refresh_jobs where owner_id=member and kind=subject and input is not null for update;
  if found then
    if j.deadline>now() and j.evidence_hash=target_hash and j.revision=source_version and j.consent_revision=consent_version then
      return public.analysis_job_view(j);
    end if;
    update public.analysis_refresh_jobs set input=null,signature=null,ticket=null,lease=null,lease_until=null,
      state='cancelled',reason='evidence-changed',finished_at=now() where id=j.id;
  end if;
  select * into j from public.analysis_refresh_jobs where owner_id=member and kind=subject and evidence_hash=target_hash
    and consent_revision=consent_version and revision=source_version and finished_at>now()-interval '20 seconds'
    and state in ('ready','recorded') order by finished_at desc limit 1;
  if found then return public.analysis_job_view(j); end if;
  insert into public.analysis_refresh_jobs(owner_id,kind,evidence_hash,consent_revision,revision,input,signature)
    values(member,subject,target_hash,consent_version,source_version,evidence_input,signed_input) returning * into j;
  begin perform public.dispatch_analysis_refresh(member); exception when others then null; end;
  return public.analysis_job_view(j);
end $$;

create function public.claim_analysis_refresh(job_id uuid,capability uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare j public.analysis_refresh_jobs%rowtype;
begin
  update public.analysis_refresh_jobs set ticket=null,lease=gen_random_uuid(),lease_until=least(deadline,now()+interval '40 seconds'),state='running'
    where id=job_id and ticket=capability and input is not null and deadline>now()
    returning * into j;
  if not found then return null; end if;
  return jsonb_build_object('owner',j.owner_id,'kind',j.kind,'evidenceHash',j.evidence_hash,'consentRevision',j.consent_revision,
    'revision',j.revision,'input',j.input,'signature',j.signature,'lease',j.lease,'deadline',j.deadline,'attempts',j.attempts,
    'reserved',j.reserved_routes,'routes',(select routes from public.analysis_refresh_policy where kind=j.kind and mode='durable'));
end $$;

create function public.analysis_job_allowed(j public.analysis_refresh_jobs) returns boolean
language sql stable set search_path='' as $$
  select j.input is not null and exists(select 1 from public.ai_preferences
    where owner_id=j.owner_id and enabled and revision=j.consent_revision and disclosure_version='fitness-ai-sharing-v1')
    and exists(select 1 from public.analysis_refresh_policy where kind=j.kind and mode='durable')
    and j.revision=public.analysis_source_version(j.owner_id,j.kind)
$$;

create function public.reserve_analysis_attempt(job_id uuid,worker_lease uuid,route_id text,available_usd numeric default null,maximum_usd numeric default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare j public.analysis_refresh_jobs%rowtype;
begin
  select * into j from public.analysis_refresh_jobs where id=job_id and lease=worker_lease and lease_until>now() for update;
  if not found or not public.analysis_job_allowed(j) or route_id=any(j.reserved_routes) or cardinality(j.reserved_routes)>=2
    or not exists(select 1 from public.analysis_refresh_policy where kind=j.kind and mode='durable' and route_id=any(routes))
    or exists(select 1 from public.analysis_route_health where route=route_id and retry_at>now()) then return false; end if;
  if route_id='ergo' then
    if available_usd is null or maximum_usd is null or not (available_usd between 0 and 5 and maximum_usd>0 and maximum_usd<=available_usd)
      then return false; end if;
    perform pg_advisory_xact_lock(hashtext('training-ergo-credit-holds'));
    delete from public.training_ergo_credit_holds where expires_at<=now();
    if (select coalesce(sum(h.maximum_usd),0) from public.training_ergo_credit_holds h)+maximum_usd>available_usd then return false; end if;
    insert into public.training_ergo_credit_holds values (j.lease,maximum_usd,now()+interval '10 minutes');
  end if;
  update public.analysis_refresh_jobs set reserved_routes=array_append(reserved_routes,route_id),
    lease_until=least(deadline,now()+interval '55 seconds') where id=j.id;
  return true;
end $$;

create function public.analysis_route_ready(route_id text) returns boolean
language sql stable security definer set search_path='' as $$
  select route_id in ('ergo','glm','intellect','liquid') and not exists(
    select 1 from public.analysis_route_health where route=route_id and retry_at>now())
$$;

create function public.note_analysis_route(route_id text,outcome_code text,retry_seconds integer) returns void
language sql set search_path='' as $$
  insert into public.analysis_route_health as h(route,retry_at,outcome)
    select route_id,now()+make_interval(secs=>least(3600,greatest(15,retry_seconds))),outcome_code
    where outcome_code in ('unavailable','rate-limited','timeout','upstream') and retry_seconds>0
  on conflict(route) do update set retry_at=greatest(h.retry_at,excluded.retry_at),outcome=excluded.outcome
$$;

create function public.finish_analysis_attempt(job_id uuid,worker_lease uuid,route_id text,trace jsonb,
  output jsonb default null,final_reason text default null,retry_seconds integer default 0) returns jsonb
language plpgsql security definer set search_path='' as $$
declare j public.analysis_refresh_jobs%rowtype; outcome text;
begin
  select * into j from public.analysis_refresh_jobs where id=job_id and lease=worker_lease and lease_until>now() for update;
  if not found then return null; end if;
  if not public.analysis_job_allowed(j) then outcome:='cancelled'; final_reason:='evidence-or-sharing-changed';
  elsif output is not null then
    if not (route_id=any(j.reserved_routes)) or jsonb_typeof(output)<>'object' or pg_column_size(output)>65536
       or not exists(select 1 from public.analysis_refresh_policy where kind=j.kind and route_id=any(routes))
      then return null; end if;
    insert into public.analysis_refresh_results(owner_id,kind,evidence_hash,consent_revision,result)
      values(j.owner_id,j.kind,j.evidence_hash,j.consent_revision,output)
      on conflict(owner_id,kind) do update set evidence_hash=excluded.evidence_hash,consent_revision=excluded.consent_revision,result=excluded.result;
    outcome:='ready';
  elsif final_reason is not null then outcome:='recorded'; end if;
  if route_id is not null and jsonb_typeof(trace)='object' and pg_column_size(trace)<=2048 and jsonb_array_length(j.attempts)<4 then
    perform public.note_analysis_route(route_id,trace->>'code',retry_seconds);
    j.attempts:=j.attempts||jsonb_build_array(trace);
  end if;
  update public.analysis_refresh_jobs set attempts=j.attempts,state=coalesce(outcome,state),reason=final_reason,
    input=case when outcome is null then input end,signature=case when outcome is null then signature end,
    lease=case when outcome is null then lease end,lease_until=case when outcome is null then least(deadline,now()+interval '40 seconds') end,
    finished_at=case when outcome is not null then now() end where id=j.id returning * into j;
  return public.analysis_job_view(j);
end $$;

create function public.cancel_analysis_refresh_consent() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and row(old.enabled,old.revision,old.disclosure_version) is not distinct from
    row(new.enabled,new.revision,new.disclosure_version) then return null; end if;
  update public.analysis_refresh_jobs set state='cancelled',reason='sharing-changed',input=null,signature=null,ticket=null,
    lease=null,lease_until=null,finished_at=now() where owner_id=old.owner_id and input is not null;
  return null;
end $$;
create trigger cancel_analysis_refresh_after_consent after update or delete on public.ai_preferences
  for each row execute function public.cancel_analysis_refresh_consent();

revoke all on function public.analysis_source_version(uuid,text),public.analysis_job_view(public.analysis_refresh_jobs),
  public.analysis_refresh_view(text,uuid,boolean),public.dispatch_analysis_refresh(uuid),
  public.enqueue_analysis_refresh(text,text,bigint,jsonb,jsonb,text),public.claim_analysis_refresh(uuid,uuid),
  public.analysis_job_allowed(public.analysis_refresh_jobs),public.reserve_analysis_attempt(uuid,uuid,text,numeric,numeric),
  public.analysis_route_ready(text),public.note_analysis_route(text,text,integer),
  public.finish_analysis_attempt(uuid,uuid,text,jsonb,jsonb,text,integer),public.cancel_analysis_refresh_consent()
  from public,anon,authenticated;
grant execute on function public.analysis_refresh_view(text,uuid,boolean),public.enqueue_analysis_refresh(text,text,bigint,jsonb,jsonb,text) to authenticated;
grant execute on function public.analysis_route_ready(text),public.claim_analysis_refresh(uuid,uuid),
  public.reserve_analysis_attempt(uuid,uuid,text,numeric,numeric),public.finish_analysis_attempt(uuid,uuid,text,jsonb,jsonb,text,integer) to anon;
select cron.schedule('mfa-analysis-refresh','10 seconds','select public.dispatch_analysis_refresh()');
notify pgrst,'reload schema';
commit;
