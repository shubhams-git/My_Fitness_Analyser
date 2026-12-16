begin;
-- Canonical logs remain in the member's versioned Storage snapshots.
create table public.lift_records(
 owner_id uuid not null references public.fitness_owners(owner_id) on delete cascade,
 session_key text not null check(length(session_key) between 1 and 150),
 digest text not null check(length(digest)=64),
 source_revision bigint not null, result jsonb not null,
 status text not null check(status in ('parsed','queued','reviewed','fallback')),
 job uuid unique default gen_random_uuid(), consent bigint, payload jsonb, signature text,
 nonce uuid, lease uuid, due timestamptz default now(), tries int default 0,
 model text, updated_at timestamptz not null default now(),
 primary key(owner_id,session_key)
);
create table public.plan_goal_choices(
 owner_id uuid primary key references public.fitness_owners(owner_id) on delete cascade,
 follow_through bigint not null
);
alter table public.lift_records enable row level security;
alter table public.plan_goal_choices enable row level security;
revoke all on public.lift_records,public.plan_goal_choices from public,anon,authenticated;
create index lift_due on public.lift_records(due) where status='queued';

create function public.lift_manifest() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
  'sharing',exists(select 1 from public.ai_preferences where owner_id=auth.uid() and enabled
    and disclosure_version in ('openrouter-training-v3','training-vercel-openrouter-v2')),
  'pending',count(*) filter(where status='queued'),
  'records',coalesce(jsonb_object_agg(session_key,jsonb_build_array(digest,status)),'{}'::jsonb))
 from public.lift_records where owner_id=auth.uid();
$$;
revoke all on function public.lift_manifest() from public,anon;
grant execute on function public.lift_manifest() to authenticated;

create function public.lift_status() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('pending',count(*) filter(where status='queued'),'last',max(updated_at))
 from public.lift_records where owner_id=auth.uid();
$$;
revoke all on function public.lift_status() from public,anon;
grant execute on function public.lift_status() to authenticated;

create function public.hybrid_context() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('followThrough',(select follow_through from public.plan_goal_choices where owner_id=auth.uid()),
 'firstPlan',(select min(created_at) from storage.objects where bucket_id='fitness-private' and name like auth.uid()::text||'/workouts/%'),
 'analysis',coalesce((select jsonb_object_agg(session_key,jsonb_build_object('hash',digest,'value',result,'status',status,'model',model))
   from public.lift_records where owner_id=auth.uid()),'{}'::jsonb))
 where exists(select 1 from public.fitness_owners where owner_id=auth.uid());
$$;
create function public.follow_weekly_plan(expected bigint) returns boolean language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from public.fitness_owners where owner_id=auth.uid()) or expected is distinct from
   (select coalesce(max(revision),0) from public.training_goal_versions where owner_id=auth.uid() and kind='weekly-distance') then return false;end if;
 insert into public.plan_goal_choices values(auth.uid(),expected)
 on conflict(owner_id) do update set follow_through=excluded.follow_through;
 return true;
end $$;

create function public.dispatch_lifts() returns int language plpgsql security definer set search_path='' as $$
declare base text; r record; n uuid; sent int:=0;
begin
 select origin into base from public.training_worker_config where singleton;
 if base is null then return 0;end if;
 update public.lift_records set status='fallback',updated_at=now(),payload=null,signature=null,nonce=null,lease=null
   where status='queued' and due<=now() and tries>=5;
 for r in select job from public.lift_records where status='queued' and due<=now() order by due limit 3 for update skip locked
 loop
   n:=gen_random_uuid();
   update public.lift_records set nonce=n,lease=null,due=now()+interval '3 minutes',tries=tries+1 where job=r.job;
   perform net.http_post(url:=base||'/api/lift-worker',body:=jsonb_build_object('job',r.job,'nonce',n),timeout_milliseconds:=115000);
   sent:=sent+1;
 end loop;
 return sent;
end $$;

create function public.sync_lift_records(entries jsonb,source_revision bigint) returns jsonb language plpgsql security definer set search_path='' as $$
declare own uuid:=auth.uid(); v bigint; item jsonb; queued boolean; affected int; total int:=0;
begin
 if not exists(select 1 from public.fitness_owners where owner_id=own) or source_revision<1 or jsonb_array_length(entries)>1200
   or pg_column_size(entries)>12000000 then raise exception 'Invalid records';end if;
 select revision into v from public.ai_preferences where owner_id=own and enabled
   and disclosure_version in ('openrouter-training-v3','training-vercel-openrouter-v2');
 for item in select jsonb_array_elements(entries) loop
   queued:=v is not null and jsonb_typeof(item->'input')='array' and length(item->>'signature')=64;
   insert into public.lift_records as t(owner_id,session_key,digest,source_revision,result,status,consent,payload,signature)
    values(own,item->>'id',item->>'hash',source_revision,item->'value',case when queued then 'queued' else 'parsed' end,
      v,case when queued then item->'input' end,case when queued then item->>'signature' end)
    on conflict(owner_id,session_key) do update set
      digest=excluded.digest,source_revision=excluded.source_revision,result=excluded.result,status=excluded.status,
      job=gen_random_uuid(),consent=v,payload=excluded.payload,signature=excluded.signature,nonce=null,lease=null,due=now(),tries=0,model=null,updated_at=now()
     where t.source_revision<=excluded.source_revision and (t.digest<>excluded.digest or
       (queued and (t.status='parsed' or (t.status<>'reviewed' and t.consent is distinct from v))));
   get diagnostics affected=row_count;
   total:=total+affected;
 end loop;
 if total>0 and v is not null then
   begin perform public.dispatch_lifts();exception when others then null;end;
 end if;
 return jsonb_build_object('changed',total,'pending',(select count(*) from public.lift_records where owner_id=own and status='queued'));
end $$;

create function public.claim_lift(task uuid,cap uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.lift_records;
begin
 update public.lift_records t set lease=gen_random_uuid(),nonce=null
  where job=task and nonce=cap and status='queued' and due>now()
   and exists(select 1 from public.ai_preferences p where p.owner_id=t.owner_id and p.enabled and p.revision=t.consent)
  returning t.* into r;
 if not found then return null;end if;
 return jsonb_build_object('lease',r.lease,'owner',r.owner_id,'id',r.session_key,'hash',r.digest,'input',r.payload,'value',r.result,'signature',r.signature,'tries',r.tries);
end $$;
create function public.lift_allowed(task uuid,token uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.lift_records t join public.ai_preferences p on p.owner_id=t.owner_id and p.enabled and p.revision=t.consent
 where job=task and lease=token and status='queued' and due>now());
$$;
create function public.finish_lift(task uuid,token uuid,review jsonb,route text) returns boolean language plpgsql security definer set search_path='' as $$
begin
 if not public.lift_allowed(task,token) then return false;end if;
 update public.lift_records set lease=null,updated_at=now(),due=now()+tries*interval '1 minute',
  status=case when review is not null then 'reviewed' when tries>=3 then 'fallback' else 'queued' end,
  payload=case when review is null and tries<3 then payload end,
  signature=case when review is null and tries<3 then signature end,
  model=route,result=coalesce(review,result)
 where job=task and lease=token;
 return found;
end $$;
create function public.cancel_stale_lifts() returns trigger language plpgsql security definer set search_path='' as $$
begin
 update public.lift_records set status='parsed',payload=null,signature=null,nonce=null,lease=null
 where owner_id=old.owner_id and status='queued';
 return null;
end $$;
create trigger lift_consent_changed after update or delete on public.ai_preferences for each row execute function public.cancel_stale_lifts();
revoke all on function public.hybrid_context(),public.follow_weekly_plan(bigint),public.sync_lift_records(jsonb,bigint),
 public.dispatch_lifts(),public.claim_lift(uuid,uuid),public.lift_allowed(uuid,uuid),public.finish_lift(uuid,uuid,jsonb,text),
 public.cancel_stale_lifts() from public,anon,authenticated;
grant execute on function public.hybrid_context(),public.follow_weekly_plan(bigint),public.sync_lift_records(jsonb,bigint) to authenticated;
grant execute on function public.claim_lift(uuid,uuid),public.lift_allowed(uuid,uuid),public.finish_lift(uuid,uuid,jsonb,text) to anon;
notify pgrst,'reload schema';
select cron.schedule('mfa-lift-recovery','* * * * *','select public.dispatch_lifts()');
commit;
