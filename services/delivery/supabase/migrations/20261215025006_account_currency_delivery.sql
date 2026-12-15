-- Los importes históricos se registraron en quetzales. El país de la audiencia
-- nunca decide la moneda de la cuenta comercial. Los cargos PayPal siguen en USD.
alter table public.taskflow_ads_advertiser_enrollment
 add column if not exists registration_country text check (registration_country ~ '^[A-Z]{2}$'),
 add column if not exists budget_currency text generated always as
 (case registration_country when 'GT' then 'GTQ' when 'MX' then 'MXN' else 'USD' end) stored;
update public.taskflow_ads_advertiser_enrollment a set registration_country='GT'
 where registration_country is null and exists
 (select 1 from public.taskflow_ads_delivery_campaigns c where c.owner_uid=a.owner_uid);

alter table public.taskflow_ads_delivery_campaigns
 add column if not exists creative_hashes jsonb not null default '{}'::jsonb;

alter table public.taskflow_ads_promotion_policy
 add column if not exists delivery_free boolean not null default true;

create or replace function public.taskflow_ads_account_country(p_uid text,p_country text)
returns text language plpgsql security invoker set search_path = pg_catalog, public as $$
declare country_code text;
begin
 if p_country is null or p_country !~ '^[A-Z]{2}$' then raise exception 'INVALID_COUNTRY';end if;
 update public.taskflow_ads_advertiser_enrollment set registration_country=p_country where owner_uid=p_uid and registration_country is null;
 select registration_country into strict country_code from public.taskflow_ads_advertiser_enrollment where owner_uid=p_uid;
 return country_code;
end $$;
revoke execute on function public.taskflow_ads_account_country(text,text) from public,anon,authenticated;
grant execute on function public.taskflow_ads_account_country(text,text) to service_role;

CREATE OR REPLACE FUNCTION public.taskflow_ads_bill_campaign(p_campaign_id text, p_owner_uid text, p_account_created_at timestamp with time zone, p_owner_enabled boolean, p_is_approved boolean)
 RETURNS TABLE(eligible boolean, billing_state text, trial_expires_at timestamp with time zone)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
 v_campaign record;v_launch timestamptz;v_rate numeric;v_trial record;
 v_today date;v_days integer;v_gtq bigint;v_usd bigint;v_balance bigint;
 v_had_charge boolean;v_state text;v_allowed boolean;
begin
 select * into v_campaign from public.taskflow_ads_delivery_campaigns c
  where c.campaign_id=p_campaign_id and c.owner_uid=p_owner_uid for update;
 if not found then raise exception 'CAMPAIGN_NOT_FOUND';end if;
 v_today=(now() at time zone 'America/Guatemala')::date;
 v_allowed=coalesce(p_owner_enabled,false) and coalesce(p_is_approved,false) and
    coalesce(v_campaign.goal_suspended,false)=false
    and (v_campaign.start_date is null or v_campaign.start_date<=v_today)
    and (v_campaign.end_date is null or v_campaign.end_date>=v_today);
 -- Hasta nuevo aviso, no consumir pruebas ni saldos. Solo campañas vigentes.
 if coalesce((select delivery_free from public.taskflow_ads_promotion_policy where policy_id=1),true) then
  eligible=v_allowed and coalesce(array_length(v_campaign.creative_ids,1),0)>0
    and (coalesce(v_campaign.impression_goal,0)=0 or v_campaign.goal_delivered<v_campaign.impression_goal);
  v_state=case when eligible then 'complimentary' else 'inactive' end;
  update public.taskflow_ads_delivery_campaigns set billing_state=v_state,billing_trial_expires_at=null,
   billing_last_checked_at=now(),billing_owner_enabled=p_owner_enabled,billing_approved=p_is_approved,
   is_eligible=eligible where campaign_id=p_campaign_id;
  billing_state=v_state;trial_expires_at=null;return next;return;
 end if;
 -- No aplicar el mecanismo anterior de cargos GTQ a presupuestos en otra moneda.
 if not exists(select 1 from public.taskflow_ads_advertiser_enrollment
    where owner_uid=p_owner_uid and budget_currency='GTQ') then
  raise exception 'LOCAL_BILLING_NOT_ENABLED';
 end if;
 select launch_at,gtq_per_usd into v_launch,v_rate from public.taskflow_ads_promotion_policy where policy_id=1;
 if p_account_created_at is null or p_account_created_at<v_launch then
  v_state='legacy';eligible=v_allowed;
  update public.taskflow_ads_delivery_campaigns
   set billing_state=v_state,billing_trial_expires_at=null,
       billing_last_checked_at=now(),billing_owner_enabled=p_owner_enabled,
       billing_approved=p_is_approved,is_eligible=eligible
   where campaign_id=p_campaign_id;
  billing_state=v_state;trial_expires_at=null;return next;return;
 end if;
 if v_allowed then
  insert into public.taskflow_ads_trial_grants(owner_uid,campaign_id,created_at,expires_at)
    values(p_owner_uid,p_campaign_id,now(),now()+interval '7 days')
   on conflict do nothing;
 end if;
 select g.campaign_id,g.expires_at into v_trial
   from public.taskflow_ads_trial_grants g where g.owner_uid=p_owner_uid;
 trial_expires_at=case when v_trial.campaign_id=p_campaign_id then v_trial.expires_at else null end;
 if not v_allowed then
  v_state='inactive';eligible=false;
 elsif v_trial.campaign_id=p_campaign_id and now()<v_trial.expires_at then
  v_state='trial';eligible=true;
 else
  v_state='balance_required';eligible=false;
  if v_rate is not null and v_rate>0 then
   v_gtq=greatest(0,coalesce(v_campaign.budget_cents,0));
   if v_campaign.budget_type='total' then
     if v_campaign.start_date is null or v_campaign.end_date is null or v_campaign.end_date<v_campaign.start_date
     then v_gtq=0;
     else
       v_days=v_campaign.end_date-v_campaign.start_date+1;
       v_gtq=ceil(v_gtq::numeric/v_days)::bigint;
     end if;
   end if;
   if v_gtq>0 then
     v_usd=ceil(v_gtq::numeric/v_rate)::bigint;
     select exists(select 1 from public.taskflow_ads_daily_charges
      where campaign_id=p_campaign_id and charge_day=v_today) into v_had_charge;
     if v_had_charge then v_state='paid';eligible=true;
     else
       select b.available_cents into v_balance from public.taskflow_ads_balances b
        where b.uid=p_owner_uid and b.currency='USD' for update;
       if coalesce(v_balance,0)>=v_usd then
        update public.taskflow_ads_balances set available_cents=available_cents-v_usd,
         updated_at=now() where uid=p_owner_uid;
        insert into public.taskflow_ads_daily_charges(campaign_id,charge_day,owner_uid,gtq_budget_cents,usd_debit_cents,gtq_per_usd)
         values(p_campaign_id,v_today,p_owner_uid,v_gtq,v_usd,v_rate);
        -- Gasto registrado en taskflow_ads_daily_charges; el libro PayPal solo admite pagos/reembolsos.
        v_state='paid';eligible=true;
       else
        v_state='insufficient_balance';eligible=false;
       end if;
     end if;
   end if;
  else v_state='rate_unconfigured';end if;
 end if;
 update public.taskflow_ads_delivery_campaigns set billing_state=v_state,
  billing_trial_expires_at=trial_expires_at,billing_last_checked_at=now(),
  billing_owner_enabled=p_owner_enabled,billing_approved=p_is_approved,is_eligible=eligible
 where campaign_id=p_campaign_id;
 billing_state=v_state;return next;
end $function$;

-- Recalcular únicamente las autorizaciones vigentes. Sin alterar presupuestos,
-- aprobaciones, pausas, saldos, historial de pruebas ni metas.
update public.taskflow_ads_delivery_campaigns c
 set billing_state='complimentary',billing_trial_expires_at=null,billing_last_checked_at=now(),is_eligible=true
where (select delivery_free from public.taskflow_ads_promotion_policy where policy_id=1)
 and c.billing_owner_enabled and c.billing_approved and not c.goal_suspended
 and coalesce(array_length(c.creative_ids,1),0)>0 and (coalesce(c.impression_goal,0)=0 or c.goal_delivered<c.impression_goal)
 and (c.start_date is null or c.start_date<=(now() at time zone 'America/Guatemala')::date)
 and (c.end_date is null or c.end_date>=(now() at time zone 'America/Guatemala')::date);
