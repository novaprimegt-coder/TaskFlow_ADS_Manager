-- TaskFlow · registro administrativo de cuentas autenticadas con Firebase.
-- No implica consentimiento de analítica publicitaria ni contiene hábitos, ubicación o edad.
-- Solo el servicio de backend y personal con JWT Firebase taskflowAdsAdmin pueden leerlo.
BEGIN;
CREATE TABLE IF NOT EXISTS public.taskflow_admin_registered_users (
  uid text PRIMARY KEY CHECK(uid ~ '^[A-Za-z0-9_-]{3,128}$'),
  email text CHECK(email IS NULL OR length(email) <= 254),
  display_name text CHECK(display_name IS NULL OR length(display_name) <= 120),
  email_verified boolean NOT NULL DEFAULT false,
  first_synced_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz DEFAULT now()
);
-- Firebase historial: NULL significa que la cuenta fue importada de Authentication,
-- pero todavía no se ha confirmado un inicio de sesión en TaskFlow.
-- Al iniciar sesión, el upsert existente guardará last_seen_at=now().
ALTER TABLE public.taskflow_admin_registered_users ALTER COLUMN last_seen_at DROP NOT NULL;
CREATE INDEX IF NOT EXISTS taskflow_admin_registered_users_seen_idx
 ON public.taskflow_admin_registered_users(last_seen_at DESC,uid);
ALTER TABLE public.taskflow_admin_registered_users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.taskflow_admin_registered_users FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.taskflow_admin_registered_users TO service_role;
CREATE OR REPLACE FUNCTION public.taskflow_admin_registered_user_sync(
 p_uid text,p_email text,p_name text,p_email_verified boolean
) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp
AS $function$
BEGIN
 IF p_uid IS NULL OR p_uid !~ '^[A-Za-z0-9_-]{3,128}$' THEN
  RAISE EXCEPTION 'BAD_UID';
 END IF;
 INSERT INTO public.taskflow_admin_registered_users(
  uid,email,display_name,email_verified,first_synced_at,last_seen_at
 ) VALUES (
  p_uid,
  NULLIF(left(trim(coalesce(p_email,'')),254),''),
  NULLIF(left(trim(coalesce(p_name,'')),120),''),
  coalesce(p_email_verified,false),now(),now()
 )
 ON CONFLICT(uid) DO UPDATE
 SET email=COALESCE(EXCLUDED.email,taskflow_admin_registered_users.email),
 display_name=COALESCE(EXCLUDED.display_name,taskflow_admin_registered_users.display_name),
 email_verified=EXCLUDED.email_verified,
 last_seen_at=now();
END
$function$;
REVOKE ALL ON FUNCTION public.taskflow_admin_registered_user_sync(text,text,text,boolean)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.taskflow_admin_registered_user_sync(text,text,text,boolean)
 TO service_role;
COMMIT;
