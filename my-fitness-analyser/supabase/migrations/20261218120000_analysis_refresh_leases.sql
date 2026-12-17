begin;

alter table public.openrouter_analysis_cache alter column lease drop not null;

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
 return jsonb_build_object('lease',next_lease,'slot',nextval('public.openrouter_analysis_slot'));
end $$;

create or replace function public.finish_openrouter_analysis(analysis_kind text,target_key text,consent_version bigint,lease_id uuid,selection jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if selection is not null and (not public.openrouter_consent(analysis_kind,consent_version) or
    jsonb_typeof(selection)<>'object' or
    pg_column_size(selection)>(case when analysis_kind='training' then 16384 else 512 end)) then return false; end if;
 update public.openrouter_analysis_cache set choice=coalesce(selection,choice),lease=null
 where owner_id=auth.uid() and kind=analysis_kind and evidence_key=target_key and consent_revision=consent_version
 and lease=lease_id and (selection is null or attempted_at>now()-interval '3 minutes');
 return found;
end $$;

create function public.read_openrouter_weight(target_key text,consent_version bigint)
returns jsonb language sql security definer set search_path='' as $$
 select choice from public.openrouter_analysis_cache
 where owner_id=auth.uid() and kind='weight' and evidence_key=target_key
 and consent_revision=consent_version and public.openrouter_consent('weight',consent_version);
$$;
revoke all on function public.read_openrouter_weight(text,bigint) from public,anon;
grant execute on function public.read_openrouter_weight(text,bigint) to authenticated;

commit;
