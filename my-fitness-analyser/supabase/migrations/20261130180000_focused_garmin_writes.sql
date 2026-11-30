begin;

-- Garmin needs identity and summary fields to detect existing recordings.
-- Route samples and FIT payloads stay outside this snapshot.
create function public.garmin_sync_snapshot() returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('revision',library.revision,'state',jsonb_build_object(
    'activities',coalesce((select jsonb_object_agg(entry.key,jsonb_build_object(
      'id',entry.key,
      'sourceHash',entry.value->'sourceHash',
      'provider',case when entry.value#>'{provider,id}' is not null then jsonb_build_object(
        'id',entry.value#>'{provider,id}',
        'detail',jsonb_build_object(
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

create function public.commit_garmin_sync_batch(expected_revision bigint, changed_activities jsonb,
  removed_activities text[], changed_feedback jsonb, removed_feedback text[], new_originals jsonb, sync_metadata jsonb)
returns bigint language plpgsql security invoker set search_path='' as $$
declare next_revision bigint; allowed_metadata jsonb;
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if expected_revision is null or expected_revision<0
    or jsonb_typeof(changed_activities) is distinct from 'object'
    or jsonb_typeof(changed_feedback) is distinct from 'object'
    or jsonb_typeof(new_originals) is distinct from 'object'
    or jsonb_typeof(sync_metadata) is distinct from 'object'
    or removed_activities is null or removed_feedback is null
  then raise exception 'Invalid Garmin batch' using errcode='PT400'; end if;
  select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) into allowed_metadata from jsonb_each(sync_metadata)
    where key in ('garminSync','garminRecovery','garminHeartProfile');

  insert into public.fitness_libraries(owner_id,revision,state) values(auth.uid(),1,
    jsonb_build_object('schemaVersion',1,'activities',changed_activities,'feedback',changed_feedback,'originals',new_originals)
      || allowed_metadata)
  on conflict(owner_id) do update set
    state=public.fitness_libraries.state || jsonb_build_object(
      'activities',((public.fitness_libraries.state->'activities') - removed_activities) || changed_activities,
      'feedback',((public.fitness_libraries.state->'feedback') - removed_feedback) || changed_feedback,
      'originals',(public.fitness_libraries.state->'originals') || new_originals)
      || allowed_metadata,
    revision=public.fitness_libraries.revision+1,updated_at=now()
    where public.fitness_libraries.revision=expected_revision
  returning revision into next_revision;
  if next_revision is null or (next_revision=1 and expected_revision<>0)
    then raise exception 'Concurrent Garmin save' using errcode='PT409'; end if;
  return next_revision;
end $$;

revoke all on function public.garmin_sync_snapshot(),
  public.commit_garmin_sync_batch(bigint,jsonb,text[],jsonb,text[],jsonb,jsonb) from public,anon;
grant execute on function public.garmin_sync_snapshot(),
  public.commit_garmin_sync_batch(bigint,jsonb,text[],jsonb,text[],jsonb,jsonb) to authenticated;

commit;
