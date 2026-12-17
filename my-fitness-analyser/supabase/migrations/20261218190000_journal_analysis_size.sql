begin;

-- An evidence-linked interpretation and optional lesson share one cache entry.
create or replace function public.finish_openrouter_analysis(analysis_kind text,target_key text,consent_version bigint,lease_id uuid,selection jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if selection is not null and (not public.openrouter_consent(analysis_kind,consent_version) or
    jsonb_typeof(selection)<>'object' or
    pg_column_size(selection)>(case when analysis_kind='training' then 16384 else 4096 end)) then return false; end if;
 update public.openrouter_analysis_cache set choice=coalesce(selection,choice),lease=null
 where owner_id=auth.uid() and kind=analysis_kind and evidence_key=target_key and consent_revision=consent_version
 and lease=lease_id and (selection is null or attempted_at>now()-interval '3 minutes');
 return found;
end $$;

-- Both analysis kinds use the same guarded Vercel credit pool.
create or replace function public.reserve_training_ergo_credits(target_key text, consent_version bigint, lease_id uuid, available_usd numeric, maximum_usd numeric)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if not (available_usd between 0 and 5 and maximum_usd > 0 and maximum_usd <= available_usd) then return false; end if;
 if not exists(select 1 from public.ai_preferences where owner_id=auth.uid() and enabled and revision=consent_version
    and disclosure_version='fitness-ai-sharing-v1' for share) then return false; end if;
 perform pg_advisory_xact_lock(hashtext('training-ergo-credit-holds'));
 if not exists(select 1 from public.openrouter_analysis_cache where owner_id=auth.uid() and kind in ('training','weight')
    and evidence_key=target_key and consent_revision=consent_version and lease=lease_id for share) then return false; end if;
 delete from public.training_ergo_credit_holds where expires_at <= now();
 if (select coalesce(sum(hold.maximum_usd),0) from public.training_ergo_credit_holds hold) + maximum_usd > available_usd then return false; end if;
 -- Keep the maximum reserved after timeouts and while the remote balance catches up.
 insert into public.training_ergo_credit_holds values(lease_id, maximum_usd, now() + interval '10 minutes')
 on conflict do nothing;
 return found;
end $$;

commit;
