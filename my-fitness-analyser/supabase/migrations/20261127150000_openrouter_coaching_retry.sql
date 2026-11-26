begin;

create function public.next_openrouter_coaching_slot(target_key text, consent_version bigint, lease_id uuid)
returns bigint language plpgsql security definer set search_path='' as $$
begin
 if not public.openrouter_consent('training',consent_version) or not exists(
  select 1 from public.openrouter_analysis_cache
  where owner_id=auth.uid() and kind='training' and evidence_key=target_key
  and consent_revision=consent_version and lease=lease_id
 ) then return null; end if;
 return nextval('public.openrouter_analysis_slot');
end $$;
revoke all on function public.next_openrouter_coaching_slot(text,bigint,uuid) from public,anon;
grant execute on function public.next_openrouter_coaching_slot(text,bigint,uuid) to authenticated;

commit;
