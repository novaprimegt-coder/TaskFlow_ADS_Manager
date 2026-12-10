-- TaskFlow ADS V12: minimum server-side viewability duration, test before launch.
BEGIN;
CREATE OR REPLACE FUNCTION public.taskflow_ads_confirm_creative_selection(p_token uuid, p_hash text, p_campaign_id text, p_creative_id text, p_slot text, p_event text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_campaign public.taskflow_ads_delivery_campaigns%ROWTYPE;
 v_selection public.taskflow_ads_delivery_selections%ROWTYPE;
 v_count_goal boolean;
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
 v_count_goal:=v_campaign.impression_goal>0
   AND v_campaign.goal_approved_at IS NOT NULL
   AND v_selection.selected_at>=v_campaign.goal_approved_at;
 IF v_count_goal AND v_campaign.goal_delivered>=v_campaign.impression_goal THEN RETURN 'quota_reached';END IF;
 UPDATE public.taskflow_ads_delivery_selections SET impression_at=now() WHERE selection_token=p_token;
 IF v_count_goal THEN
  UPDATE public.taskflow_ads_delivery_campaigns SET goal_delivered=goal_delivered+1
  WHERE campaign_id=p_campaign_id;
 END IF;
 RETURN 'recorded';
END;
$function$
;
REVOKE ALL ON FUNCTION public.taskflow_ads_confirm_creative_selection(uuid,text,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.taskflow_ads_confirm_creative_selection(uuid,text,text,text,text,text) TO service_role;
COMMIT;
