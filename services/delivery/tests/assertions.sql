-- Pruebas sin datos falsos en producción: base aislada / contenedor temporal.
DO $test$
DECLARE
 local_day date:=(now() at time zone 'America/Guatemala')::date;
 processed integer; cents bigint;
BEGIN
 INSERT INTO public.taskflow_ads_delivery_campaigns(campaign_id,owner_uid,end_date)
 VALUES('zero_day_qa','owner_qa',local_day+2),
       ('one_view_qa','owner_qa',local_day+2),
       ('fresh_day_qa','owner_qa',local_day+2),
       ('yesterday_qa','owner_qa',local_day+2),
       ('goal_short_qa','owner_qa',local_day-4),
       ('goal_full_qa','owner_qa',local_day-4),
       ('no_charge_goal_qa','owner_qa',local_day-4),
       ('goal_after_zero_qa','owner_qa',local_day-4);
 UPDATE public.taskflow_ads_delivery_campaigns
 SET impression_goal=100,goal_delivered=40,goal_approved_at=now()-interval '10 days'
 WHERE campaign_id='goal_short_qa';
 UPDATE public.taskflow_ads_delivery_campaigns
 SET impression_goal=100,goal_delivered=100,goal_approved_at=now()-interval '10 days'
 WHERE campaign_id='goal_full_qa';
 UPDATE public.taskflow_ads_delivery_campaigns
 SET impression_goal=100,goal_delivered=0,goal_approved_at=now()-interval '10 days'
 WHERE campaign_id='no_charge_goal_qa';
 UPDATE public.taskflow_ads_delivery_campaigns
 SET impression_goal=100,goal_delivered=50,goal_approved_at=now()-interval '10 days'
 WHERE campaign_id='goal_after_zero_qa';
 INSERT INTO public.taskflow_ads_balances(uid,available_cents) VALUES('owner_qa',1000);
 INSERT INTO public.taskflow_ads_daily_charges(campaign_id,charge_day,owner_uid,usd_debit_cents)
 VALUES
  ('zero_day_qa',local_day-4,'owner_qa',100),
  ('one_view_qa',local_day-4,'owner_qa',90),
  ('fresh_day_qa',local_day,'owner_qa',50),
  ('yesterday_qa',local_day-1,'owner_qa',40),
  ('goal_short_qa',local_day-4,'owner_qa',500),
  ('goal_full_qa',local_day-4,'owner_qa',300),
  ('goal_after_zero_qa',local_day-4,'owner_qa',100);
 INSERT INTO public.taskflow_ads_delivery_selections(campaign_id,impression_at)
 VALUES('one_view_qa',((local_day-4)::timestamp+interval '12 hours') AT TIME ZONE 'America/Guatemala');
 -- Ya se acreditó un día sin impresiones antes de autorizar meta.
 INSERT INTO public.taskflow_ads_delivery_credits
 (credit_key,campaign_id,owner_uid,reason,charge_day,amount_cents)
 VALUES('zero:goal_after_zero_qa:'||to_char(local_day-4,'YYYYMMDD'),
 'goal_after_zero_qa','owner_qa','zero_impression_day',local_day-4,100);
 processed:=public.taskflow_ads_reconcile_delivery_credits();
 IF processed<>2 THEN RAISE EXCEPTION 'Expected 2 credits, got %',processed;END IF;
 -- 100 cents (día sin impresiones) + 300 cents (60 % of 500).
 SELECT available_cents INTO cents FROM public.taskflow_ads_balances WHERE uid='owner_qa';
 IF cents<>1400 THEN RAISE EXCEPTION 'Balance over/under credited: %',cents;END IF;
 IF NOT EXISTS(SELECT 1 FROM public.taskflow_ads_delivery_credits
  WHERE credit_key='zero:zero_day_qa:'||to_char(local_day-4,'YYYYMMDD')
  AND amount_cents=100) THEN RAISE EXCEPTION 'Zero-impression day was not refunded';END IF;
 IF NOT EXISTS(SELECT 1 FROM public.taskflow_ads_delivery_credits
  WHERE credit_key='goal:goal_short_qa' AND amount_cents=300)
 THEN RAISE EXCEPTION 'Goal shortfall ratio incorrect';END IF;
 IF EXISTS(SELECT 1 FROM public.taskflow_ads_delivery_credits
  WHERE campaign_id IN ('one_view_qa','fresh_day_qa','yesterday_qa','goal_full_qa','no_charge_goal_qa')
  ) THEN RAISE EXCEPTION 'Unjustified credit created';END IF;
 IF EXISTS(SELECT 1 FROM public.taskflow_ads_delivery_credits
  WHERE credit_key='goal:goal_after_zero_qa')
  THEN RAISE EXCEPTION 'Already credited paid amount was double refunded';END IF;
 processed:=public.taskflow_ads_reconcile_delivery_credits();
 IF processed<>0 THEN RAISE EXCEPTION 'Reconciliation not idempotent: %',processed;END IF;
 SELECT available_cents INTO cents FROM public.taskflow_ads_balances WHERE uid='owner_qa';
 IF cents<>1400 THEN RAISE EXCEPTION 'Duplicate wallet credit';END IF;
 IF (SELECT COUNT(*) FROM public.taskflow_ads_payment_ledger WHERE kind='delivery_credit')<>2
 THEN RAISE EXCEPTION 'Ledger credits not uniquely auditable';END IF;
 IF (SELECT relrowsecurity FROM pg_class WHERE oid='public.taskflow_ads_delivery_credits'::regclass) IS NOT TRUE
 THEN RAISE EXCEPTION 'RLS disabled on private credits';END IF;
 IF has_table_privilege('anon','public.taskflow_ads_delivery_credits','SELECT') OR
    has_table_privilege('authenticated','public.taskflow_ads_delivery_credits','SELECT') OR
    has_function_privilege('anon','public.taskflow_ads_reconcile_delivery_credits()','EXECUTE') OR
    has_function_privilege('authenticated','public.taskflow_ads_reconcile_delivery_credits()','EXECUTE')
 THEN RAISE EXCEPTION 'Credits exposed to unprivileged API roles';END IF;
 RAISE NOTICE 'ADS V12 credits: 2 valid grants, 0 duplicates, 0 unjustified refunds, RLS secured';
END $test$;

-- VIEWABILITY_SERVER_V12: no aceptar impresiones antes de un segundo real.
DO $viewability$
DECLARE
 id uuid; result text;
BEGIN
 INSERT INTO public.taskflow_ads_delivery_campaigns(campaign_id,owner_uid)
 VALUES('viewable_qa','owner_qa');
 INSERT INTO public.taskflow_ads_delivery_selections
 (campaign_id,session_hash,creative_id,slot,selected_at)
 VALUES('viewable_qa',repeat('a',64),'creative_qa','qa_slot',now())
 RETURNING selection_token INTO id;
 result:=public.taskflow_ads_confirm_creative_selection(
  id,repeat('a',64),'viewable_qa','creative_qa','qa_slot','impression');
 IF result<>'not_viewable' THEN RAISE EXCEPTION 'Instant impression incorrectly accepted: %',result;END IF;
 IF EXISTS(SELECT 1 FROM public.taskflow_ads_delivery_selections
   WHERE selection_token=id AND impression_at IS NOT NULL)
 THEN RAISE EXCEPTION 'Unviewable impression was stored';END IF;
 UPDATE public.taskflow_ads_delivery_selections
 SET selected_at=now()-interval '2 seconds' WHERE selection_token=id;
 result:=public.taskflow_ads_confirm_creative_selection(
  id,repeat('a',64),'viewable_qa','creative_qa','qa_slot','impression');
 IF result<>'recorded' THEN RAISE EXCEPTION 'Viewable impression not recorded: %',result;END IF;
 result:=public.taskflow_ads_confirm_creative_selection(
  id,repeat('a',64),'viewable_qa','creative_qa','qa_slot','impression');
 IF result<>'duplicate' THEN RAISE EXCEPTION 'Duplicate impression counted: %',result;END IF;
 result:=public.taskflow_ads_confirm_creative_selection(
  id,repeat('b',64),'viewable_qa','creative_qa','qa_slot','impression');
 IF result<>'invalid' THEN RAISE EXCEPTION 'Session hash mismatch accepted: %',result;END IF;
 IF (SELECT count(*) FROM public.taskflow_ads_delivery_selections
  WHERE campaign_id='viewable_qa' AND impression_at IS NOT NULL)<>1
 THEN RAISE EXCEPTION 'Incorrect verified impression total';END IF;
 RAISE NOTICE 'ADS V12: 1s viewability, unique impression, session integrity confirmed';
END $viewability$;

-- Informes exactos de créditos; sin omisiones por paginación.
DO $metrics$
DECLARE a record;b record;
BEGIN
 SELECT * INTO a FROM public.taskflow_ads_delivery_credit_metrics(
  ARRAY['zero_day_qa','goal_short_qa','fresh_day_qa']) WHERE campaign_id='zero_day_qa';
 SELECT * INTO b FROM public.taskflow_ads_delivery_credit_metrics(
  ARRAY['zero_day_qa','goal_short_qa','fresh_day_qa']) WHERE campaign_id='goal_short_qa';
 IF a.total_cents<>100 OR a.zero_days<>1 OR a.goal_shortfall_cents<>0
 THEN RAISE EXCEPTION 'Zero-day metrics incorrect';END IF;
 IF b.total_cents<>300 OR b.zero_days<>0 OR b.goal_shortfall_cents<>300
 THEN RAISE EXCEPTION 'Goal metrics incorrect';END IF;
 IF (SELECT total_cents FROM public.taskflow_ads_delivery_credit_metrics(
  ARRAY['fresh_day_qa']) LIMIT 1)<>0
 THEN RAISE EXCEPTION 'Invented credit for new billing day';END IF;
 IF has_function_privilege('anon','public.taskflow_ads_delivery_credit_metrics(text[])','EXECUTE')
  OR has_function_privilege('authenticated','public.taskflow_ads_delivery_credit_metrics(text[])','EXECUTE')
 THEN RAISE EXCEPTION 'Credit totals publicly accessible';END IF;
 RAISE NOTICE 'ADS V12 credit reports: 100 + 300 cents, scoped and exact';
END $metrics$;
