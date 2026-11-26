begin;

create or replace function public.set_ai_preference(allow_analysis boolean,disclosure text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare saved public.ai_preferences;
begin
 if auth.uid() is null or not exists(select 1 from public.fitness_owners where owner_id=auth.uid()) then raise insufficient_privilege; end if;
 if disclosure is null or disclosure not in ('openrouter-training-v1','gemini-training-v3') and
    (allow_analysis or disclosure not in ('gemini-run-v1','gemini-training-v2')) then raise exception 'Review the current sharing notice.' using errcode='PT409'; end if;
 perform pg_advisory_xact_lock(hashtext('ai:'||auth.uid()::text));
 insert into public.ai_preferences(owner_id,enabled,disclosure_version) values(auth.uid(),allow_analysis,disclosure)
 on conflict(owner_id) do update set enabled=excluded.enabled,disclosure_version=excluded.disclosure_version,revision=ai_preferences.revision+1,updated_at=now()
 returning * into saved;
 insert into public.ai_consent_events(owner_id,revision,enabled,disclosure_version) values(saved.owner_id,saved.revision,saved.enabled,saved.disclosure_version);
 update public.analysis_reports set status='cancelled',finished_at=now(),report=null,evidence=null where owner_id=auth.uid() and status='generating';
 return jsonb_build_object('enabled',saved.enabled,'revision',saved.revision,'disclosureVersion',saved.disclosure_version,'updatedAt',saved.updated_at);
end $$;

create or replace function public.set_weight_ai_preference(allow_analysis boolean,disclosure text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare saved public.weight_ai_preferences;
begin
 if auth.uid() is null or not exists(select 1 from public.fitness_owners where owner_id=auth.uid()) then raise insufficient_privilege; end if;
 if disclosure is null or disclosure not in ('openrouter-weight-v1','gemini-weight-v1') then raise exception 'Review the current sharing notice.' using errcode='PT409'; end if;
 perform pg_advisory_xact_lock(hashtext('weight-ai:'||auth.uid()::text));
 insert into public.weight_ai_preferences(owner_id,enabled,disclosure_version) values(auth.uid(),allow_analysis,disclosure)
 on conflict(owner_id) do update set enabled=excluded.enabled,disclosure_version=excluded.disclosure_version,revision=weight_ai_preferences.revision+1,updated_at=now()
 returning * into saved;
 insert into public.weight_ai_consent_events(owner_id,revision,enabled,disclosure_version) values(saved.owner_id,saved.revision,saved.enabled,saved.disclosure_version);
 update public.weight_analysis_reports set status='cancelled',finished_at=now(),report=null,evidence=null where owner_id=auth.uid() and status='generating';
 return jsonb_build_object('enabled',saved.enabled,'revision',saved.revision,'disclosureVersion',saved.disclosure_version,'updatedAt',saved.updated_at);
end $$;

create table public.openrouter_analysis_cache (
 owner_id uuid not null references public.fitness_owners(owner_id),
 kind text not null check (kind in ('training','weight')),
 evidence_key text not null,
 consent_revision bigint not null,
 lease uuid not null,
 attempted_at timestamptz not null,
 choice jsonb,
 primary key(owner_id,kind)
);
alter table public.openrouter_analysis_cache enable row level security;
revoke all on public.openrouter_analysis_cache from public,anon,authenticated;
create sequence public.openrouter_analysis_slot minvalue 0 start 0;
revoke all on sequence public.openrouter_analysis_slot from public,anon,authenticated;

create function public.openrouter_consent(analysis_kind text, consent_version bigint) returns boolean
language plpgsql set search_path='' as $$
begin
 if analysis_kind='training' then
  perform 1 from public.ai_preferences where owner_id=auth.uid() and enabled and revision=consent_version and disclosure_version='openrouter-training-v1' for share;
 elsif analysis_kind='weight' then
  perform 1 from public.weight_ai_preferences where owner_id=auth.uid() and enabled and revision=consent_version and disclosure_version='openrouter-weight-v1' for share;
 else
  return false;
 end if;
 return found;
end $$;
revoke all on function public.openrouter_consent(text,bigint) from public,anon,authenticated;

create function public.claim_openrouter_analysis(analysis_kind text,target_key text,consent_version bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare member uuid:=auth.uid(); previous public.openrouter_analysis_cache; next_lease uuid;
begin
 if member is null or target_key is null or target_key !~ '^[a-f0-9]{64}$' or
    not public.openrouter_consent(analysis_kind,consent_version) then return null; end if;
 perform pg_advisory_xact_lock(hashtext('openrouter:'||member::text||':'||analysis_kind));
 select * into previous from public.openrouter_analysis_cache where owner_id=member and kind=analysis_kind;
 if previous.evidence_key=target_key and previous.consent_revision=consent_version and previous.choice is not null then
  return jsonb_build_object('selection',previous.choice);
 end if;
 if previous.attempted_at > now() - interval '30 seconds' or
    (previous.evidence_key=target_key and previous.consent_revision=consent_version and previous.attempted_at > now() - interval '5 minutes') then return null; end if;
 next_lease:=gen_random_uuid();
 insert into public.openrouter_analysis_cache(owner_id,kind,evidence_key,consent_revision,lease,attempted_at)
 values(member,analysis_kind,target_key,consent_version,next_lease,now())
 on conflict(owner_id,kind) do update set evidence_key=excluded.evidence_key,consent_revision=excluded.consent_revision,
 lease=excluded.lease,attempted_at=excluded.attempted_at,choice=null;
 return jsonb_build_object('lease',next_lease,'slot',nextval('public.openrouter_analysis_slot'));
end $$;

create function public.finish_openrouter_analysis(analysis_kind text,target_key text,consent_version bigint,lease_id uuid,selection jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if not public.openrouter_consent(analysis_kind,consent_version) or selection is null or
    jsonb_typeof(selection) <> 'object' or pg_column_size(selection)>256 then return false; end if;
 update public.openrouter_analysis_cache set choice=selection
 where owner_id=auth.uid() and kind=analysis_kind and evidence_key=target_key and consent_revision=consent_version and lease=lease_id and choice is null;
 return found;
end $$;

revoke all on function public.claim_openrouter_analysis(text,text,bigint),public.finish_openrouter_analysis(text,text,bigint,uuid,jsonb) from public,anon;
grant execute on function public.claim_openrouter_analysis(text,text,bigint),public.finish_openrouter_analysis(text,text,bigint,uuid,jsonb) to authenticated;

-- Keep completed historical reports and discard pending provider payloads.
revoke execute on function public.enqueue_training_job(text,jsonb,bigint,text,text,text) from authenticated;
update public.analysis_reports set status='cancelled',finished_at=now()
where status='generating' and id in (select id from public.training_analysis_jobs where pack is not null);
update public.training_analysis_jobs set pack=null,lease=null,lease_until=null,failure='cancelled' where pack is not null;
commit;
