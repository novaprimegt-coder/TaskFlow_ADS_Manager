-- A session is scoped to one Guatemala day. Only a confirmed view counts.
-- The delivery function resolves ownership before calling this aggregate.
create or replace function public.taskflow_ads_daily_session_reach(p_ids text[])
returns table (campaign_id text, reach_day date, sessions bigint, impressions bigint)
language sql stable security invoker
set search_path = pg_catalog
as $$
  with requested as (
    select distinct id from unnest(p_ids) ids(id)
    where cardinality(p_ids) between 1 and 12 and id ~ '^[A-Za-z0-9_-]{3,128}$'
  ), current_gt as (
    select (now() at time zone 'America/Guatemala')::date as day
  )
  select r.id, d.day, count(distinct nullif(s.session_hash,'')), count(s.impression_at)
  from requested r cross join current_gt d
  left join public.taskflow_ads_delivery_selections s
    on s.campaign_id=r.id and s.day=d.day and s.impression_at is not null
  group by r.id,d.day;
$$;
revoke all on function public.taskflow_ads_daily_session_reach(text[]) from public, anon, authenticated;
grant execute on function public.taskflow_ads_daily_session_reach(text[]) to service_role;
