begin;

-- Each explicit Update Analysis action is a new provider attempt, even when its
-- evidence has not changed. Keep the per-member cache as a lease/last-choice
-- record, but do not reuse a prior choice or suppress the next explicit call.
create or replace function public.claim_openrouter_analysis(analysis_kind text,target_key text,consent_version bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare member uuid:=auth.uid(); next_lease uuid;
begin
 if member is null or target_key is null or target_key !~ '^[a-f0-9]{64}$' or
    not public.openrouter_consent(analysis_kind,consent_version) then return null; end if;
 perform pg_advisory_xact_lock(hashtext('openrouter:'||member::text||':'||analysis_kind));
 next_lease:=gen_random_uuid();
 insert into public.openrouter_analysis_cache(owner_id,kind,evidence_key,consent_revision,lease,attempted_at)
 values(member,analysis_kind,target_key,consent_version,next_lease,now())
 on conflict(owner_id,kind) do update set evidence_key=excluded.evidence_key,consent_revision=excluded.consent_revision,
 lease=excluded.lease,attempted_at=excluded.attempted_at,choice=null;
 return jsonb_build_object('lease',next_lease,'slot',nextval('public.openrouter_analysis_slot'));
end $$;

commit;
