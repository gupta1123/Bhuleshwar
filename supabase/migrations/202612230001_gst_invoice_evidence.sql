begin;
-- Opt-in, company-scoped. No role assignments or posting permissions change.
insert into public.access_permissions(key) values ('purchases.evidence') on conflict do nothing;

create or replace function public.access_gst_invoice_evidence(
 p_actor uuid,p_org text,p_company uuid,p_connection uuid,p_guid text,p_year text,
 p_run uuid,p_key text,p_command uuid default null
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
 c public.tally_connections;
 book jsonb;
 payload_data jsonb;
 job public.tally_bridge_commands;
 company_name text;
begin
 perform 1 from public.access_organizations where id=p_org for share;
 perform public.access_assert_permission(p_actor,p_org,'purchases.view',p_company);
 perform public.access_assert_permission(p_actor,p_org,'purchases.evidence',p_company);
 select t.* into c from public.tally_connections t
 join public.access_companies a on a.organization_id=t.organization_id and a.server_installation_id=t.installation_id
 where t.id=p_connection and t.organization_id=p_org and t.revoked_at is null and a.id=p_company
 and exists(select 1 from public.access_company_links l where l.organization_id=p_org and l.company_id=p_company
   and l.connection_id=t.id and l.installation_id=t.installation_id and l.company_guid=p_guid and l.financial_year=p_year)
 for share of t,a;
 if not found then raise exception 'Company server unavailable' using errcode='42501'; end if;
 company_name := public.access_tally_company_name(c.id,p_guid,p_year,p_company,p_org);
 if company_name is null then raise exception 'Company unavailable' using errcode='42501'; end if;

 -- Only an existing books-side record may specify a ledger and bill reference.
 select coalesce(nullif(i.books,'null'::jsonb),i.g2b->'laterBooking') into strict book
 from public.gst_recon_items i join public.gst_recon_runs r on r.id=i.run_id
 where r.id=p_run and i.item_key=p_key and r.status='complete' and i.bucket<>'duplicate'
 and r.organization_id=p_org and i.organization_id=p_org and r.company_key=p_company::text;
 if coalesce(length(trim(book->>'supplierName')),0) not between 1 and 500
 or book->>'supplierName' in ('—',book->>'gstin')
 or coalesce(length(trim(book->>'invoiceNo')),0) not between 1 and 200
 or coalesce(book->>'invoiceDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
 then raise exception 'Missing bill reference' using errcode='22023'; end if;
 payload_data:=jsonb_build_object('action','gst_invoice_evidence','companyName',company_name,
   'companyGuid',p_guid,'financialYear',p_year,'runId',p_run,'itemKey',p_key,
   'ledgerName',book->>'supplierName','invoice',book->>'invoiceNo','invoiceDate',book->>'invoiceDate',
   'voucherNumber',book->>'voucherNumber','voucherDate',book#>>'{raw,voucherDate}');
 if p_command is not null then
   select j.* into strict job from public.tally_bridge_commands j
   join public.access_command_authority a on a.command_id=j.id
   where j.id=p_command and a.initiating_user_id=p_actor and a.company_id=p_company
   and a.organization_id=p_org and a.permission='purchases.evidence'
   and j.organization_id=p_org and j.connection_id=c.id and j.installation_id=c.installation_id
   and j.session_generation=c.session_generation and j.command_type='server_support'
   and j.company_guid=p_guid and j.financial_year=p_year and j.payload @> payload_data;
   return jsonb_build_object('id',job.id,'status',job.status,'result',
     case when job.status='succeeded' then jsonb_build_object('supplierEvidence',job.result->'supplierEvidence') end);
 end if;
 if not coalesce(c.agent_capabilities ? 'gst-invoice-evidence-v1',false)
 then raise exception 'Update connector' using errcode='55000'; end if;
 if c.last_tally_reachable is not true or c.last_company_loaded is not true
 or c.last_company_name is distinct from company_name
 or not coalesce(c.last_heartbeat_at>=now()-interval '45 seconds',false)
 then raise exception 'Open company in Tally' using errcode='55000'; end if;
 insert into public.tally_bridge_commands(connection_id,owner_user_id,organization_id,installation_id,session_generation,
   company_guid,financial_year,command_type,status,priority,payload,protocol_version,job_class,max_attempts,deadline_at)
 values(c.id,c.owner_user_id,p_org,c.installation_id,c.session_generation,p_guid,p_year,'server_support','queued',10,
   payload_data,1,'tally_read',1,now()+interval '5 minutes') returning * into job;
 insert into public.access_command_authority(command_id,organization_id,company_id,initiating_user_id,permission)
 values(job.id,p_org,p_company,p_actor,'purchases.evidence');
 return jsonb_build_object('id',job.id,'status',job.status);
end $$;
revoke all on function public.access_gst_invoice_evidence(uuid,text,uuid,uuid,text,text,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.access_gst_invoice_evidence(uuid,text,uuid,uuid,text,text,uuid,text,uuid) to service_role;

-- Recheck both grants when Tally claims the read, including revocations after enqueue.
create or replace function public.access_guard_gst_evidence() returns trigger
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare a public.access_command_authority;
begin
 select * into strict a from public.access_command_authority where command_id=new.id
   and organization_id=new.organization_id and permission='purchases.evidence';
 perform public.access_assert_permission(a.initiating_user_id,a.organization_id,'purchases.view',a.company_id);
 perform public.access_assert_permission(a.initiating_user_id,a.organization_id,'purchases.evidence',a.company_id);
 return new;
end $$;
revoke all on function public.access_guard_gst_evidence() from public,anon,authenticated;
drop trigger if exists gst_evidence_scope on public.tally_bridge_commands;
create trigger gst_evidence_scope before update of status on public.tally_bridge_commands for each row
 when (old.status='queued' and new.status='claimed' and new.payload->>'action'='gst_invoice_evidence')
 execute function public.access_guard_gst_evidence();
commit;
