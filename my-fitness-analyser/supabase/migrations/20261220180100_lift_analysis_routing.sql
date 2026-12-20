begin;

alter table public.lift_records add column ai_routes text[] not null default '{}',
  add column ai_trace jsonb not null default '[]', add column ai_started_at timestamptz;

create or replace function public.dispatch_lifts() returns int language plpgsql security definer set search_path='' as $$
declare base text; r record; n uuid; sent int:=0; strategy text;
begin
  select mode into strict strategy from public.analysis_refresh_policy where kind='lift';
  select origin into base from public.training_worker_config where singleton;
  if base is null then return 0;end if;
  update public.lift_records set status='fallback',updated_at=now(),payload=null,signature=null,nonce=null,lease=null
    where status='queued' and (strategy='recorded' or (due<=now() and tries>=5) or
      (strategy='durable' and ai_started_at<=now()-interval '90 seconds'));
  if strategy='recorded' then return 0; end if;
  for r in select job from public.lift_records where status='queued' and due<=now() order by due limit 3 for update skip locked
  loop
    n:=gen_random_uuid();
    update public.lift_records set nonce=n,lease=null,due=now()+case when strategy='durable' then interval '50 seconds' else interval '3 minutes' end,
      ai_started_at=case when strategy='durable' then coalesce(ai_started_at,now()) end,tries=tries+1 where job=r.job;
    perform net.http_post(url:=base||'/api/lift-worker',body:=jsonb_build_object('job',r.job,'nonce',n),timeout_milliseconds:=115000);
    sent:=sent+1;
  end loop;
  return sent;
end $$;

-- A new source digest or a new consent revision starts a separate review.
create function public.reset_lift_analysis_attempts() returns trigger language plpgsql set search_path='' as $$
begin
  if old.job is distinct from new.job then new.ai_routes:='{}';new.ai_trace:='[]';new.ai_started_at:=null;end if;
  return new;
end $$;
create trigger reset_lift_analysis_attempts before update of job on public.lift_records
  for each row execute function public.reset_lift_analysis_attempts();

create function public.stop_disabled_analysis() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.mode='durable' and cardinality(new.routes)>0 then return null; end if;
  if new.kind='lift' and new.mode='recorded' then
    update public.lift_records set status='fallback',payload=null,signature=null,nonce=null,lease=null,updated_at=now()
      where status='queued';
  else
    update public.analysis_refresh_jobs set state='recorded',reason='unavailable',input=null,signature=null,
      ticket=null,lease=null,lease_until=null,finished_at=now() where kind=new.kind and input is not null;
  end if;
  return null;
end $$;
create trigger stop_disabled_analysis after update of mode,routes on public.analysis_refresh_policy
  for each row execute function public.stop_disabled_analysis();

create function public.lift_analysis_policy(task uuid,token uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('mode',p.mode,'routes',p.routes,'reserved',r.ai_routes,'deadline',r.ai_started_at+interval '90 seconds')
  from public.lift_records r cross join public.analysis_refresh_policy p
  where r.job=task and r.lease=token and p.kind='lift' and public.lift_allowed(task,token)
$$;

create function public.reserve_lift_analysis(task uuid,token uuid,route_id text) returns boolean
language sql security definer set search_path='' as $$
  with claim as (update public.lift_records r set ai_routes=array_append(r.ai_routes,route_id),
    due=least(r.ai_started_at+interval '90 seconds',now()+interval '42 seconds')
    where r.job=task and r.lease=token and route_id<>'ergo' and public.lift_allowed(task,token)
      and r.ai_started_at>now()-interval '90 seconds' and not(route_id=any(r.ai_routes)) and cardinality(r.ai_routes)<2
      and public.analysis_route_ready(route_id) and exists(select 1 from public.analysis_refresh_policy
        where kind='lift' and mode='durable' and route_id=any(routes)) returning 1)
  select exists(select 1 from claim)
$$;

create function public.finish_lift_analysis(task uuid,token uuid,route_id text,trace jsonb,review jsonb,terminal boolean,
  retry_seconds integer default 0) returns boolean
language plpgsql security definer set search_path='' as $$
declare r public.lift_records%rowtype;
begin
  select * into r from public.lift_records where job=task and lease=token for update;
  if not found or not public.lift_allowed(task,token) then return false; end if;
  if review is not null and (not(route_id=any(r.ai_routes)) or jsonb_typeof(review)<>'object'
    or not exists(select 1 from public.analysis_refresh_policy where kind='lift' and mode='durable' and route_id=any(routes)))
    then return false; end if;
  if route_id is not null and jsonb_typeof(trace)='object' and pg_column_size(trace)<=2048 and jsonb_array_length(r.ai_trace)<4 then
    perform public.note_analysis_route(route_id,trace->>'code',retry_seconds);
    r.ai_trace:=r.ai_trace||jsonb_build_array(trace);
  end if;
  update public.lift_records set ai_trace=r.ai_trace,
    status=case when review is not null then 'reviewed' when terminal then 'fallback' else 'queued' end,
    payload=case when not terminal then payload end,signature=case when not terminal then signature end,
    lease=case when not terminal then lease end,nonce=case when not terminal then nonce end,
    due=case when not terminal then least(r.ai_started_at+interval '90 seconds',now()+interval '40 seconds') else due end,
    updated_at=case when terminal then now() else updated_at end,
    model=case when review is not null then trace->>'model' else model end,result=coalesce(review,result)
    where job=task and lease=token;
  return found;
end $$;

revoke all on function public.reset_lift_analysis_attempts(),public.stop_disabled_analysis(),public.lift_analysis_policy(uuid,uuid),
  public.reserve_lift_analysis(uuid,uuid,text),public.finish_lift_analysis(uuid,uuid,text,jsonb,jsonb,boolean,integer)
  from public,anon,authenticated;
grant execute on function public.lift_analysis_policy(uuid,uuid),public.reserve_lift_analysis(uuid,uuid,text),
  public.finish_lift_analysis(uuid,uuid,text,jsonb,jsonb,boolean,integer) to anon;
notify pgrst,'reload schema';
commit;
