BEGIN;
INSERT INTO public.taskflow_ads_delivery_campaigns(campaign_id,owner_uid,placement,delivery_placements,creative_ids,creative_placements)
VALUES('cmp_mix','owner_mix','banner',ARRAY['banner','entry','interaction'],ARRAY['ad_b','ad_e','ad_i'],'{"ad_b":"banner","ad_e":"entry","ad_i":"interaction"}'),('cmp_old','owner_mix','entry','{}',ARRAY['ad_old'],'{}');
DO $$ DECLARE tok uuid; BEGIN
 IF public.taskflow_ads_register_creative_selection(repeat('a',64),'cmp_mix','entry','slot1','ad_b') IS NOT NULL THEN RAISE EXCEPTION 'wrong format accepted'; END IF;
 IF public.taskflow_ads_register_creative_selection(repeat('a',64),'cmp_mix','banner','slot1','ad_b') IS NULL THEN RAISE EXCEPTION 'banner failed'; END IF;
 IF public.taskflow_ads_register_creative_selection(repeat('a',64),'cmp_mix','entry','entry','ad_e') IS NULL THEN RAISE EXCEPTION 'entry failed'; END IF;
 tok:=public.taskflow_ads_register_creative_selection(repeat('a',64),'cmp_mix','interaction','interaction','ad_i');
 IF tok IS NULL THEN RAISE EXCEPTION 'interaction failed'; END IF;
 UPDATE public.taskflow_ads_delivery_selections SET impression_at=now() WHERE selection_token=tok;
 IF (SELECT by_placement->'interaction'->>'impressions' FROM public.taskflow_ads_metrics_by_placement(ARRAY['cmp_mix'],now()-interval '1 day'))<>'1' THEN RAISE EXCEPTION 'metrics failed'; END IF;
 IF public.taskflow_ads_register_creative_selection(repeat('b',64),'cmp_old','entry','entry','ad_old') IS NULL THEN RAISE EXCEPTION 'legacy failed'; END IF;
 IF has_function_privilege('anon','public.taskflow_ads_metrics_by_placement(text[],timestamptz)','EXECUTE') THEN RAISE EXCEPTION 'public access'; END IF;
END $$;
ROLLBACK;