-- Additive storage registry; existing campaigns and users remain untouched.
create table if not exists public.taskflow_ads_drive_uploads (
 id uuid primary key,
 owner_uid text not null check (owner_uid ~ '^[A-Za-z0-9_-]{3,128}$'),
 campaign_id text not null check (campaign_id ~ '^[A-Za-z0-9_-]{3,128}$'),
 creative_id text not null check (creative_id ~ '^[A-Za-z0-9_-]{3,128}$'),
 mime text not null check (mime in ('image/jpeg','image/png','image/webp','image/gif','video/mp4','video/webm')),
 byte_size bigint not null check (byte_size between 1 and 524288000),
 placement text not null check (placement in ('banner','entry','interaction')),
 session_uri text,
 drive_file_id text,
 state text not null default 'reserved' check (state in ('reserved','uploading','stored')),
 bytes_confirmed bigint not null default 0 check (bytes_confirmed>=0 and bytes_confirmed<=byte_size),
 lease_id uuid,
 lease_until timestamptz,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
alter table public.taskflow_ads_drive_uploads enable row level security;
revoke all on public.taskflow_ads_drive_uploads from public, anon, authenticated;
grant select,insert,update,delete on public.taskflow_ads_drive_uploads to service_role;
create index if not exists tf_ads_drive_owner_created on public.taskflow_ads_drive_uploads(owner_uid,created_at desc);
create index if not exists tf_ads_drive_created on public.taskflow_ads_drive_uploads(created_at desc);
create or replace function public.taskflow_ads_drive_reserve_v1212(
 p_id uuid,p_uid text,p_campaign text,p_creative text,p_mime text,p_size bigint,p_placement text)
returns boolean language plpgsql security invoker set search_path=pg_catalog,public as $$
declare n bigint; total bigint; owner_total bigint; owner_n bigint; existing public.taskflow_ads_drive_uploads%rowtype;
begin
 perform pg_advisory_xact_lock(12120042);
 select * into existing from public.taskflow_ads_drive_uploads where id=p_id;
 if found then return existing.owner_uid=p_uid and existing.campaign_id=p_campaign and existing.creative_id=p_creative and existing.mime=p_mime and existing.byte_size=p_size and existing.placement=p_placement; end if;
 select count(*),coalesce(sum(byte_size),0) into n,total from public.taskflow_ads_drive_uploads where created_at>now()-interval '24 hours';
 select count(*),coalesce(sum(byte_size),0) into owner_n,owner_total from public.taskflow_ads_drive_uploads where owner_uid=p_uid and created_at>now()-interval '24 hours';
 if n>=100 or total+p_size>3221225472 or owner_n>=12 or owner_total+p_size>1073741824 then return false; end if;
 insert into public.taskflow_ads_drive_uploads(id,owner_uid,campaign_id,creative_id,mime,byte_size,placement) values(p_id,p_uid,p_campaign,p_creative,p_mime,p_size,p_placement);
 return true;
end $$;
revoke all on function public.taskflow_ads_drive_reserve_v1212(uuid,text,text,text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.taskflow_ads_drive_reserve_v1212(uuid,text,text,text,text,bigint,text) to service_role;
