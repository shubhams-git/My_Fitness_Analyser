begin;

-- Check-ins and preferences update the owner row without transferring its activity data.
create function public.save_legacy_activity_feedback(target_activity text, expected_revision bigint, new_state jsonb)
returns bigint language plpgsql security invoker set search_path='' as $$
declare current_revision bigint;
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if target_activity is null or target_activity !~ '^fit-[0-9a-f]{64}$'
    or expected_revision is null or expected_revision < 0
    or jsonb_typeof(new_state) is distinct from 'object'
    or new_state->>'complete' is distinct from 'true' or pg_column_size(new_state) > 8192
  then raise exception 'Invalid check-in' using errcode='PT400'; end if;

  select coalesce((state#>>array['feedback',target_activity,'revision'])::bigint,0)
    into current_revision
    from public.fitness_libraries
    where owner_id=auth.uid()
      and state->'activities' ? target_activity
      and state#>>array['activities',target_activity,'date'] >= '2026-07-01'
      and state#>>array['activities',target_activity,'synthetic'] is distinct from 'true'
    for update;
  if not found then raise exception 'Session not found' using errcode='PT404'; end if;
  if current_revision<>expected_revision then raise exception 'Concurrent check-in' using errcode='PT409'; end if;

  update public.fitness_libraries
    set state=jsonb_set(state,array['feedback',target_activity],
          new_state||jsonb_build_object('revision',current_revision+1)),
        revision=revision+1,updated_at=now()
    where owner_id=auth.uid();
  return current_revision+1;
end $$;

create function public.save_coaching_preference(preference text, new_value jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare setting jsonb := coalesce(new_value,'null'::jsonb);
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if preference is null or preference not in ('event','hrSource')
    or pg_column_size(setting)>1024
    or (preference='event' and jsonb_typeof(setting) not in ('object','null'))
    or (preference='hrSource' and setting not in ('null','"wrist"','"chest strap"','"mixed"'))
  then raise exception 'Invalid training setting' using errcode='PT400'; end if;

  insert into public.fitness_libraries(owner_id,state)
    values(auth.uid(),jsonb_build_object('schemaVersion',1,'activities','{}'::jsonb,
      'feedback','{}'::jsonb,'originals','{}'::jsonb,
      'coachingPreferences',jsonb_build_object(preference,setting)))
    on conflict(owner_id) do update set
      state=jsonb_set(fitness_libraries.state,'{coachingPreferences}',
        coalesce(fitness_libraries.state->'coachingPreferences','{}'::jsonb)||jsonb_build_object(preference,setting)),
      revision=fitness_libraries.revision+1,updated_at=now();
end $$;

revoke all on function public.save_legacy_activity_feedback(text,bigint,jsonb),public.save_coaching_preference(text,jsonb) from public,anon;
grant execute on function public.save_legacy_activity_feedback(text,bigint,jsonb),public.save_coaching_preference(text,jsonb) to authenticated;

-- Keep the compact Training snapshot current without rebuilding every route on a feedback save.
create or replace function public.refresh_training_library_light() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and new.state->'activities'=old.state->'activities'
    and new.state#>'{garminSync,lastSuccessAt}' is not distinct from old.state#>'{garminSync,lastSuccessAt}' then
    if new.state->'feedback'=old.state->'feedback' then return new; end if;
    update public.fitness_training_library_light set payload=jsonb_set(payload,'{feedback}',
      coalesce((select jsonb_object_agg(entry.key,jsonb_build_object('complete',entry.value->'complete'))
        from jsonb_each(new.state->'feedback') entry),'{}'::jsonb))
      where owner_id=new.owner_id;
    if found then return new; end if;
  end if;
  insert into public.fitness_training_library_light(owner_id,payload)
    values(new.owner_id,public.project_training_library(new.state))
    on conflict (owner_id) do update set payload=excluded.payload;
  return new;
end $$;

commit;
