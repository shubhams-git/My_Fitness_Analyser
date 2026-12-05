begin;

-- Reuse the existing owner lease so old deployments and key replacement
-- also serialize with an in-flight sync. Keep the checkpoint after release.
alter table public.fitness_sync_leases
  add column garmin_job jsonb not null default '{}',
  add column garmin_next_check timestamptz not null default '-infinity';

create function public.claim_garmin_check(force_check boolean)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare job public.fitness_sync_leases%rowtype;
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  insert into public.fitness_sync_leases(owner_id,claim_id,expires_at)
    values(auth.uid(),gen_random_uuid(),'-infinity') on conflict(owner_id) do nothing;
  select * into strict job from public.fitness_sync_leases where owner_id=auth.uid() for update;
  if job.expires_at > now() then
    return jsonb_build_object('busy',true,'job',job.garmin_job);
  end if;
  if job.garmin_next_check > now() and
    (not force_check or job.garmin_job->>'status'='rate-limited') then
    return jsonb_build_object('job',job.garmin_job,
      'retryIn',ceil(extract(epoch from job.garmin_next_check-now())));
  end if;
  update public.fitness_sync_leases set claim_id=gen_random_uuid(),expires_at=now()+interval '5 minutes'
    where owner_id=auth.uid() returning claim_id into job.claim_id;
  return jsonb_build_object('claimId',job.claim_id,'job',job.garmin_job);
end $$;

create function public.finish_garmin_check(claim uuid, job jsonb, retry_seconds integer)
returns boolean language sql security invoker set search_path='' as $$
  with saved as (
    update public.fitness_sync_leases
    set expires_at=now()-interval '1 second',
        garmin_job=$2,
        garmin_next_check=now()+make_interval(secs=>least(greatest($3,0),86400))
    where owner_id=auth.uid() and claim_id=$1 and expires_at>now()
      and jsonb_typeof($2)='object' and $3 is not null
    returning 1
  )
  select exists(select 1 from saved)
$$;

revoke all on function public.claim_garmin_check(boolean), public.finish_garmin_check(uuid,jsonb,integer) from public,anon;
grant execute on function public.claim_garmin_check(boolean), public.finish_garmin_check(uuid,jsonb,integer) to authenticated;
create or replace function public.garmin_sync_snapshot() returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('revision',library.revision,'state',jsonb_build_object(
    'activities',coalesce((select jsonb_object_agg(entry.key,jsonb_build_object(
      'id',entry.key,
      'sourceHash',entry.value->'sourceHash',
      'provider',case when entry.value#>'{provider,id}' is not null then jsonb_build_object(
        'id',entry.value#>'{provider,id}',
        'detail',jsonb_build_object(
          'listSignature',entry.value#>'{provider,detail,listSignature}',
          'activityName',entry.value#>'{provider,detail,activityName}',
          'activityTypeDTO',jsonb_build_object('typeKey',entry.value#>'{provider,detail,activityTypeDTO,typeKey}'),
          'summaryDTO',coalesce((select jsonb_object_agg(field.key,field.value)
            from jsonb_each(coalesce(entry.value#>'{provider,detail,summaryDTO}','{}'::jsonb)) field
            where field.key in ('distance','duration','elapsedDuration','movingDuration','averageHR','maxHR',
              'elevationGain','startTimeLocal','startTimeGMT')),'{}'::jsonb),
          'coachingAnalytics',entry.value#>'{provider,detail,coachingAnalytics}')) else null end))
      from jsonb_each(library.state->'activities') entry),'{}'::jsonb),
    'feedback',library.state->'feedback',
    'originals',library.state->'originals',
    'garminSync',library.state->'garminSync',
    'garminRecovery',library.state->'garminRecovery',
    'garminHeartProfile',library.state->'garminHeartProfile'
  )) from public.fitness_libraries library where library.owner_id=auth.uid()
$$;

commit;
