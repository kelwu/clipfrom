// ClipFrom Studio data: projects, plan versions and jobs in Supabase (migration 20261218_studio).
// The browser only creates projects, queues jobs and cancels them; a paired PC (kv.agent) does the
// work through the studio-device edge function. Previews live in the private "studio" bucket.

import { supabase } from "@/lib/supabase";
import type { Bundle } from "@/lib/studioBundle";
import type { Style, Model } from "@/lib/studioProject";

export type ProjectStatus = "new" | "briefing" | "planning" | "rendering" | "ready" | "approved" | "final_ready" | "failed" | "archived";
export type JobKind = "plan" | "review" | "final";
export type JobStatus = "queued" | "claimed" | "running" | "done" | "failed" | "cancelled";

export interface ProjectRow {
  id: string; owner: string; slug: string; name: string; style: string; deliverable: string; model: Model;
  footage_path: string; notes: string; names: string; status: ProjectStatus; status_note: string | null;
  created_at: string; updated_at: string;
}
export interface PlanSummary {
  id: string; project_id: string; version: number; source: "ai" | "review" | "manual"; created_at: string;
  seconds: number | null; thumb: string | null;
}
export interface JobRow {
  id: string; project_id: string; plan_id: string | null; kind: JobKind; status: JobStatus;
  progress: string | null; error: string | null; result: Record<string, unknown> | null;
  created_at: string; updated_at: string; claimed_at: string | null;
  /** Which optional parts this job asked for (null = not asked), so its steps can be shown up front. */
  wants_revise: number | null; wants_agent: number | null; wants_vo: unknown; wants_post: number | null;
}
export interface DeviceRow { id: string; name: string; created_at: string; last_seen_at: string | null; revoked_at: string | null }

const BUCKET = "studio";
export const LIVE: JobStatus[] = ["queued", "claimed", "running"];
const must = <T,>(r: { data: T | null; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
};

// ---------------------------------------------------------------- styles
export async function loadStyles(): Promise<Style[]> {
  const rows = must(await supabase.from("style_profiles").select("slug, card").order("name"));
  return (rows as { slug: string; card: Style }[]).filter(r => r.card?.id).map(r => r.card);
}

// ---------------------------------------------------------------- projects
export const listProjects = async () =>
  must(await supabase.from("studio_projects").select("*").neq("status", "archived").order("updated_at", { ascending: false })) as ProjectRow[];

export const getProject = async (id: string) =>
  must(await supabase.from("studio_projects").select("*").eq("id", id).maybeSingle()) as ProjectRow | null;

export async function listPlans(projectIds?: string[]): Promise<PlanSummary[]> {
  let q = supabase.from("studio_plans")
    .select("id, project_id, version, source, created_at, seconds:bundle->proxy_seconds, thumb:bundle->timeline->0->>thumb")
    .not("bundle", "is", null)
    .order("version", { ascending: false });
  if (projectIds) q = q.in("project_id", projectIds);
  return must(await q) as PlanSummary[];
}

export async function listJobs(projectId?: string): Promise<JobRow[]> {
  let q = supabase.from("studio_jobs").select("id, project_id, plan_id, kind, status, progress, error, result, created_at, updated_at, claimed_at, "
    + "wants_revise:payload->revise->max_usd, wants_agent:payload->agent->max_usd, wants_vo:payload->voiceover, wants_post:payload->post_caption->max_usd")
    .order("created_at", { ascending: false }).limit(200);
  if (projectId) q = q.eq("project_id", projectId);
  return must(await q) as unknown as JobRow[];
}

export interface NewProject {
  slug: string; name: string; style: string; deliverable: string; model: Model;
  footage_path: string; notes: string; names: string;
}
// The creator's context ("What's this video about?"). Owners may update notes (RLS + column grant).
export async function saveNotes(projectId: string, notes: string) {
  const r = await supabase.from("studio_projects").update({ notes }).eq("id", projectId);
  if (r.error) throw new Error(r.error.message);
}

export async function createProject(p: NewProject, maxUsd: number): Promise<string> {
  const r = await supabase.from("studio_projects").insert(p).select("id").single();
  if (r.error) throw new Error(r.error.code === "23505" ? "You already have a project with this name and format." : r.error.message);
  await queueJob(r.data.id, "plan", null, { max_usd: maxUsd });
  return r.data.id;
}

export async function queueJob(projectId: string, kind: JobKind, planId: string | null, payload: Record<string, unknown> = {}) {
  must(await supabase.from("studio_jobs").insert({ project_id: projectId, kind, plan_id: planId, payload }).select("id").single());
}

export const cancelJob = async (id: string) => { must(await supabase.from("studio_jobs").update({ status: "cancelled" }).eq("id", id).select("id")); };
/** Send a failed job again exactly as it was. Not for jobs with an AI step: those need a fresh spending approval. */
export async function resendJob(id: string) {
  const j = must(await supabase.from("studio_jobs").select("project_id, kind, plan_id, payload").eq("id", id).single()) as
    { project_id: string; kind: JobKind; plan_id: string | null; payload: Record<string, unknown> | null };
  await queueJob(j.project_id, j.kind, j.plan_id, j.payload ?? {});
}

/** Upload a voiceover take recorded in the browser to <owner>/<project>/takes/take-YYYYMMDD-HHMMSS.<ext>.
 *  Returns the file name, which the PC uses to fetch it (studio-device take_url). */
export async function uploadTake(owner: string, projectId: string, blob: Blob): Promise<string> {
  const type = (blob.type || "audio/webm").split(";")[0];
  const ext = ({ "audio/webm": "webm", "audio/mp4": "m4a", "audio/ogg": "ogg" } as Record<string, string>)[type];
  if (!ext) throw new Error(`This browser recorded ${type}, which Studio can't use yet. Try Chrome.`);
  const d = new Date(), p = (n: number) => String(n).padStart(2, "0");
  const name = `take-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`;
  const { error } = await supabase.storage.from("studio").upload(`${owner}/${projectId}/takes/${name}`, blob, { contentType: type, upsert: false });
  if (error) throw new Error(`Upload failed: ${error.message}`);
  return name;
}

/** Every file under a folder of the `studio` bucket (list() is one level deep, so walk sub-folders). */
async function listStudioFiles(folder: string): Promise<string[]> {
  const out: string[] = [];
  for (let offset = 0; ; offset += 100) {
    const { data, error } = await supabase.storage.from("studio").list(folder, { limit: 100, offset });
    if (error) throw new Error(error.message);
    for (const f of data ?? []) {
      const path = `${folder}/${f.name}`;
      if (f.id) out.push(path); else out.push(...await listStudioFiles(path)); // id is null for folders
    }
    if (!data || data.length < 100) return out;
  }
}

/** Remove a project's previews and thumbnails: <owner>/<project_id>/... */
export async function deleteProjectFiles(owner: string, projectId: string) {
  const paths = await listStudioFiles(`${owner}/${projectId}`);
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await supabase.storage.from("studio").remove(paths.slice(i, i + 100));
    if (error) throw new Error(error.message);
  }
  return paths.length;
}

/** Delete a project with its plans and jobs (cascade) and its stored files. Files go first, so a
 *  failure there leaves the project in place to retry rather than orphaning the files. */
export const deleteProject = async (p: Pick<ProjectRow, "id" | "owner">) => {
  await deleteProjectFiles(p.owner, p.id);
  must(await supabase.from("studio_projects").delete().eq("id", p.id).select("id"));
};

// ---------------------------------------------------------------- a plan's review bundle
/** The bundle for one plan version, with signed URLs for its preview and thumbnails (valid 1 hour). */
export async function loadPlanBundle(projectId: string, planId?: string): Promise<(Bundle & { planId: string; version: number }) | null> {
  let q = supabase.from("studio_plans").select("id, owner, version, bundle").eq("project_id", projectId).not("bundle", "is", null);
  q = planId ? q.eq("id", planId) : q.order("version", { ascending: false }).limit(1);
  const rows = must(await q) as { id: string; owner: string; version: number; bundle: Bundle }[];
  const row = rows[0];
  if (!row) return null;
  const b = row.bundle;
  const folder = `${row.owner}/${projectId}/${row.id}`;
  const rels = [b.proxy, ...b.timeline.map(t => t.thumb)];
  const signed = must(await supabase.storage.from(BUCKET).createSignedUrls(rels.map(r => `${folder}/${r}`), 3600));
  const urls: Record<string, string> = {};
  signed.forEach((s, i) => { if (s.signedUrl) urls[rels[i]] = s.signedUrl; });
  return { ...b, id: row.id, urls, planId: row.id, version: row.version };
}

/** Signed thumbnail URLs for the project list, keyed by plan id. */
export async function thumbUrls(owner: string, plans: PlanSummary[]): Promise<Record<string, string>> {
  const withThumb = plans.filter(p => p.thumb);
  if (!withThumb.length) return {};
  const signed = must(await supabase.storage.from(BUCKET)
    .createSignedUrls(withThumb.map(p => `${owner}/${p.project_id}/${p.id}/${p.thumb}`), 3600));
  const out: Record<string, string> = {};
  signed.forEach((s, i) => { if (s.signedUrl) out[withThumb[i].id] = s.signedUrl; });
  return out;
}

// ---------------------------------------------------------------- paired PCs
export const listDevices = async () =>
  must(await supabase.from("studio_devices").select("id, name, created_at, last_seen_at, revoked_at")
    .is("revoked_at", null).order("created_at")) as DeviceRow[];

export async function pairDevice(name: string): Promise<{ token: string; device: DeviceRow }> {
  const { data, error } = await supabase.functions.invoke("studio-device", { body: { action: "pair", name } });
  if (error) {
    let msg = error.message;
    try { msg = (await (error as { context?: Response }).context?.json())?.error ?? msg; } catch { /* keep message */ }
    throw new Error(msg);
  }
  return data;
}

export const unpairDevice = async (id: string) => {
  must(await supabase.from("studio_devices").update({ revoked_at: new Date().toISOString() }).eq("id", id).select("id"));
};

/** A PC counts as online if it checked in within the last 2 minutes (the agent polls every 10s). */
export const online = (d: DeviceRow) => !!d.last_seen_at && Date.now() - new Date(d.last_seen_at).getTime() < 120_000;

// ---------------------------------------------------------------- wording
export const STATUS_LABEL: Record<ProjectStatus, string> = {
  new: "waiting for PC", briefing: "reading footage", planning: "AI planning", rendering: "rendering",
  ready: "ready to review", approved: "approved", final_ready: "final ready", failed: "failed", archived: "archived",
};
export const JOB_LABEL: Record<JobKind, string> = { plan: "Plan", review: "Apply review", final: "Final render" };

/** Budget to approve for a paid job: the highest earlier cost plus a 25% margin, or $1 with no history. */
export const budgetFor = (usd: number | null | undefined) => (usd ? Math.ceil(usd * 1.25 * 100) / 100 : 1);
