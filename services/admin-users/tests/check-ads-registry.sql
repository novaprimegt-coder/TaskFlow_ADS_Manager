DO $test$
DECLARE
 historical_at timestamptz;
BEGIN
 -- Cuenta comercial inscrita antes de crear el panel: nunca afirmar acceso.
 IF (SELECT count(*) FROM public.taskflow_ads_registered_users WHERE uid='advertiser_historical_01')<>1
  THEN RAISE EXCEPTION 'Historic advertiser not backfilled'; END IF;
 IF (SELECT last_seen_at FROM public.taskflow_ads_registered_users
     WHERE uid='advertiser_historical_01') IS NOT NULL
  THEN RAISE EXCEPTION 'Invented historical ADS session'; END IF;
 SELECT first_synced_at INTO historical_at FROM public.taskflow_ads_registered_users
 WHERE uid='advertiser_historical_01';
 PERFORM public.taskflow_ads_registered_user_sync(
  'advertiser_historical_01','owner@example.test','Responsable','Empresa ADS');
 IF (SELECT count(*) FROM public.taskflow_ads_registered_users WHERE uid='advertiser_historical_01')<>1
  THEN RAISE EXCEPTION 'Duplicated advertiser UID'; END IF;
 IF (SELECT first_synced_at FROM public.taskflow_ads_registered_users WHERE uid='advertiser_historical_01')<>historical_at
  THEN RAISE EXCEPTION 'Overwrote historical import date'; END IF;
 IF (SELECT last_seen_at FROM public.taskflow_ads_registered_users WHERE uid='advertiser_historical_01') IS NULL
  THEN RAISE EXCEPTION 'Failed to confirm new session'; END IF;
 IF (SELECT business_name FROM public.taskflow_ads_registered_users WHERE uid='advertiser_historical_01')<>'Empresa ADS'
  THEN RAISE EXCEPTION 'Failed business enrichment'; END IF;
 PERFORM public.taskflow_ads_registered_user_sync(
  'advertiser_historical_01','owner@example.test','Responsable','Empresa actualizada');
 IF (SELECT count(*) FROM public.taskflow_ads_registered_users WHERE uid='advertiser_historical_01')<>1
  THEN RAISE EXCEPTION 'Resync duplicated advertiser'; END IF;
 IF (SELECT business_name FROM public.taskflow_ads_registered_users WHERE uid='advertiser_historical_01')<>'Empresa actualizada'
  THEN RAISE EXCEPTION 'Resync failed update'; END IF;
 IF (SELECT relrowsecurity FROM pg_class WHERE oid='public.taskflow_ads_registered_users'::regclass) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'ADS RLS missing'; END IF;
 IF has_table_privilege('anon','public.taskflow_ads_registered_users','SELECT') OR
    has_table_privilege('authenticated','public.taskflow_ads_registered_users','SELECT')
  THEN RAISE EXCEPTION 'ADS records readable publicly'; END IF;
 IF has_function_privilege('anon','public.taskflow_ads_registered_user_sync(text,text,text,text)','EXECUTE') OR
    has_function_privilege('authenticated','public.taskflow_ads_registered_user_sync(text,text,text,text)','EXECUTE')
  THEN RAISE EXCEPTION 'ADS sync RPC publicly callable'; END IF;
 IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='taskflow_ads_registered_users')
  THEN RAISE EXCEPTION 'Unexpected ADS public RLS policy'; END IF;
 RAISE NOTICE 'TaskFlow ADS commercial registry verified (history, auth sync, uniqueness, RLS)';
END $test$;
