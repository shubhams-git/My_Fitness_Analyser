begin;

-- Earlier disclosures authorised narrower scopes. Existing members make a new choice.
create or replace function public.set_ai_preference(allow_analysis boolean,disclosure text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare member uuid:=auth.uid(); saved public.ai_preferences;
begin
 if not exists(select 1 from public.fitness_owners where owner_id=member) then raise insufficient_privilege;end if;
 if allow_analysis is null or disclosure is distinct from 'fitness-ai-sharing-v1'
   then raise exception 'Review the current AI sharing notice in Account.' using errcode='PT409';end if;
 perform pg_advisory_xact_lock(hashtext('ai:'||member::text));
 insert into public.ai_preferences(owner_id,enabled,disclosure_version) values(member,allow_analysis,disclosure)
 on conflict(owner_id) do update set enabled=excluded.enabled,disclosure_version=excluded.disclosure_version,
  revision=ai_preferences.revision+1,updated_at=now()
 where (ai_preferences.enabled,ai_preferences.disclosure_version) is distinct from (excluded.enabled,excluded.disclosure_version)
 returning * into saved;
 if found then
  insert into public.ai_consent_events(owner_id,revision,enabled,disclosure_version)
   values(saved.owner_id,saved.revision,saved.enabled,saved.disclosure_version);
 else
  select * into saved from public.ai_preferences where owner_id=member;
 end if;
 return jsonb_build_object('enabled',saved.enabled,'revision',saved.revision,'disclosureVersion',saved.disclosure_version);
end $$;

revoke execute on function public.set_weight_ai_preference(boolean,text) from authenticated;

create or replace function public.openrouter_consent(analysis_kind text,consent_version bigint) returns boolean
language plpgsql set search_path='' as $$
begin
 if analysis_kind is null or analysis_kind not in ('training','weight') then return false;end if;
 perform 1 from public.ai_preferences where owner_id=auth.uid() and enabled and revision=consent_version
   and disclosure_version='fitness-ai-sharing-v1' for share;
 return found;
end $$;

create or replace function public.finish_openrouter_analysis(analysis_kind text,target_key text,consent_version bigint,lease_id uuid,selection jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if selection is not null and (not public.openrouter_consent(analysis_kind,consent_version) or
    jsonb_typeof(selection)<>'object' or
    pg_column_size(selection)>(case when analysis_kind='training' then 16384 else 1024 end)) then return false; end if;
 update public.openrouter_analysis_cache set choice=coalesce(selection,choice),lease=null
 where owner_id=auth.uid() and kind=analysis_kind and evidence_key=target_key and consent_revision=consent_version
 and lease=lease_id and (selection is null or attempted_at>now()-interval '3 minutes');
 return found;
end $$;

create or replace function public.reserve_training_ergo_credits(target_key text, consent_version bigint, lease_id uuid, available_usd numeric, maximum_usd numeric)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if not (available_usd between 0 and 5 and maximum_usd > 0 and maximum_usd <= available_usd) then return false; end if;
 if not exists(select 1 from public.ai_preferences where owner_id=auth.uid() and enabled and revision=consent_version
    and disclosure_version='fitness-ai-sharing-v1' for share) then return false; end if;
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
create or replace function public.lift_manifest() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
  'sharing',exists(select 1 from public.ai_preferences where owner_id=auth.uid() and enabled
    and disclosure_version='fitness-ai-sharing-v1'),
  'pending',count(*) filter(where status='queued'),
  'records',coalesce(jsonb_object_agg(session_key,jsonb_build_array(digest,status)),'{}'::jsonb))
 from public.lift_records where owner_id=auth.uid();
$$;

create or replace function public.sync_lift_records(entries jsonb,source_revision bigint) returns jsonb language plpgsql security definer set search_path='' as $$
declare own uuid:=auth.uid(); v bigint; item jsonb; queued boolean; affected int; total int:=0;
begin
 if not exists(select 1 from public.fitness_owners where owner_id=own) or source_revision<1 or jsonb_array_length(entries)>1200
   or pg_column_size(entries)>12000000 then raise exception 'Invalid records';end if;
 select revision into v from public.ai_preferences where owner_id=own and enabled
   and disclosure_version='fitness-ai-sharing-v1' for share;
 for item in select jsonb_array_elements(entries) loop
   queued:=v is not null and jsonb_typeof(item->'input')='array' and length(item->>'signature')=64;
   insert into public.lift_records as t(owner_id,session_key,digest,source_revision,result,status,consent,payload,signature)
    values(own,item->>'id',item->>'hash',source_revision,item->'value',case when queued then 'queued' else 'parsed' end,
      v,case when queued then item->'input' end,case when queued then item->>'signature' end)
    on conflict(owner_id,session_key) do update set
      digest=excluded.digest,source_revision=excluded.source_revision,result=excluded.result,status=excluded.status,
      job=gen_random_uuid(),consent=v,payload=excluded.payload,signature=excluded.signature,nonce=null,lease=null,due=now(),tries=0,model=null,updated_at=now()
     where t.source_revision<=excluded.source_revision and (t.digest<>excluded.digest or
       (queued and (t.status='parsed' or (t.status<>'reviewed' and t.consent is distinct from v))));
   get diagnostics affected=row_count;
   total:=total+affected;
 end loop;
 if total>0 and v is not null then
   begin perform public.dispatch_lifts();exception when others then null;end;
 end if;
 return jsonb_build_object('changed',total,'pending',(select count(*) from public.lift_records where owner_id=own and status='queued'));
end $$;

create or replace function public.claim_lift(task uuid,cap uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.lift_records;
begin
 update public.lift_records t set lease=gen_random_uuid(),nonce=null
  where job=task and nonce=cap and status='queued' and due>now()
   and exists(select 1 from public.ai_preferences p where p.owner_id=t.owner_id and p.enabled and p.disclosure_version='fitness-ai-sharing-v1' and p.revision=t.consent)
  returning t.* into r;
 if not found then return null;end if;
 return jsonb_build_object('lease',r.lease,'owner',r.owner_id,'id',r.session_key,'hash',r.digest,'input',r.payload,'value',r.result,'signature',r.signature,'tries',r.tries);
end $$;
create or replace function public.lift_allowed(task uuid,token uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.lift_records t join public.ai_preferences p on p.owner_id=t.owner_id and p.enabled and p.disclosure_version='fitness-ai-sharing-v1' and p.revision=t.consent
 where job=task and lease=token and status='queued' and due>now());
$$;

update public.lift_records as lift set status='parsed',payload=null,signature=null,nonce=null,lease=null
where status='queued' and not exists(select 1 from public.ai_preferences as pref where pref.owner_id=lift.owner_id
 and pref.enabled and pref.disclosure_version='fitness-ai-sharing-v1' and pref.revision=lift.consent);

commit;
