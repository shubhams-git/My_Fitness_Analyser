begin;

create or replace function public.set_ai_preference(allow_analysis boolean,disclosure text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare saved public.ai_preferences;
begin
 if auth.uid() is null or not exists(select 1 from public.fitness_owners where owner_id=auth.uid()) then raise insufficient_privilege; end if;
 if disclosure is null or disclosure not in ('openrouter-training-v1','openrouter-training-v2','gemini-training-v3','training-vercel-openrouter-v1') and
    (allow_analysis or disclosure not in ('gemini-run-v1','gemini-training-v2')) then raise exception 'Review the current sharing notice.' using errcode='PT409'; end if;
 perform pg_advisory_xact_lock(hashtext('ai:'||auth.uid()::text));
 insert into public.ai_preferences(owner_id,enabled,disclosure_version) values(auth.uid(),allow_analysis,disclosure)
 on conflict(owner_id) do update set enabled=excluded.enabled,disclosure_version=excluded.disclosure_version,revision=ai_preferences.revision+1,updated_at=now()
 returning * into saved;
 insert into public.ai_consent_events(owner_id,revision,enabled,disclosure_version) values(saved.owner_id,saved.revision,saved.enabled,saved.disclosure_version);
 update public.analysis_reports set status='cancelled',finished_at=now(),report=null,evidence=null where owner_id=auth.uid() and status='generating';
 return jsonb_build_object('enabled',saved.enabled,'revision',saved.revision,'disclosureVersion',saved.disclosure_version,'updatedAt',saved.updated_at);
end $$;

create or replace function public.openrouter_consent(analysis_kind text, consent_version bigint) returns boolean
language plpgsql set search_path='' as $$
begin
 if analysis_kind='training' then
  perform 1 from public.ai_preferences where owner_id=auth.uid() and enabled and revision=consent_version
    and disclosure_version in ('openrouter-training-v1','openrouter-training-v2','training-vercel-openrouter-v1') for share;
 elsif analysis_kind='weight' then
  perform 1 from public.weight_ai_preferences where owner_id=auth.uid() and enabled and revision=consent_version and disclosure_version='openrouter-weight-v1' for share;
 else
  return false;
 end if;
 return found;
end $$;

-- One Gateway balance is shared across serverless instances and members.
create table public.training_ergo_credit_holds (
 lease uuid primary key,
 maximum_usd numeric not null check (maximum_usd > 0 and maximum_usd <= 5),
 expires_at timestamptz not null
);
alter table public.training_ergo_credit_holds enable row level security;
revoke all on public.training_ergo_credit_holds from public,anon,authenticated;

create function public.reserve_training_ergo_credits(target_key text, consent_version bigint, lease_id uuid, available_usd numeric, maximum_usd numeric)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if not (available_usd between 0 and 5 and maximum_usd > 0 and maximum_usd <= available_usd) then return false; end if;
 if not exists(select 1 from public.ai_preferences where owner_id=auth.uid() and enabled and revision=consent_version
    and disclosure_version='training-vercel-openrouter-v1' for share) then return false; end if;
 perform pg_advisory_xact_lock(hashtext('training-ergo-credit-holds'));
 if not exists(select 1 from public.openrouter_analysis_cache where owner_id=auth.uid() and kind='training'
    and evidence_key=target_key and consent_revision=consent_version and lease=lease_id for share) then return false; end if;
 delete from public.training_ergo_credit_holds where expires_at <= now();
 if (select coalesce(sum(hold.maximum_usd),0) from public.training_ergo_credit_holds hold) + maximum_usd > available_usd then return false; end if;
 -- Keep the maximum reserved after timeouts and while the remote balance catches up.
 insert into public.training_ergo_credit_holds values(lease_id, maximum_usd, now() + interval '10 minutes')
 on conflict do nothing;
 return found;
end $$;
revoke all on function public.reserve_training_ergo_credits(text,bigint,uuid,numeric,numeric) from public,anon;
grant execute on function public.reserve_training_ergo_credits(text,bigint,uuid,numeric,numeric) to authenticated;

commit;
