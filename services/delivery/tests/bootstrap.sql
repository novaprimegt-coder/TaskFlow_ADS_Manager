-- Exclusivamente para Postgres efímero de GitHub Actions.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE TABLE public.taskflow_ads_delivery_campaigns(
 campaign_id text PRIMARY KEY, owner_uid text NOT NULL,
 is_eligible boolean NOT NULL DEFAULT true,
 impression_goal integer NOT NULL DEFAULT 0,
 goal_delivered integer NOT NULL DEFAULT 0,
 goal_approved_at timestamptz,
 end_date date, start_date date, placement text NOT NULL DEFAULT 'banner', creative_ids text[] NOT NULL DEFAULT '{}', frequency_cap smallint NOT NULL DEFAULT 3, goal_suspended boolean DEFAULT false, requested_impressions integer DEFAULT 0, config_hash text, goal_config_hash text, region text, city text, country text
);
CREATE TABLE public.taskflow_ads_delivery_selections(
 selection_token uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 campaign_id text NOT NULL,
 session_hash text,
 creative_id text,
 slot text, placement text DEFAULT 'banner', day date DEFAULT current_date, audience_country text,
 selected_at timestamptz NOT NULL DEFAULT now(),
 impression_at timestamptz,
 click_at timestamptz
);
CREATE TABLE public.taskflow_ads_daily_charges(
 campaign_id text NOT NULL,charge_day date NOT NULL,
 owner_uid text NOT NULL,usd_debit_cents bigint NOT NULL,
 PRIMARY KEY(campaign_id,charge_day)
);
CREATE TABLE public.taskflow_ads_balances(
 uid text PRIMARY KEY,currency text NOT NULL DEFAULT 'USD',
 available_cents bigint NOT NULL DEFAULT 0,updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.taskflow_ads_payment_ledger(
 entry_id text PRIMARY KEY,uid text NOT NULL,kind text NOT NULL,order_id text,
 amount_cents bigint NOT NULL,currency text NOT NULL DEFAULT 'USD',
 created_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT taskflow_ads_payment_ledger_kind_check
  CHECK(kind=ANY(ARRAY['topup','refund','reversal']::text[]))
);
