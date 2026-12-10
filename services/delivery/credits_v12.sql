-- TaskFlow ADS: compensación por ausencia de entrega, sin inventar impresiones.
-- Esta migración es de PREPARACIÓN y no se aplica a producción hasta autorización.
-- Cargos originales permanecen auditables. La compensación vuelve al saldo ADS,
-- NO es un reembolso automático al método de pago PayPal.
BEGIN;

CREATE TABLE IF NOT EXISTS public.taskflow_ads_delivery_credits(
 credit_key text PRIMARY KEY CHECK(length(credit_key) BETWEEN 6 AND 230),
 campaign_id text NOT NULL,
 owner_uid text NOT NULL,
 reason text NOT NULL CHECK(reason IN ('zero_impression_day','authorized_goal_shortfall')),
 charge_day date,
 amount_cents bigint NOT NULL CHECK(amount_cents>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((reason='zero_impression_day' AND charge_day IS NOT NULL)
    OR (reason='authorized_goal_shortfall' AND charge_day IS NULL))
);
CREATE INDEX IF NOT EXISTS taskflow_ads_delivery_credits_owner_idx
 ON public.taskflow_ads_delivery_credits(owner_uid,created_at DESC);
ALTER TABLE public.taskflow_ads_delivery_credits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.taskflow_ads_delivery_credits FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.taskflow_ads_delivery_credits TO service_role;

ALTER TABLE public.taskflow_ads_payment_ledger
 DROP CONSTRAINT IF EXISTS taskflow_ads_payment_ledger_kind_check;
ALTER TABLE public.taskflow_ads_payment_ledger
 ADD CONSTRAINT taskflow_ads_payment_ledger_kind_check
 CHECK(kind=ANY(ARRAY['topup','refund','reversal','delivery_credit']::text[]));

CREATE OR REPLACE FUNCTION public.taskflow_ads_reconcile_delivery_credits()
RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp
AS $function$
DECLARE
 v record; v_key text; v_added text; v_amount bigint; v_done integer:=0;
 v_today date:=(now() AT TIME ZONE 'America/Guatemala')::date;
BEGIN
 -- No-touch: el cargo de hoy y ayer aún puede tener confirmaciones.
 -- Solamente los cargos efectivos y sin UNA impresión confirmada generan crédito.
 FOR v IN
  SELECT d.campaign_id,d.owner_uid,d.charge_day,d.usd_debit_cents
  FROM public.taskflow_ads_daily_charges d
  LEFT JOIN public.taskflow_ads_delivery_campaigns c ON c.campaign_id=d.campaign_id
  WHERE d.charge_day < v_today-1
    AND COALESCE(c.impression_goal,0)=0
    AND NOT EXISTS (
      SELECT 1 FROM public.taskflow_ads_delivery_credits z
      WHERE z.credit_key='zero:'||d.campaign_id||':'||to_char(d.charge_day,'YYYYMMDD')
    )
    AND NOT EXISTS(
      SELECT 1 FROM public.taskflow_ads_delivery_selections s
      WHERE s.campaign_id=d.campaign_id AND s.impression_at IS NOT NULL
        AND s.impression_at >= (d.charge_day::timestamp AT TIME ZONE 'America/Guatemala')
        AND s.impression_at < ((d.charge_day+1)::timestamp AT TIME ZONE 'America/Guatemala')
    )
  ORDER BY d.charge_day,d.campaign_id
  LIMIT 500
 LOOP
  v_key:='zero:'||v.campaign_id||':'||to_char(v.charge_day,'YYYYMMDD');
  INSERT INTO public.taskflow_ads_delivery_credits(credit_key,campaign_id,owner_uid,reason,charge_day,amount_cents)
   VALUES(v_key,v.campaign_id,v.owner_uid,'zero_impression_day',v.charge_day,v.usd_debit_cents)
   ON CONFLICT(credit_key) DO NOTHING RETURNING credit_key INTO v_added;
  IF v_added IS NOT NULL THEN
    UPDATE public.taskflow_ads_balances SET available_cents=available_cents+v.usd_debit_cents,
      updated_at=now() WHERE uid=v.owner_uid AND currency='USD';
    IF NOT FOUND THEN RAISE EXCEPTION 'ADS_CREDIT_BALANCE_MISSING';END IF;
    INSERT INTO public.taskflow_ads_payment_ledger(entry_id,uid,kind,order_id,amount_cents,currency)
      VALUES('delivery:'||v_key,v.owner_uid,'delivery_credit',NULL,v.usd_debit_cents,'USD');
    v_done:=v_done+1;
  END IF;
  v_added:=NULL;
 END LOOP;

 -- Si hay una meta de impresiones AUTORIZADA, compensar proporcionalmente
 -- la parte que no se entregó después del plazo, a partir de débitos REALES.
 -- Una meta simplemente solicitada (sin autorización) no se factura como compromiso.
 FOR v IN
  SELECT c.campaign_id,c.owner_uid,c.impression_goal,c.goal_delivered,
         (COALESCE(sum(d.usd_debit_cents),0)-
          COALESCE((SELECT sum(z.amount_cents)
           FROM public.taskflow_ads_delivery_credits z
           WHERE z.campaign_id=c.campaign_id AND z.reason='zero_impression_day'),0)
         )::bigint AS charged
  FROM public.taskflow_ads_delivery_campaigns c
  JOIN public.taskflow_ads_daily_charges d ON d.campaign_id=c.campaign_id AND d.owner_uid=c.owner_uid
  WHERE c.impression_goal>0 AND c.goal_approved_at IS NOT NULL
    AND c.end_date IS NOT NULL AND c.end_date < v_today-1
    AND NOT EXISTS (SELECT 1 FROM public.taskflow_ads_delivery_credits z
     WHERE z.credit_key='goal:'||c.campaign_id)
  GROUP BY c.campaign_id,c.owner_uid,c.impression_goal,c.goal_delivered
  HAVING sum(d.usd_debit_cents)>0
  ORDER BY c.campaign_id LIMIT 500
 LOOP
  v_amount:=CEIL(v.charged::numeric*
    GREATEST(0,v.impression_goal-v.goal_delivered)::numeric/
    v.impression_goal::numeric)::bigint;
  IF v_amount<=0 THEN CONTINUE;END IF;
  v_key:='goal:'||v.campaign_id;
  INSERT INTO public.taskflow_ads_delivery_credits(credit_key,campaign_id,owner_uid,reason,charge_day,amount_cents)
    VALUES(v_key,v.campaign_id,v.owner_uid,'authorized_goal_shortfall',NULL,v_amount)
    ON CONFLICT(credit_key) DO NOTHING RETURNING credit_key INTO v_added;
  IF v_added IS NOT NULL THEN
    UPDATE public.taskflow_ads_balances SET available_cents=available_cents+v_amount,
     updated_at=now() WHERE uid=v.owner_uid AND currency='USD';
    IF NOT FOUND THEN RAISE EXCEPTION 'ADS_CREDIT_BALANCE_MISSING';END IF;
    INSERT INTO public.taskflow_ads_payment_ledger(entry_id,uid,kind,order_id,amount_cents,currency)
     VALUES('delivery:'||v_key,v.owner_uid,'delivery_credit',NULL,v_amount,'USD');
    v_done:=v_done+1;
  END IF;
  v_added:=NULL;
 END LOOP;
 RETURN v_done;
END $function$;
REVOKE ALL ON FUNCTION public.taskflow_ads_reconcile_delivery_credits() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.taskflow_ads_reconcile_delivery_credits() TO service_role;

-- Informe agregado SQL, sin límite de paginación ni acceso público.
CREATE OR REPLACE FUNCTION public.taskflow_ads_delivery_credit_metrics(p_ids text[])
RETURNS TABLE(campaign_id text,total_cents bigint,zero_days integer,goal_shortfall_cents bigint)
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp
AS $report$
BEGIN
 IF p_ids IS NULL OR cardinality(p_ids) NOT BETWEEN 1 AND 12 OR
  EXISTS(SELECT 1 FROM unnest(p_ids) AS t(id)
    WHERE id !~ '^[A-Za-z0-9_-]{3,128}
-- Horas de gracia tras el final de la campaña o el día facturado.
DO $job$
BEGIN
 IF EXISTS (SELECT 1 FROM pg_extension WHERE extname='pg_cron') THEN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname='taskflow-ads-delivery-credits') THEN
   PERFORM cron.unschedule('taskflow-ads-delivery-credits');
  END IF;
  PERFORM cron.schedule('taskflow-ads-delivery-credits','30 8 * * *',
   'SELECT public.taskflow_ads_reconcile_delivery_credits();');
 END IF;
END $job$;
COMMIT;
) THEN
  RAISE EXCEPTION 'INVALID_CREDIT_REPORT';
 END IF;
 RETURN QUERY
 WITH requested AS (SELECT DISTINCT unnest(p_ids) AS id)
 SELECT q.id,
   COALESCE(sum(c.amount_cents),0)::bigint,
   count(c.credit_key) FILTER(WHERE c.reason='zero_impression_day')::integer,
   COALESCE(sum(c.amount_cents) FILTER(WHERE c.reason='authorized_goal_shortfall'),0)::bigint
 FROM requested q LEFT JOIN public.taskflow_ads_delivery_credits c ON c.campaign_id=q.id
 GROUP BY q.id ORDER BY q.id;
END $report$;
REVOKE ALL ON FUNCTION public.taskflow_ads_delivery_credit_metrics(text[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.taskflow_ads_delivery_credit_metrics(text[]) TO service_role;

-- pg_cron corre en UTC: 08:30 UTC = 02:30 Guatemala, sin DST.
-- Horas de gracia tras el final de la campaña o el día facturado.
DO $job$
BEGIN
 IF EXISTS (SELECT 1 FROM pg_extension WHERE extname='pg_cron') THEN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname='taskflow-ads-delivery-credits') THEN
   PERFORM cron.unschedule('taskflow-ads-delivery-credits');
  END IF;
  PERFORM cron.schedule('taskflow-ads-delivery-credits','30 8 * * *',
   'SELECT public.taskflow_ads_reconcile_delivery_credits();');
 END IF;
END $job$;
COMMIT;
