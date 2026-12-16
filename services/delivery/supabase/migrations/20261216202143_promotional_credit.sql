-- Crédito en centavos de la moneda de registro. Las recargas PayPal y las
-- suscripciones no son una fuente de débitos para estas promociones.
create table public.taskflow_ads_promo_accounts(
 owner_uid text primary key references public.taskflow_ads_advertiser_enrollment(owner_uid) on delete cascade,
 currency text not null check (currency in ('GTQ','USD','MXN')),
 initial_minor bigint not null check(initial_minor>0),
 balance_minor bigint not null check(balance_minor>=0),
 gtq_per_usd numeric, mxn_per_usd numeric, quoted_at timestamptz,
 created_at timestamptz not null default now()
);
create table public.taskflow_ads_promo_refills(
 ref uuid primary key,owner_uid text not null references public.taskflow_ads_promo_accounts(owner_uid) on delete cascade,
 amount_minor bigint not null check(amount_minor>0), created_at timestamptz not null default now()
);
alter table public.taskflow_ads_promo_accounts enable row level security;
alter table public.taskflow_ads_promo_refills enable row level security;
revoke all on public.taskflow_ads_promo_accounts,public.taskflow_ads_promo_refills from public,anon,authenticated;
grant select,insert,update,delete on public.taskflow_ads_promo_accounts,public.taskflow_ads_promo_refills to service_role;
create index taskflow_promo_latest_rate on public.taskflow_ads_promo_accounts(quoted_at desc) where quoted_at is not null;
create index taskflow_promo_owner_refills on public.taskflow_ads_promo_refills(owner_uid);
create index if not exists taskflow_ads_reservations_pending on public.taskflow_ads_delivery_selections(campaign_id,selected_at) where impression_at is null;
alter table public.taskflow_ads_delivery_selections add column promo_debit_minor smallint not null default 0 check(promo_debit_minor in (0,5));

-- Una sola concesión por cuenta, incluso con reintentos o registros simultáneos.
create or replace function public.taskflow_ads_welcome_credit(p_uid text,p_gtq numeric,p_mxn numeric,p_quote timestamptz)
returns public.taskflow_ads_promo_accounts language plpgsql security invoker set search_path=pg_catalog,public as $$
declare a public.taskflow_ads_promo_accounts;cur text;amount bigint;
begin
 select budget_currency into strict cur from public.taskflow_ads_advertiser_enrollment
   where owner_uid=p_uid and registration_country is not null for update;
 select * into a from public.taskflow_ads_promo_accounts where owner_uid=p_uid;
 if found then return a;end if;
 if cur='GTQ' then
  amount=500000;p_gtq=null;p_mxn=null;p_quote=null;
 else
  if p_quote is null or p_quote<now()-interval '72 hours' or p_quote>now()+interval '5 minutes'
     or p_gtq is null or p_mxn is null or p_gtq not between 1 and 100 or p_mxn not between 1 and 100 then
   raise exception 'QUOTE_REQUIRED';
  end if;
  amount=round(500000::numeric*(case when cur='MXN' then p_mxn else 1 end)/p_gtq);
 end if;
 insert into public.taskflow_ads_promo_accounts(owner_uid,currency,initial_minor,balance_minor,gtq_per_usd,mxn_per_usd,quoted_at)
 values(p_uid,cur,amount,amount,p_gtq,p_mxn,p_quote) returning * into a;
 return a;
end $$;

-- Una autorización de entrega nunca cobra un presupuesto diario completo.
create or replace function public.taskflow_ads_bill_campaign(p_campaign_id text,p_owner_uid text,p_account_created_at timestamptz,p_owner_enabled boolean,p_is_approved boolean)
returns table(eligible boolean,billing_state text,trial_expires_at timestamptz)
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare c public.taskflow_ads_delivery_campaigns; balance bigint; d date:=(now() at time zone 'America/Guatemala')::date; state_code text;
begin
 select balance_minor into balance from public.taskflow_ads_promo_accounts where owner_uid=p_owner_uid for update;
 select * into strict c from public.taskflow_ads_delivery_campaigns where campaign_id=p_campaign_id and owner_uid=p_owner_uid for update;
 eligible=coalesce(p_owner_enabled and p_is_approved and not c.goal_suspended and
  (c.start_date is null or c.start_date<=d) and (c.end_date is null or c.end_date>=d) and
  cardinality(c.creative_ids)>0 and (coalesce(c.impression_goal,0)=0 or c.goal_delivered<c.impression_goal),false);
 state_code=case when not eligible then 'inactive' when balance is null then 'balance_required'
   when balance<5 then 'insufficient_balance' else 'promotional' end;
 eligible=state_code='promotional';
 update public.taskflow_ads_delivery_campaigns set billing_state=state_code,billing_trial_expires_at=null,
  billing_last_checked_at=now(),billing_owner_enabled=p_owner_enabled,billing_approved=p_is_approved,is_eligible=eligible
 where campaign_id=p_campaign_id;
 billing_state=state_code;trial_expires_at=null;return next;
end $$;

-- Solo el servicio puede acreditar una reposición verificada. La referencia
-- evita abonos duplicados. No reactivar las campañas pausadas por su dueño.
create or replace function public.taskflow_ads_refill_promo(p_ref uuid,p_uid text,p_currency text,p_minor bigint)
returns bigint language plpgsql security invoker set search_path=pg_catalog,public as $$
declare balance bigint;r record;
begin
 select balance_minor into strict balance from public.taskflow_ads_promo_accounts where owner_uid=p_uid and currency=p_currency for update;
 insert into public.taskflow_ads_promo_refills(ref,owner_uid,amount_minor) values(p_ref,p_uid,p_minor) on conflict do nothing;
 if not found then
  if not exists(select 1 from public.taskflow_ads_promo_refills where ref=p_ref and owner_uid=p_uid and amount_minor=p_minor) then raise exception 'REFILL_CONFLICT';end if;
  return balance;
 end if;
 update public.taskflow_ads_promo_accounts set balance_minor=balance_minor+p_minor where owner_uid=p_uid returning balance_minor into balance;
 if balance>=5 then
  for r in select * from public.taskflow_ads_delivery_campaigns where owner_uid=p_uid and billing_state='insufficient_balance' and billing_owner_enabled and billing_approved for update loop
   perform public.taskflow_ads_bill_campaign(r.campaign_id,p_uid,now(),r.billing_owner_enabled,r.billing_approved);
  end loop;
 end if;
 return balance;
end $$;
revoke all on function public.taskflow_ads_welcome_credit(text,numeric,numeric,timestamptz), public.taskflow_ads_refill_promo(uuid,text,text,bigint) from public,anon,authenticated;
grant execute on function public.taskflow_ads_welcome_credit(text,numeric,numeric,timestamptz), public.taskflow_ads_refill_promo(uuid,text,text,bigint) to service_role;

-- La reserva y la confirmación bloquean primero la cuenta y después la campaña.
-- Dos anuncios del mismo anunciante no pueden gastar los últimos centavos a la vez.
CREATE OR REPLACE FUNCTION public.taskflow_ads_register_creative_selection(p_hash text, p_campaign_id text, p_placement text, p_slot text, p_creative_id text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
 v public.taskflow_ads_delivery_campaigns%ROWTYPE;
 v_count integer;
 v_pending integer;
 v_token uuid;v_balance bigint;
 v_day date:=(now() AT TIME ZONE 'America/Guatemala')::date;
BEGIN
 IF p_hash !~ '^[0-9a-f]{64}$' OR p_campaign_id !~ '^[A-Za-z0-9_-]{3,128}$'
  OR p_slot !~ '^[A-Za-z0-9_-]{2,50}$' OR p_creative_id !~ '^[A-Za-z0-9_-]{3,128}$'
  OR p_placement NOT IN ('banner','entry','interaction')
 THEN RETURN NULL; END IF;
 SELECT a.balance_minor INTO v_balance FROM public.taskflow_ads_promo_accounts a
   JOIN public.taskflow_ads_delivery_campaigns c ON c.owner_uid=a.owner_uid
   WHERE c.campaign_id=p_campaign_id FOR UPDATE OF a;
 IF v_balance IS NULL OR v_balance<5 THEN RETURN NULL; END IF;
 SELECT * INTO v FROM public.taskflow_ads_delivery_campaigns
  WHERE campaign_id=p_campaign_id AND is_eligible=true FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF (v.goal_suspended or (case when v.budget_type='daily' then
    case when v.counted_day=v_day then v.counted_daily else 0 end
    else v.counted_total end)>=least(10000000,floor(v.budget_cents::numeric/5))) THEN RETURN NULL; END IF;
 IF (v.start_date IS NOT NULL AND v.start_date>v_day)
  OR (v.end_date IS NOT NULL AND v.end_date<v_day)
  OR NOT (p_creative_id=ANY(v.creative_ids))
  OR COALESCE(v.creative_placements->>p_creative_id,v.placement)<>p_placement
  OR (v.impression_goal>0 AND v.goal_delivered>=v.impression_goal)
 THEN RETURN NULL; END IF;

 SELECT count(*) INTO v_count FROM public.taskflow_ads_delivery_selections
  WHERE session_hash=p_hash AND campaign_id=p_campaign_id AND day=v_day AND impression_at IS NOT NULL;
 IF v_count>=v.frequency_cap THEN RETURN NULL; END IF;

 -- Reutilizar un token aún vigente en el mismo espacio, sin consumir otra reserva.
 SELECT s.selection_token INTO v_token FROM public.taskflow_ads_delivery_selections s
  WHERE s.session_hash=p_hash AND s.campaign_id=p_campaign_id AND s.slot=p_slot
   AND s.day=v_day AND s.creative_id=p_creative_id AND s.placement=p_placement
   AND s.selected_at>=now()-interval '15 minutes'
   AND s.impression_at IS NULL AND s.click_at IS NULL
  ORDER BY s.selected_at DESC LIMIT 1;
 IF v_token IS NOT NULL THEN RETURN v_token; END IF;

 -- Evitar reservar dos veces la última impresión antes de recibir confirmación.
 SELECT count(*) INTO v_pending FROM public.taskflow_ads_delivery_selections
  WHERE campaign_id=p_campaign_id AND impression_at IS NULL AND day=v_day
   AND selected_at>=now()-interval '15 minutes';
 IF v_pending+(case when v.budget_type='daily' then
    case when v.counted_day=v_day then v.counted_daily else 0 end
    else v.counted_total end)>=least(10000000,floor(v.budget_cents::numeric/5))
 THEN RETURN NULL; END IF;
 IF v.impression_goal>0 THEN
  SELECT count(*) INTO v_pending FROM public.taskflow_ads_delivery_selections
   WHERE campaign_id=p_campaign_id AND impression_at IS NULL
    AND selected_at >= greatest(now()-interval '15 minutes',v.goal_approved_at);
  IF v.goal_delivered+v_pending>=v.impression_goal THEN RETURN NULL; END IF;
 END IF;

 IF v_balance/5 <= (select count(*) from public.taskflow_ads_delivery_selections s
    join public.taskflow_ads_delivery_campaigns c using(campaign_id)
    where c.owner_uid=v.owner_uid and s.impression_at is null and s.day=v_day
      and s.selected_at>=now()-interval '15 minutes') THEN RETURN NULL; END IF;
 INSERT INTO public.taskflow_ads_delivery_selections
  (session_hash,campaign_id,placement,slot,day,creative_id)
 VALUES(p_hash,p_campaign_id,p_placement,p_slot,v_day,p_creative_id)
 RETURNING selection_token INTO v_token;
 RETURN v_token;
END;
$function$;

CREATE OR REPLACE FUNCTION public.taskflow_ads_confirm_creative_selection(p_token uuid, p_hash text, p_campaign_id text, p_creative_id text, p_slot text, p_event text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_campaign public.taskflow_ads_delivery_campaigns%ROWTYPE;
 v_selection public.taskflow_ads_delivery_selections%ROWTYPE;
 v_count_goal boolean;v_balance bigint;
 v_day date:=(now() AT TIME ZONE 'America/Guatemala')::date;
BEGIN
 IF p_hash !~ '^[0-9a-f]{64}$' OR p_campaign_id !~ '^[A-Za-z0-9_-]{3,128}$'
  OR p_creative_id !~ '^[A-Za-z0-9_-]{3,128}$'
  OR p_slot !~ '^[A-Za-z0-9_-]{2,50}$'
  OR p_event NOT IN ('impression','click') THEN RETURN 'invalid';END IF;
 SELECT a.balance_minor INTO v_balance FROM public.taskflow_ads_promo_accounts a
   JOIN public.taskflow_ads_delivery_campaigns c ON c.owner_uid=a.owner_uid
   WHERE c.campaign_id=p_campaign_id FOR UPDATE OF a;
 SELECT * INTO v_campaign FROM public.taskflow_ads_delivery_campaigns
 WHERE campaign_id=p_campaign_id FOR UPDATE;
 IF NOT FOUND THEN RETURN 'invalid';END IF;
 SELECT * INTO v_selection FROM public.taskflow_ads_delivery_selections
 WHERE selection_token=p_token AND campaign_id=p_campaign_id FOR UPDATE;
 IF NOT FOUND OR v_selection.session_hash<>p_hash OR v_selection.creative_id<>p_creative_id
 OR v_selection.slot<>p_slot THEN RETURN 'invalid';END IF;
 IF p_event='impression' AND v_selection.impression_at IS NOT NULL THEN RETURN 'duplicate';END IF;
 IF p_event='click' AND v_selection.click_at IS NOT NULL THEN RETURN 'duplicate';END IF;
 IF v_selection.selected_at > now() OR v_selection.selected_at < now()-interval '15 minutes' THEN RETURN 'expired';END IF;
 IF p_event='click' THEN
  -- A genuine click can occur before one full second of visibility.
  -- Record it as a click only; never fabricate a viewable impression.
  IF NOT v_campaign.is_eligible AND v_selection.impression_at IS NULL THEN RETURN 'inactive';END IF;
  UPDATE public.taskflow_ads_delivery_selections SET click_at=now() WHERE selection_token=p_token;
  RETURN 'recorded';
 END IF;
 IF NOT v_campaign.is_eligible THEN RETURN 'inactive';END IF;
 -- Defense in depth: the server does not accept an impression immediately
 -- after issuing the selection token. The TaskFlow client verifies loading
 -- and at least 50% uninterrupted visibility during a full second.
 IF v_selection.selected_at>now()-interval '1 second' THEN RETURN 'not_viewable';END IF;
 -- La fila de la campaña ya está bloqueada. Dos confirmaciones simultáneas
 -- no deben superar el saldo de impresiones ni el límite de frecuencia.
 IF v_selection.day<>v_day OR NOT (p_creative_id=ANY(v_campaign.creative_ids))
   OR (v_campaign.end_date IS NOT NULL AND v_campaign.end_date<v_day)
   OR (v_campaign.start_date IS NOT NULL AND v_campaign.start_date>v_day)
 THEN RETURN 'inactive';END IF;
 IF (v_campaign.goal_suspended or (case when v_campaign.budget_type='daily' then
    case when v_campaign.counted_day=v_day then v_campaign.counted_daily else 0 end
    else v_campaign.counted_total end)>=least(10000000,floor(v_campaign.budget_cents::numeric/5)))
   OR (SELECT count(*) FROM public.taskflow_ads_delivery_selections
    WHERE session_hash=p_hash AND campaign_id=p_campaign_id AND day=v_day AND impression_at IS NOT NULL)>=v_campaign.frequency_cap
 THEN RETURN 'quota_reached';END IF;
 v_count_goal:=v_campaign.impression_goal>0
   AND v_campaign.goal_approved_at IS NOT NULL
   AND v_selection.selected_at>=v_campaign.goal_approved_at;
 IF v_count_goal AND v_campaign.goal_delivered>=v_campaign.impression_goal THEN RETURN 'quota_reached';END IF;
 IF v_balance IS NULL OR v_balance<5 THEN RETURN 'inactive';END IF;
 UPDATE public.taskflow_ads_promo_accounts SET balance_minor=balance_minor-5
   WHERE owner_uid=v_campaign.owner_uid and balance_minor>=5 returning balance_minor into v_balance;
 IF NOT FOUND THEN RETURN 'inactive';END IF;
 IF v_balance<5 THEN
  UPDATE public.taskflow_ads_delivery_campaigns SET is_eligible=false,billing_state='insufficient_balance',billing_last_checked_at=now()
    WHERE owner_uid=v_campaign.owner_uid AND is_eligible;
 END IF;
 UPDATE public.taskflow_ads_delivery_selections SET impression_at=now(),promo_debit_minor=5 WHERE selection_token=p_token;
 UPDATE public.taskflow_ads_delivery_campaigns
   SET counted_daily=case when counted_day=v_day then counted_daily+1 else 1 end,
       counted_day=v_day,counted_total=counted_total+1,
       goal_delivered=case when v_count_goal then goal_delivered+1 else goal_delivered end
   WHERE campaign_id=p_campaign_id;
 RETURN 'recorded';
END;
$function$;

-- El modo anterior no puede entregar hasta que el servidor confirme la cuenta.
update public.taskflow_ads_delivery_campaigns set is_eligible=false,billing_state='balance_required'
 where is_eligible and not exists(select 1 from public.taskflow_ads_promo_accounts a where a.owner_uid=taskflow_ads_delivery_campaigns.owner_uid);
