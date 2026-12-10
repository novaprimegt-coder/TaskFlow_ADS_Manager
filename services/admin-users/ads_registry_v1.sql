-- Registro privado de cuentas comerciales TaskFlow ADS.
-- Se trata de cuentas con perfil comercial confirmado (no de todos los usuarios Firebase).
-- Migración de preparación; NO aplicar antes de la orden de lanzamiento.
BEGIN;
CREATE TABLE IF NOT EXISTS public.taskflow_ads_registered_users (
 uid text PRIMARY KEY CHECK(uid ~ '^[A-Za-z0-9_-]{3,128}$'),
 email text CHECK(email IS NULL OR length(email)<=254),
 display_name text CHECK(display_name IS NULL OR length(display_name)<=120),
 business_name text CHECK(business_name IS NULL OR length(business_name)<=120),
 first_synced_at timestamptz NOT NULL DEFAULT now(),
 last_seen_at timestamptz
);
CREATE INDEX IF NOT EXISTS taskflow_ads_registered_users_last_seen_idx
 ON public.taskflow_ads_registered_users(last_seen_at DESC,uid);
ALTER TABLE public.taskflow_ads_registered_users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.taskflow_ads_registered_users FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.taskflow_ads_registered_users TO service_role;
CREATE OR REPLACE FUNCTION public.taskflow_ads_registered_user_sync(
 p_uid text,p_email text,p_name text,p_business_name text
) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp
AS $fn$
BEGIN
 IF p_uid IS NULL OR p_uid !~ '^[A-Za-z0-9_-]{3,128}$' THEN
  RAISE EXCEPTION 'INVALID_UID';
 END IF;
 INSERT INTO public.taskflow_ads_registered_users(uid,email,display_name,business_name,last_seen_at)
 VALUES(
  p_uid,NULLIF(left(trim(coalesce(p_email,'')),254),''),
  NULLIF(left(trim(coalesce(p_name,'')),120),''),
  NULLIF(left(trim(coalesce(p_business_name,'')),120),''),now()
 )
 ON CONFLICT(uid) DO UPDATE
 SET email=COALESCE(EXCLUDED.email,taskflow_ads_registered_users.email),
     display_name=COALESCE(EXCLUDED.display_name,taskflow_ads_registered_users.display_name),
     business_name=COALESCE(EXCLUDED.business_name,taskflow_ads_registered_users.business_name),
     last_seen_at=now();
END $fn$;
REVOKE ALL ON FUNCTION public.taskflow_ads_registered_user_sync(text,text,text,text)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.taskflow_ads_registered_user_sync(text,text,text,text)
 TO service_role;
-- Incorporar únicamente anunciantes ya inscritos en el backend comercial;
-- no fabricar inicios de sesión ni cuentas comerciales que no hayan sido confirmadas.
INSERT INTO public.taskflow_ads_registered_users(uid,last_seen_at)
 SELECT owner_uid,NULL::timestamptz
 FROM public.taskflow_ads_advertiser_enrollment
 WHERE owner_uid ~ '^[A-Za-z0-9_-]{3,128}$'
 ON CONFLICT(uid) DO NOTHING;
COMMIT;
