-- ClipFrom Studio (M3): projects, plan versions, render jobs, style profiles, paired PCs.
--
-- Security model (same rules as 20260923_security_lockdown):
--   * Every row has an owner; users only ever see their own rows.
--   * Service role bypasses RLS, so there are NO "service role" policies.
--   * Clients get explicit column grants; everything else is written by the
--     studio-device edge function (service role) on behalf of a paired PC.
--   * The PC never holds the service key: it holds a device token whose
--     SHA-256 hash lives in studio_devices.token_hash (never readable by clients).

-- ---------------------------------------------------------------- helpers
create or replace function public.studio_touch() returns trigger
language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------- devices
create table public.studio_devices (
  id            uuid primary key default gen_random_uuid(),
  owner         uuid not null references auth.users(id) on delete cascade,
  name          text not null check (char_length(name) between 1 and 60),
  token_hash    text not null unique,              -- sha256 hex of the device token
  created_at    timestamptz not null default now(),
  last_seen_at  timestamptz,
  revoked_at    timestamptz
);
create index studio_devices_owner on public.studio_devices(owner);

-- ---------------------------------------------------------------- style profiles
-- owner null = built-in style everyone can read (PbK / BADC seeds come from the PC).
create table public.style_profiles (
  id          uuid primary key default gen_random_uuid(),
  owner       uuid references auth.users(id) on delete cascade,
  slug        text not null check (slug ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  name        text not null,
  profile     jsonb not null,                       -- full kv profile (planner rules)
  card        jsonb not null default '{}'::jsonb,   -- kv.styles card for the picker
  updated_at  timestamptz not null default now(),
  created_at  timestamptz not null default now()
);
create unique index style_profiles_owner_slug on public.style_profiles (coalesce(owner, '00000000-0000-0000-0000-000000000000'::uuid), slug);
create trigger style_profiles_touch before update on public.style_profiles
  for each row execute function public.studio_touch();

-- ---------------------------------------------------------------- projects
create table public.studio_projects (
  id            uuid primary key default gen_random_uuid(),
  owner         uuid not null default auth.uid() references auth.users(id) on delete cascade,
  slug          text not null check (slug ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  name          text not null check (char_length(name) between 1 and 120),
  style         text not null,                      -- style_profiles.slug
  deliverable   text not null,
  model         text not null default 'opus' check (model in ('opus', 'sonnet')),
  footage_path  text not null check (char_length(footage_path) <= 400),  -- path on the owner's PC
  notes         text not null default '' check (char_length(notes) <= 4000),
  names         text not null default '' check (char_length(names) <= 1000),
  exclude       text[] not null default '{}',
  status        text not null default 'new'
                check (status in ('new', 'briefing', 'planning', 'rendering', 'ready', 'approved', 'final_ready', 'failed', 'archived')),
  status_note   text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (owner, slug)
);
create trigger studio_projects_touch before update on public.studio_projects
  for each row execute function public.studio_touch();

-- ---------------------------------------------------------------- plans
-- One row per plan version. Written by the PC (via studio-device), read by the review UI.
create table public.studio_plans (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid not null references public.studio_projects(id) on delete cascade,
  owner         uuid not null references auth.users(id) on delete cascade,
  version       int  not null check (version >= 1),
  plan          jsonb not null,                     -- kv.plan/1
  bundle        jsonb,                              -- kv.bundle/1 (paths relative to storage folder)
  brief_summary jsonb,
  usage         jsonb,                              -- planner tokens / cost / seconds
  source        text not null default 'ai' check (source in ('ai', 'review', 'manual')),
  created_at    timestamptz not null default now(),
  unique (project_id, version)
);
create index studio_plans_owner on public.studio_plans(owner);

-- ---------------------------------------------------------------- jobs
-- Work for the PC. The web inserts a job; the PC claims it, runs it, reports back.
--   plan   : brief + AI plan + preview  (payload.max_usd = the cost the user agreed to)
--   review : apply a kv.review/1 export (payload.review) to plan_id, re-render preview
--   final  : full-quality render of plan_id into <footage>\Claude-Edit\
create table public.studio_jobs (
  id          uuid primary key default gen_random_uuid(),
  owner       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  project_id  uuid not null references public.studio_projects(id) on delete cascade,
  plan_id     uuid references public.studio_plans(id) on delete set null,
  kind        text not null check (kind in ('plan', 'review', 'final')),
  payload     jsonb not null default '{}'::jsonb check (pg_column_size(payload) <= 262144),
  status      text not null default 'queued'
              check (status in ('queued', 'claimed', 'running', 'done', 'failed', 'cancelled')),
  progress    text,
  result      jsonb,                                -- QA report, output path, usage
  error       text,
  device_id   uuid references public.studio_devices(id) on delete set null,
  claimed_at  timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index studio_jobs_queue on public.studio_jobs(owner, status, created_at);
create index studio_jobs_project on public.studio_jobs(project_id);
create trigger studio_jobs_touch before update on public.studio_jobs
  for each row execute function public.studio_touch();

-- A job must point at the caller's own project (and own plan, if any).
create or replace function public.studio_jobs_check_refs() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from studio_projects where id = new.project_id and owner = new.owner) then
    raise exception 'project not found';
  end if;
  if new.plan_id is not null and not exists (
      select 1 from studio_plans where id = new.plan_id and project_id = new.project_id and owner = new.owner) then
    raise exception 'plan not found';
  end if;
  return new;
end $$;
create trigger studio_jobs_refs before insert on public.studio_jobs
  for each row execute function public.studio_jobs_check_refs();
-- Trigger-only helpers: not callable through /rest/v1/rpc.
revoke all on function public.studio_jobs_check_refs() from public, anon, authenticated;
revoke all on function public.studio_touch() from public, anon, authenticated;

-- ---------------------------------------------------------------- privileges
revoke all on public.studio_devices, public.style_profiles, public.studio_projects,
              public.studio_plans, public.studio_jobs from anon, authenticated;

-- devices: list your PCs (no token_hash), revoke one.
grant select (id, owner, name, created_at, last_seen_at, revoked_at) on public.studio_devices to authenticated;
grant update (revoked_at) on public.studio_devices to authenticated;

-- styles: read only (editor comes later).
grant select on public.style_profiles to authenticated;

-- projects: create and edit the brief; status is the PC's.
grant select on public.studio_projects to authenticated;
grant insert (slug, name, style, deliverable, model, footage_path, notes, names, exclude) on public.studio_projects to authenticated;
grant update (name, model, notes, names, exclude) on public.studio_projects to authenticated;
grant delete on public.studio_projects to authenticated;

-- plans: read only.
grant select on public.studio_plans to authenticated;

-- jobs: queue work, cancel it.
grant select on public.studio_jobs to authenticated;
grant insert (project_id, plan_id, kind, payload) on public.studio_jobs to authenticated;
grant update (status) on public.studio_jobs to authenticated;

-- ---------------------------------------------------------------- RLS
alter table public.studio_devices  enable row level security;
alter table public.style_profiles  enable row level security;
alter table public.studio_projects enable row level security;
alter table public.studio_plans    enable row level security;
alter table public.studio_jobs     enable row level security;

create policy "own devices: read"   on public.studio_devices for select to authenticated using (owner = auth.uid());
create policy "own devices: revoke" on public.studio_devices for update to authenticated
  using (owner = auth.uid() and revoked_at is null) with check (owner = auth.uid() and revoked_at is not null);

create policy "styles: built-in or own" on public.style_profiles for select to authenticated
  using (owner is null or owner = auth.uid());

create policy "own projects: read"   on public.studio_projects for select to authenticated using (owner = auth.uid());
create policy "own projects: create" on public.studio_projects for insert to authenticated with check (owner = auth.uid());
create policy "own projects: edit"   on public.studio_projects for update to authenticated using (owner = auth.uid()) with check (owner = auth.uid());
create policy "own projects: delete" on public.studio_projects for delete to authenticated using (owner = auth.uid());

create policy "own plans: read" on public.studio_plans for select to authenticated using (owner = auth.uid());

create policy "own jobs: read"   on public.studio_jobs for select to authenticated using (owner = auth.uid());
create policy "own jobs: queue"  on public.studio_jobs for insert to authenticated with check (owner = auth.uid() and status = 'queued');
create policy "own jobs: cancel" on public.studio_jobs for update to authenticated
  using (owner = auth.uid() and status in ('queued', 'claimed', 'running'))
  with check (owner = auth.uid() and status = 'cancelled');

-- ---------------------------------------------------------------- PC job claim
-- Atomically hand the oldest queued job of the device's owner to that device.
create or replace function public.studio_claim_job(p_device uuid) returns setof public.studio_jobs
language plpgsql security definer set search_path = public as $$
declare v_owner uuid;
begin
  select owner into v_owner from studio_devices where id = p_device and revoked_at is null;
  if v_owner is null then return; end if;
  -- A claim nobody has touched for 2h is treated as abandoned (PC crashed / closed).
  update studio_jobs set status = 'queued', device_id = null, claimed_at = null
   where owner = v_owner and status in ('claimed', 'running') and updated_at < now() - interval '2 hours';
  return query
    update studio_jobs j set status = 'claimed', device_id = p_device, claimed_at = now()
     where j.id = (select id from studio_jobs
                    where owner = v_owner and status = 'queued'
                    order by created_at
                    for update skip locked limit 1)
    returning j.*;
end $$;
revoke all on function public.studio_claim_job(uuid) from public, anon, authenticated;
grant execute on function public.studio_claim_job(uuid) to service_role;

-- ---------------------------------------------------------------- storage
-- Private bucket for preview MP4s and thumbnails: <owner>/<project_id>/<plan_id>/...
-- Uploads only through signed upload URLs issued by studio-device; owners read their folder.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('studio', 'studio', false, 209715200, array['video/mp4', 'image/jpeg', 'application/json'])
on conflict (id) do nothing;

create policy "studio: owner reads own folder" on storage.objects for select to authenticated
  using (bucket_id = 'studio' and (storage.foldername(name))[1] = auth.uid()::text);
