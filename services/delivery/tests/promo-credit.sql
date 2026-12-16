-- Ejecutar dentro de una transacción de prueba y revertir al finalizar.
do $qa$
declare
 uid text := 'qa_'||replace(gen_random_uuid()::text,'-','');
 id text; cc text; credit public.taskflow_ads_promo_accounts; request_id uuid:=gen_random_uuid();
 t uuid; res text; active integer;
begin
 foreach cc in array array['MX','US','CO','GT'] loop
  id=uid||cc;
  perform public.taskflow_ads_enroll_advertiser(id);
  perform public.taskflow_ads_account_country(id,cc);
  credit=public.taskflow_ads_welcome_credit(id,8,20,now());
  if credit.initial_minor<>(case cc when 'GT' then 500000 when 'MX' then 1250000 else 62500 end)
  then raise exception 'FX %',cc;end if;
  if (public.taskflow_ads_welcome_credit(id,7,14,now())).balance_minor<>credit.initial_minor then raise exception 'repeat grant';end if;
 end loop;
 uid=uid||'GT';
 update public.taskflow_ads_promo_accounts set balance_minor=5 where owner_uid=uid;
 foreach id in array array[uid||'A',uid||'B',uid||'C'] loop
  insert into public.taskflow_ads_delivery_campaigns(campaign_id,owner_uid,budget_cents,budget_type,placement,creative_ids)
    values(id,uid,10000,'daily','entry',array['ad1']);
  perform public.taskflow_ads_bill_campaign(id,uid,now(),id<>uid||'C',true);
 end loop;
 t=public.taskflow_ads_register_creative_selection(repeat('a',64),uid||'A','entry','entry','ad1');
 if t is null then raise exception 'reservation';end if;
 if public.taskflow_ads_register_creative_selection(repeat('b',64),uid||'B','entry','entry','ad1') is not null then raise exception 'oversubscription';end if;
 res=public.taskflow_ads_confirm_creative_selection(t,repeat('a',64),uid||'A','ad1','entry','impression');
 if res<>'not_viewable' then raise exception 'premature %',res;end if;
 update public.taskflow_ads_delivery_selections set selected_at=now()-interval '2 seconds' where selection_token=t;
 res=public.taskflow_ads_confirm_creative_selection(t,repeat('a',64),uid||'A','ad1','entry','click');
 if res<>'recorded' or (select balance_minor from public.taskflow_ads_promo_accounts where owner_uid=uid)<>5 then raise exception 'click';end if;
 res=public.taskflow_ads_confirm_creative_selection(t,repeat('a',64),uid||'A','ad1','entry','impression');
 if res<>'recorded' then raise exception 'impression %',res;end if;
 res=public.taskflow_ads_confirm_creative_selection(t,repeat('a',64),uid||'A','ad1','entry','impression');
 if res<>'duplicate' or (select balance_minor from public.taskflow_ads_promo_accounts where owner_uid=uid)<>0 then raise exception 'dedup';end if;
 perform public.taskflow_ads_bill_campaign(uid||'B',uid,now(),true,true);
 if exists(select 1 from public.taskflow_ads_delivery_campaigns where owner_uid=uid and is_eligible) then raise exception 'not stopped';end if;
 if (public.taskflow_ads_welcome_credit(uid,8,20,now())).balance_minor<>0 then raise exception 'balance reset';end if;
 perform public.taskflow_ads_refill_promo(request_id,uid,'GTQ',50);
 if public.taskflow_ads_refill_promo(request_id,uid,'GTQ',50)<>50 then raise exception 'duplicate refill';end if;
 select count(*) into active from public.taskflow_ads_delivery_campaigns where owner_uid=uid and is_eligible and campaign_id in(uid||'A',uid||'B');
 if active<>2 or exists(select 1 from public.taskflow_ads_delivery_campaigns where campaign_id=uid||'C' and is_eligible) then raise exception 'incorrect resume';end if;
 if exists(select 1 from public.taskflow_ads_daily_charges where owner_uid=uid) then raise exception 'paid charge';end if;
end $qa$;
