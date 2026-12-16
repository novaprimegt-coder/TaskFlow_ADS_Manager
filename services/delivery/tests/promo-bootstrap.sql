-- Extender solo la base aislada de GitHub Actions con el contrato de facturación.
alter table public.taskflow_ads_delivery_campaigns
 add column budget_cents bigint not null default 10000,
 add column budget_type text not null default 'daily',
 add column counted_day date,
 add column counted_total bigint not null default 0,
 add column counted_daily bigint not null default 0,
 add column billing_state text,
 add column billing_trial_expires_at timestamptz,
 add column billing_last_checked_at timestamptz,
 add column billing_owner_enabled boolean,
 add column billing_approved boolean;
create table public.taskflow_ads_advertiser_enrollment(
 owner_uid text primary key, registration_country text,
 budget_currency text generated always as
  (case registration_country when 'GT' then 'GTQ' when 'MX' then 'MXN' else 'USD' end) stored
);
create function public.taskflow_ads_enroll_advertiser(text) returns void language sql as $$
 insert into public.taskflow_ads_advertiser_enrollment(owner_uid) values($1) on conflict do nothing;
$$;
create function public.taskflow_ads_account_country(text,text) returns void language sql as $$
 update public.taskflow_ads_advertiser_enrollment set registration_country=$2 where owner_uid=$1 and registration_country is null;
$$;
