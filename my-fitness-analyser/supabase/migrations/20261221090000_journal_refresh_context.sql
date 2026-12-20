begin;

-- Give the next Journal request the last finding even when readings changed.
-- Keep displaying a cached finding only for its matching evidence key.
create or replace function public.claim_openrouter_analysis(analysis_kind text,target_key text,consent_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare member uuid:=auth.uid(); previous public.openrouter_analysis_cache; next_lease uuid;
begin
 if member is null or target_key is null or target_key !~ '^[a-f0-9]{64}$' or
    not public.openrouter_consent(analysis_kind,consent_version) then return null; end if;
 perform pg_advisory_xact_lock(hashtext('openrouter:'||member::text||':'||analysis_kind));
 select * into previous from public.openrouter_analysis_cache where owner_id=member and kind=analysis_kind for update;
 if previous.lease is not null and previous.consent_revision=consent_version and
    previous.attempted_at > now() - interval '3 minutes' then return jsonb_build_object('busy',true); end if;
 next_lease:=gen_random_uuid();
 insert into public.openrouter_analysis_cache(owner_id,kind,evidence_key,consent_revision,lease,attempted_at)
 values(member,analysis_kind,target_key,consent_version,next_lease,now())
 on conflict(owner_id,kind) do update set evidence_key=excluded.evidence_key,consent_revision=excluded.consent_revision,
 lease=excluded.lease,attempted_at=excluded.attempted_at,
 choice=case when openrouter_analysis_cache.evidence_key=excluded.evidence_key
  and openrouter_analysis_cache.consent_revision=excluded.consent_revision
  then openrouter_analysis_cache.choice else null end;
 return jsonb_build_object('lease',next_lease,'slot',nextval('public.openrouter_analysis_slot'),
  'previousJournal',case when analysis_kind='weight' and previous.consent_revision=consent_version
    then previous.choice end);
end $$;

commit;
