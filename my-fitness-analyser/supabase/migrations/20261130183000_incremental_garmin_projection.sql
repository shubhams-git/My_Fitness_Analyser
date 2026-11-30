begin;

-- PostgREST applies this limit to the transaction for this RPC only.
alter function public.commit_garmin_sync_batch(bigint,jsonb,text[],jsonb,text[],jsonb,jsonb)
  set statement_timeout='25s';

-- A new recording should only project the changed sessions.
create or replace function public.refresh_training_library_light() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  old_activities jsonb;
  new_activities jsonb;
  changed jsonb;
  affected text[];
  patch jsonb;
begin
  if tg_op='UPDATE' then
    old_activities := old.state->'activities';
    new_activities := new.state->'activities';
    if new_activities=old_activities and new.state->'feedback'=old.state->'feedback'
      and new.state#>'{garminSync,lastSuccessAt}' is not distinct from old.state#>'{garminSync,lastSuccessAt}' then
      return new;
    end if;
    changed := coalesce((select jsonb_object_agg(entry.key,entry.value)
      from jsonb_each(new_activities) entry where entry.value is distinct from old_activities->entry.key),'{}'::jsonb);
    affected := array(select jsonb_object_keys(changed)) || array(
      select entry.key from jsonb_object_keys(old_activities) entry(key) where not new_activities ? entry.key);
    patch := public.project_training_library(jsonb_build_object(
      'activities',changed,'feedback',new.state->'feedback','garminSync',new.state->'garminSync'));
    update public.fitness_training_library_light
      set payload=(patch - 'activities') || jsonb_build_object('activities',
        ((payload->'activities') - affected) || (patch->'activities'))
      where owner_id=new.owner_id;
    if found then return new; end if;
  end if;
  insert into public.fitness_training_library_light(owner_id,payload)
    values(new.owner_id,public.project_training_library(new.state))
    on conflict (owner_id) do update set payload=excluded.payload;
  return new;
end $$;

notify pgrst, 'reload schema';
commit;
