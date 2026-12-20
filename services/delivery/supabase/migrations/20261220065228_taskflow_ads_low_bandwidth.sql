-- Applied additive private registry for verified playback copies; original upload registry remains unchanged.
create table if not exists public.taskflow_ads_video_renditions_low_v1 (
 campaign_id text not null check(campaign_id ~ '^[A-Za-z0-9_-]{3,128}$'),
 creative_id text not null check(creative_id ~ '^[A-Za-z0-9_-]{3,128}$'),
 owner_uid text not null check(owner_uid ~ '^[A-Za-z0-9_-]{3,128}$'),
 original_src text not null check(length(original_src)<=1500),
 drive_file_id text not null check(drive_file_id ~ '^[A-Za-z0-9_-]{1,150}$'),
 byte_size integer not null check(byte_size between 1 and 8388608),
 duration numeric not null check(duration between 9.95 and 180.05),
 width integer not null check(width=1080),
 height integer not null check(height=1920),
 sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null default now(),
 primary key(campaign_id,creative_id)
);
alter table public.taskflow_ads_video_renditions_low_v1 enable row level security;
revoke all on public.taskflow_ads_video_renditions_low_v1 from public,anon,authenticated;
grant select,insert,update on public.taskflow_ads_video_renditions_low_v1 to service_role;
