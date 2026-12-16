begin;

-- Reuse the private dispatch origin and extensions installed for training jobs.
do $$ begin
  if not exists(select 1 from public.training_worker_config where singleton)
    then raise exception 'Configure the private worker origin before enabling Garmin dispatch'; end if;
end $$;

-- One queued checkpoint per member. Dispatch receives only a single-use capability.
-- The encrypted short-lived member access token stays in Postgres until claimed.
create table public.garmin_dispatches (
  owner_id uuid primary key references public.fitness_owners(owner_id) on delete cascade,
  id uuid not null unique default gen_random_uuid(),
  envelope text not null,
  valid_until timestamptz not null,
  manual boolean not null default false,
  available_at timestamptz not null default now(),
  dispatched_at timestamptz,
  capability uuid,
  lease uuid,
  lease_until timestamptz,
  attempts integer not null default 0
);
alter table public.garmin_dispatches enable row level security;
revoke all on public.garmin_dispatches from public,anon,authenticated;

create function public.dispatch_garmin_jobs() returns integer
language plpgsql security definer set search_path='' as $$
declare base text; job record; sent integer:=0;
begin
  select origin into strict base from public.training_worker_config where singleton;
  -- A checkpoint in fitness_sync_leases survives an expired user session.
  delete from public.garmin_dispatches where valid_until<=now() and (lease_until is null or lease_until<=now());
  for job in
    select id,gen_random_uuid() as nonce from public.garmin_dispatches
    where valid_until>now() and available_at<=now() and (lease_until is null or lease_until<=now())
      and (dispatched_at is null or dispatched_at<=now()-interval '45 seconds')
    order by available_at limit 5 for update skip locked
  loop
    perform net.http_post(url:=base||'/api/garmin-worker',
      body:=jsonb_build_object('id',job.id,'capability',job.nonce),timeout_milliseconds:=290000);
    update public.garmin_dispatches set dispatched_at=now(),capability=job.nonce,lease=null,lease_until=null
      where id=job.id;
    sent:=sent+1;
  end loop;
  return sent;
end $$;
revoke all on function public.dispatch_garmin_jobs() from public,anon,authenticated;

create function public.request_garmin_dispatch(sealed text, valid_to timestamptz, force_check boolean, observe_only boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  member_id uuid:=auth.uid(); checkpoint jsonb; due timestamptz; waiting public.garmin_dispatches%rowtype;
  eligible boolean; countdown integer; override_due boolean;
begin
  if member_id is null or not exists(select 1 from public.fitness_owners where owner_id=member_id)
    then raise insufficient_privilege; end if;
  if not exists(select 1 from public.fitness_garmin_credentials where owner_id=member_id)
    then return jsonb_build_object('disconnected',true); end if;
  if sealed is null or length(sealed) not between 32 and 12000 or valid_to is null or valid_to<=now()
    then raise exception 'Renew your session' using errcode='PT401'; end if;
  -- Never hold a provider lock while enqueuing. Serialize initial requests and duplicate tabs.
  perform pg_advisory_xact_lock(hashtextextended(member_id::text, 442));
  select garmin_job,garmin_next_check into checkpoint,due from public.fitness_sync_leases where owner_id=member_id;
  checkpoint:=coalesce(checkpoint,'{}');
  countdown:=case when due>now() then ceil(extract(epoch from due-now()))::int else 0 end;
  override_due:=force_check and coalesce(checkpoint->>'status','')<>'rate-limited';
  eligible:=not observe_only and (override_due or countdown=0);

  select * into waiting from public.garmin_dispatches where owner_id=member_id for update;
  if found then
    -- An open tab may replace an expiring dispatch token, never reset an active scan.
    update public.garmin_dispatches set
      envelope=case when valid_until<valid_to then sealed else envelope end,
      valid_until=greatest(valid_until,least(valid_to,now()+interval '1 hour')),
      available_at=case when override_due then least(available_at,now()) else available_at end,
      manual=garmin_dispatches.manual or (override_due and available_at>now())
      where owner_id=member_id returning * into waiting;
  elsif eligible then
    insert into public.garmin_dispatches(owner_id,envelope,valid_until,manual)
      values(member_id,sealed,least(valid_to,now()+interval '1 hour'),override_due) returning * into waiting;
    checkpoint:=checkpoint-'activityId'-'imported'-'updated';
  else
    return jsonb_build_object('job',checkpoint,'retryIn',greatest(1,countdown));
  end if;
  if waiting.available_at>now() then
    return jsonb_build_object('job',checkpoint,'retryIn',greatest(1,ceil(extract(epoch from waiting.available_at-now()))::int),
      'pending',true);
  end if;
  if waiting.dispatched_at is null or waiting.dispatched_at<now()-interval '45 seconds'
    then perform public.dispatch_garmin_jobs(); end if;
  return jsonb_build_object('job',checkpoint,'pending',true,'busy',true,
    'queued',waiting.lease is null or waiting.lease_until<=now());
end $$;
revoke all on function public.request_garmin_dispatch(text,timestamptz,boolean,boolean) from public,anon,authenticated;
grant execute on function public.request_garmin_dispatch(text,timestamptz,boolean,boolean) to authenticated;

-- Worker functions use a one-time dispatch capability and a distinct completion lease.
create function public.take_garmin_dispatch(dispatch_id uuid, nonce uuid)
returns jsonb language sql security definer set search_path='' as $$
  update public.garmin_dispatches set capability=null,lease=gen_random_uuid(),
    lease_until=now()+interval '5 minutes',attempts=attempts+1
  where id=dispatch_id and capability=nonce and available_at<=now() and valid_until>now()
    and (lease_until is null or lease_until<=now())
  returning jsonb_build_object('owner',owner_id,'envelope',envelope,'lease',lease,'manual',manual)
$$;

create function public.end_garmin_dispatch(dispatch_id uuid, current_lease uuid, delay_seconds integer)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if delay_seconds is null then
    delete from public.garmin_dispatches where id=dispatch_id and lease=current_lease;
  else
    update public.garmin_dispatches set available_at=now()+make_interval(secs=>greatest(0,least(delay_seconds,86400))),
      manual=false,dispatched_at=null,lease_until=null,lease=null
      where id=dispatch_id and lease=current_lease;
    if found and delay_seconds<=0 then perform public.dispatch_garmin_jobs(); return true; end if;
  end if;
  return found;
end $$;
revoke all on function public.take_garmin_dispatch(uuid,uuid),public.end_garmin_dispatch(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.take_garmin_dispatch(uuid,uuid),public.end_garmin_dispatch(uuid,uuid,integer) to anon;
select cron.schedule('mfa-garmin-recovery','* * * * *','select public.dispatch_garmin_jobs()');
notify pgrst,'reload schema';
commit;
