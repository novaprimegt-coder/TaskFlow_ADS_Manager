DO $test$
DECLARE first_seen timestamptz;
BEGIN
  PERFORM public.taskflow_admin_registered_user_sync('firebase_qa_123','first@example.test','Inicial',false);
  SELECT first_synced_at INTO first_seen FROM public.taskflow_admin_registered_users WHERE uid='firebase_qa_123';
  IF first_seen IS NULL THEN RAISE EXCEPTION 'Missing first sync'; END IF;
  PERFORM pg_sleep(0.02);
  PERFORM public.taskflow_admin_registered_user_sync('firebase_qa_123','updated@example.test','Actualizado',true);
  IF (SELECT count(*) FROM public.taskflow_admin_registered_users WHERE uid='firebase_qa_123')<>1
    THEN RAISE EXCEPTION 'Repeated sync produced duplicate'; END IF;
  IF (SELECT first_synced_at FROM public.taskflow_admin_registered_users WHERE uid='firebase_qa_123')<>first_seen
    THEN RAISE EXCEPTION 'Re-sync overwrote original firstSeen'; END IF;
  IF (SELECT email FROM public.taskflow_admin_registered_users WHERE uid='firebase_qa_123')<>'updated@example.test'
    THEN RAISE EXCEPTION 'Failed to update email'; END IF;
  IF (SELECT email_verified FROM public.taskflow_admin_registered_users WHERE uid='firebase_qa_123') IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'Failed verified status'; END IF;
  -- Backfill no debe inventar sesiones. Una autenticación posterior completa el registro.
  INSERT INTO public.taskflow_admin_registered_users(uid,last_seen_at)
  VALUES ('firebase_historical_qa_456',NULL);
  IF (SELECT last_seen_at FROM public.taskflow_admin_registered_users
      WHERE uid='firebase_historical_qa_456') IS NOT NULL
    THEN RAISE EXCEPTION 'Backfilled account got an invented last seen timestamp'; END IF;
  PERFORM public.taskflow_admin_registered_user_sync(
   'firebase_historical_qa_456','signed-in@example.test','Cuenta recuperada',true);
  IF (SELECT last_seen_at FROM public.taskflow_admin_registered_users
      WHERE uid='firebase_historical_qa_456') IS NULL
    THEN RAISE EXCEPTION 'Real login failed to update the imported account'; END IF;
  IF (SELECT email FROM public.taskflow_admin_registered_users
      WHERE uid='firebase_historical_qa_456') <> 'signed-in@example.test'
    THEN RAISE EXCEPTION 'Real login failed to enrich the imported account'; END IF;
  IF (SELECT count(*) FROM public.taskflow_admin_registered_users
      WHERE uid='firebase_historical_qa_456') <> 1
    THEN RAISE EXCEPTION 'Historical login created duplicate'; END IF;
  IF has_table_privilege('anon','public.taskflow_admin_registered_users','SELECT') OR
     has_table_privilege('authenticated','public.taskflow_admin_registered_users','SELECT')
    THEN RAISE EXCEPTION 'Non-admin service privileges exposed'; END IF;
  IF has_function_privilege('anon','public.taskflow_admin_registered_user_sync(text,text,text,boolean)','EXECUTE') OR
     has_function_privilege('authenticated','public.taskflow_admin_registered_user_sync(text,text,text,boolean)','EXECUTE')
    THEN RAISE EXCEPTION 'Sync function exposed'; END IF;
  IF (SELECT relrowsecurity FROM pg_class WHERE oid='public.taskflow_admin_registered_users'::regclass) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'RLS disabled'; END IF;
  IF EXISTS(SELECT 1 FROM pg_policies WHERE tablename='taskflow_admin_registered_users' AND schemaname='public')
    THEN RAISE EXCEPTION 'Unexpected public RLS policy'; END IF;
  RAISE NOTICE 'Registry, uniqueness, update, privileges and RLS verified';
END
$test$;
