-- La referencia de 20 impresiones por unidad de presupuesto limita entregas,
-- el contador aumenta solo al confirmar visibilidad. Conservar el historial.
alter table public.taskflow_ads_drive_uploads add column if not exists content_sha256 text check(content_sha256 ~ '^[a-f0-9]{64}$');
alter table public.taskflow_ads_delivery_campaigns
 add column if not exists counted_total bigint not null default 0,
 add column if not exists counted_daily bigint not null default 0,
 add column if not exists counted_day date;
with totals as (
 select campaign_id,count(*) total,count(*) filter(where day=(now() at time zone 'America/Guatemala')::date) today
 from public.taskflow_ads_delivery_selections where impression_at is not null group by campaign_id
)
update public.taskflow_ads_delivery_campaigns c
 set counted_total=t.total,counted_daily=t.today,counted_day=(now() at time zone 'America/Guatemala')::date
 from totals t where c.campaign_id=t.campaign_id;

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
 v_token uuid;
 v_day date:=(now() AT TIME ZONE 'America/Guatemala')::date;
BEGIN
 IF p_hash !~ '^[0-9a-f]{64}$' OR p_campaign_id !~ '^[A-Za-z0-9_-]{3,128}$'
  OR p_slot !~ '^[A-Za-z0-9_-]{2,50}$' OR p_creative_id !~ '^[A-Za-z0-9_-]{3,128}$'
  OR p_placement NOT IN ('banner','entry','interaction')
 THEN RETURN NULL; END IF;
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
 v_count_goal boolean;
 v_day date:=(now() AT TIME ZONE 'America/Guatemala')::date;
BEGIN
 IF p_hash !~ '^[0-9a-f]{64}$' OR p_campaign_id !~ '^[A-Za-z0-9_-]{3,128}$'
  OR p_creative_id !~ '^[A-Za-z0-9_-]{3,128}$'
  OR p_slot !~ '^[A-Za-z0-9_-]{2,50}$'
  OR p_event NOT IN ('impression','click') THEN RETURN 'invalid';END IF;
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
  IF NOT v_campaign.is_eligible THEN RETURN 'inactive';END IF;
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
 UPDATE public.taskflow_ads_delivery_selections SET impression_at=now() WHERE selection_token=p_token;
 UPDATE public.taskflow_ads_delivery_campaigns
   SET counted_daily=case when counted_day=v_day then counted_daily+1 else 1 end,
       counted_day=v_day,counted_total=counted_total+1,
       goal_delivered=case when v_count_goal then goal_delivered+1 else goal_delivered end
   WHERE campaign_id=p_campaign_id;
 RETURN 'recorded';
END;
$function$;
