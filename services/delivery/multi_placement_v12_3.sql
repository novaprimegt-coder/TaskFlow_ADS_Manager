-- V12.3: one campaign, one billing record, independent placement per creative.
ALTER TABLE public.taskflow_ads_delivery_campaigns
 ADD COLUMN IF NOT EXISTS delivery_placements text[] NOT NULL DEFAULT '{}',
 ADD COLUMN IF NOT EXISTS creative_placements jsonb NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS taskflow_ads_delivery_placements_idx ON public.taskflow_ads_delivery_campaigns USING gin(delivery_placements);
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
$function$
;
REVOKE ALL ON FUNCTION public.taskflow_ads_register_creative_selection(text,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.taskflow_ads_register_creative_selection(text,text,text,text,text) TO service_role;
CREATE OR REPLACE FUNCTION public.taskflow_ads_authorize_impression_goal(p_campaign_id text, p_owner_uid text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v public.taskflow_ads_delivery_campaigns%ROWTYPE;
 v_today date:=(now() AT TIME ZONE 'America/Guatemala')::date;
 v_min bigint;v_competing bigint;v_capacity bigint;v_days integer;
BEGIN
 IF p_campaign_id !~ '^[A-Za-z0-9_-]{3,128}$' OR p_owner_uid !~ '^[A-Za-z0-9_-]{3,128}$'
 THEN RETURN 'INVALID';END IF;
 SELECT * INTO v FROM public.taskflow_ads_delivery_campaigns
 WHERE campaign_id=p_campaign_id AND owner_uid=p_owner_uid;
 IF NOT FOUND THEN RETURN 'NOT_SYNCED';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('TF_GOAL_'||v.placement,0));
 SELECT * INTO v FROM public.taskflow_ads_delivery_campaigns
 WHERE campaign_id=p_campaign_id AND owner_uid=p_owner_uid FOR UPDATE;
 IF NOT FOUND OR NOT v.is_eligible OR v.goal_suspended THEN RETURN 'NOT_ELIGIBLE';END IF;
 IF v.impression_goal>0 THEN RETURN 'ALREADY_AUTHORIZED';END IF;
 IF v.requested_impressions<=0 THEN RETURN 'NO_REQUEST';END IF;
 IF cardinality(v.delivery_placements)>1 THEN RETURN 'CAPACITY_UNPROVEN';END IF;
 IF coalesce(v.region,'')<>'' OR coalesce(v.city,'')<>'' THEN RETURN 'NARROW_AUDIENCE_UNPROVEN';END IF;
 IF v.start_date IS NULL OR v.end_date IS NULL
  OR v.start_date>v.end_date OR v.end_date<v_today THEN RETURN 'DATES_REQUIRED';END IF;
 v_days:=v.end_date-greatest(v_today,v.start_date)+1;
 IF v_days<1 OR v_days>30 THEN RETURN 'PERIOD_OUTSIDE_EVIDENCE';END IF;
 IF v.config_hash !~ '^[0-9a-f]{64}$' THEN RETURN 'CONFIG_NOT_VERIFIED';END IF;
 -- Seven full local days, each with a real confirmed impression count.
 WITH days AS (
  SELECT v_today - i AS day FROM generate_series(1,7) AS i
 ),
 counted AS (
  SELECT (s.impression_at AT TIME ZONE 'America/Guatemala')::date AS day,
   count(*) AS delivered FROM public.taskflow_ads_delivery_selections s
  WHERE s.placement=v.placement AND s.impression_at IS NOT NULL
   AND (v.country='' OR lower(v.country)='all' OR upper(s.audience_country)=upper(v.country))
   AND s.impression_at >= ((v_today-7)::timestamp AT TIME ZONE 'America/Guatemala')
   AND s.impression_at < (v_today::timestamp AT TIME ZONE 'America/Guatemala')
  GROUP BY 1
 )
 SELECT min(coalesce(c.delivered,0)) INTO v_min FROM days d LEFT JOIN counted c ON c.day=d.day;
 IF coalesce(v_min,0)<20 THEN RETURN 'HISTORY_INSUFFICIENT';END IF;
 SELECT coalesce(sum(greatest(0,c.impression_goal-c.goal_delivered)),0) INTO v_competing
 FROM public.taskflow_ads_delivery_campaigns c
 WHERE c.campaign_id<>p_campaign_id AND c.placement=v.placement
  AND c.impression_goal>0 AND c.is_eligible AND NOT c.goal_suspended
  AND (c.end_date IS NULL OR c.end_date>=v_today);
 -- The estimate is a conservative inventory guard, not a guarantee of future traffic.
 v_capacity:=greatest(0,floor(v_min*0.15*v_days)::bigint-v_competing);
 IF v.requested_impressions>v_capacity THEN RETURN 'CAPACITY_UNPROVEN';END IF;
 UPDATE public.taskflow_ads_delivery_campaigns
 SET impression_goal=v.requested_impressions,goal_delivered=0,goal_approved_at=now(),
     goal_config_hash=v.config_hash,goal_suspended=false
 WHERE campaign_id=p_campaign_id AND owner_uid=p_owner_uid AND impression_goal=0;
 IF NOT FOUND THEN RETURN 'CONCURRENT_CHANGE';END IF;
 RETURN 'AUTHORIZED';
END;
$function$
;
REVOKE ALL ON FUNCTION public.taskflow_ads_authorize_impression_goal(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.taskflow_ads_authorize_impression_goal(text,text) TO service_role;
CREATE OR REPLACE FUNCTION public.taskflow_ads_metrics_by_placement(p_ids text[],p_since timestamptz)
RETURNS TABLE(campaign_id text,by_placement jsonb)
LANGUAGE sql SECURITY INVOKER SET search_path=public,pg_temp AS $$
 SELECT v.id,COALESCE((SELECT jsonb_object_agg(x.placement,jsonb_build_object('impressions',x.impressions,'clicks',x.clicks))
 FROM (SELECT s.placement,count(*) FILTER(WHERE s.impression_at>=p_since) impressions,count(*) FILTER(WHERE s.click_at>=p_since) clicks
 FROM public.taskflow_ads_delivery_selections s WHERE s.campaign_id=v.id
 AND (s.impression_at>=p_since OR s.click_at>=p_since) GROUP BY s.placement) x),'{}'::jsonb)
 FROM (SELECT DISTINCT unnest(p_ids) id) v
 WHERE cardinality(p_ids) BETWEEN 1 AND 12;
$$;
REVOKE ALL ON FUNCTION public.taskflow_ads_metrics_by_placement(text[],timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.taskflow_ads_metrics_by_placement(text[],timestamptz) TO service_role;
