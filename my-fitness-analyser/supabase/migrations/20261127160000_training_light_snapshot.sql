begin;

-- Rebuild the compact legacy projection in the same transaction as its source.
create table public.fitness_training_library_light (
  owner_id uuid primary key references public.fitness_libraries(owner_id) on delete cascade,
  payload jsonb not null
);
alter table public.fitness_training_library_light enable row level security;
revoke all on public.fitness_training_library_light from public, anon, authenticated;
grant select on public.fitness_training_library_light to authenticated;
create policy own_training_library_light on public.fitness_training_library_light
  for select to authenticated using (owner_id = (select auth.uid()));

create function public.project_training_library(source jsonb) returns jsonb
language sql immutable set search_path='' as $$
  select jsonb_build_object(
    'activities', coalesce((select jsonb_object_agg(entry.key,
      (select jsonb_object_agg(field.key,field.value)
       from jsonb_each(entry.value) field
       where field.key in ('id','title','date','time','startInstant','sport','fitSubSport','source','sourceFile',
         'sourceHash','legacyAliases','canonical','garminActivityId','distance','timer','running','moving',
         'elapsed','displayedPace','hr'))
      || jsonb_build_object(
        'provider', jsonb_build_object('id',entry.value#>'{provider,id}',
          'detail',jsonb_build_object('activityTypeDTO',jsonb_build_object(
            'typeKey',entry.value#>'{provider,detail,activityTypeDTO,typeKey}'))),
        'recordCount',case when jsonb_typeof(entry.value->'records')='array'
          then jsonb_array_length(entry.value->'records') else 0 end,
        'hasGps',jsonb_path_exists(entry.value, '$.records[*] ? (@.lat.type() == "number" && @.lon.type() == "number")')
      ))
      from jsonb_each(coalesce(source->'activities','{}'::jsonb)) entry
      where jsonb_typeof(entry.value)='object' and entry.value->>'synthetic' is distinct from 'true'
        and entry.value->>'date'>='2026-07-01'),'{}'::jsonb),
    'feedback',coalesce((select jsonb_object_agg(entry.key,jsonb_build_object('complete',entry.value->'complete'))
      from jsonb_each(coalesce(source->'feedback','{}'::jsonb)) entry),'{}'::jsonb),
    'lastSync',source#>'{garminSync,lastSuccessAt}'
  );
$$;
revoke all on function public.project_training_library(jsonb) from public,anon,authenticated;

create function public.refresh_training_library_light() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into public.fitness_training_library_light(owner_id,payload)
    values(new.owner_id,public.project_training_library(new.state))
    on conflict (owner_id) do update set payload=excluded.payload;
  return new;
end $$;
revoke all on function public.refresh_training_library_light() from public,anon,authenticated;
create trigger refresh_training_library_light after insert or update of state on public.fitness_libraries
  for each row execute function public.refresh_training_library_light();
insert into public.fitness_training_library_light(owner_id,payload)
  select owner_id,public.project_training_library(state) from public.fitness_libraries
  on conflict (owner_id) do nothing;

create function public.training_light_snapshot() returns jsonb
language sql stable security invoker set search_path='' as $$
  with member as (select owner_id from public.fitness_owners where owner_id=(select auth.uid()))
  select jsonb_build_object(
    'legacy',(select payload from public.fitness_training_library_light where owner_id=m.owner_id),
    'canonical',coalesce((select jsonb_agg(to_jsonb(a)-'owner_id'||jsonb_build_object(
      'provider',account.provider,'sourceHash',s.revision_sha256,'complete',f.state->'complete'))
      from public.activities a
      join public.activity_sources s on s.owner_id=a.owner_id and s.id=a.selected_source_id
      join public.source_accounts account on account.owner_id=a.owner_id and account.id=s.source_account_id
      left join public.activity_feedback_latest f on f.owner_id=a.owner_id and f.activity_id=a.id
      where a.owner_id=m.owner_id),'[]'::jsonb),
    'goals',coalesce((select jsonb_agg(jsonb_build_object('kind',g.kind,'revision',g.revision,
      'effectiveFrom',g.effective_from,'target',g.target,'deadline',g.deadline,
      'distanceM',g.distance_m,'createdAt',g.created_at) order by g.created_at,g.kind,g.revision)
      from public.training_goal_versions g where g.owner_id=m.owner_id and g.kind='weekly-distance'),'[]'::jsonb),
    'timezone',(select timezone from public.fitness_profiles where owner_id=m.owner_id),
    'garminConfigured',exists(select 1 from public.fitness_garmin_credentials where owner_id=m.owner_id),
    'manualDays',coalesce((select jsonb_agg(date_key) from public.strength_entries_latest
      where owner_id=m.owner_id and not deleted and date_key between current_date-15 and current_date+1),'[]'::jsonb),
    'importedDays',coalesce((select jsonb_agg(date_key) from public.journal_sessions_latest
      where owner_id=m.owner_id and not deleted and date_key between current_date-15 and current_date+1),'[]'::jsonb)
  ) from member m;
$$;
revoke all on function public.training_light_snapshot() from public,anon;
grant execute on function public.training_light_snapshot() to authenticated;

commit;
