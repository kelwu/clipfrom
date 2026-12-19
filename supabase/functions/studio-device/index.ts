import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js";

// studio-device: the only door between a creator's PC (Claude-Video-Toolkit) and Studio data.
//
// Two kinds of caller:
//   * The web app, with the user's Supabase JWT  ->  action "pair" (admin-only while Studio is gated).
//     Returns a one-time device token; only its SHA-256 hash is stored.
//   * The PC, with header  x-studio-device: <token>  ->  everything else. Every query is scoped to
//     the device owner's rows, so a token can never reach another user's data.
//
// Deploy with verify_jwt = false: device tokens are not Supabase JWTs, and this function
// authenticates both kinds of caller itself.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-studio-device",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const BUCKET = "studio";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const UPLOAD_NAME = /^(proxy\.mp4|bundle\.json|thumbs\/\d{2,3}\.jpg)$/;
const TAKE_NAME = /^take-\d{8}-\d{6}\.(webm|m4a|ogg)$/;
const PROJECT_STATUS = new Set(["briefing", "planning", "rendering", "ready", "final_ready", "failed"]);
const DEVICE_JOB_STATUS = new Set(["running", "done", "failed"]);
const MAX_JSON_BYTES = 2_000_000;

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const b64 = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `kvd_${b64}`;
}

function uuid(v: unknown, field: string): string {
  if (typeof v !== "string" || !UUID.test(v)) throw new HttpError(400, `${field} must be a uuid`);
  return v;
}

function sizeOk(v: unknown, field: string) {
  if (v !== undefined && JSON.stringify(v).length > MAX_JSON_BYTES) throw new HttpError(413, `${field} too large`);
}

type Device = { id: string; owner: string; name: string };

// ------------------------------------------------------------------ web: pair a PC
async function pair(admin: SupabaseClient, req: Request, body: Record<string, unknown>) {
  const jwt = req.headers.get("Authorization")?.replace("Bearer ", "") ?? "";
  const { data: { user }, error } = await admin.auth.getUser(jwt);
  if (error || !user) throw new HttpError(401, "Unauthorized");

  const { data: profile } = await admin.from("user_profiles").select("is_admin").eq("id", user.id).maybeSingle();
  if (!profile?.is_admin) throw new HttpError(403, "Studio is not open yet");

  const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
  if (!name) throw new HttpError(400, "name required");

  const { count } = await admin.from("studio_devices")
    .select("id", { count: "exact", head: true }).eq("owner", user.id).is("revoked_at", null);
  if ((count ?? 0) >= 5) throw new HttpError(409, "Too many paired PCs: remove one first");

  const token = newToken();
  const { data, error: insErr } = await admin.from("studio_devices")
    .insert({ owner: user.id, name, token_hash: await sha256Hex(token) })
    .select("id, name, created_at").single();
  if (insErr) throw insErr;
  // The token is shown once and never stored in plain text.
  return { device: data, token };
}

// ------------------------------------------------------------------ PC auth
async function deviceFrom(admin: SupabaseClient, req: Request): Promise<Device> {
  const token = req.headers.get("x-studio-device") ?? "";
  if (!token.startsWith("kvd_") || token.length < 40) throw new HttpError(401, "Unauthorized");
  const { data } = await admin.from("studio_devices")
    .select("id, owner, name").eq("token_hash", await sha256Hex(token)).is("revoked_at", null).maybeSingle();
  if (!data) throw new HttpError(401, "Unauthorized");
  await admin.from("studio_devices").update({ last_seen_at: new Date().toISOString() }).eq("id", data.id);
  return data as Device;
}

async function ownProject(admin: SupabaseClient, dev: Device, projectId: string) {
  const { data } = await admin.from("studio_projects").select("*")
    .eq("id", projectId).eq("owner", dev.owner).maybeSingle();
  if (!data) throw new HttpError(404, "project not found");
  return data;
}

async function ownPlan(admin: SupabaseClient, dev: Device, projectId: string, planId: string) {
  const { data } = await admin.from("studio_plans").select("id, version")
    .eq("id", planId).eq("project_id", projectId).eq("owner", dev.owner).maybeSingle();
  if (!data) throw new HttpError(404, "plan not found");
  return data;
}

// ------------------------------------------------------------------ PC actions
async function claim(admin: SupabaseClient, dev: Device) {
  const { data, error } = await admin.rpc("studio_claim_job", { p_device: dev.id });
  if (error) throw error;
  const job = Array.isArray(data) ? data[0] : null;
  if (!job) return { job: null };
  const project = await ownProject(admin, dev, job.project_id);
  let plan = null;
  if (job.plan_id) {
    const { data: p } = await admin.from("studio_plans").select("id, version, plan")
      .eq("id", job.plan_id).eq("owner", dev.owner).maybeSingle();
    plan = p;
  }
  return { job, project, plan };
}

async function jobUpdate(admin: SupabaseClient, dev: Device, body: Record<string, unknown>) {
  const jobId = uuid(body.job_id, "job_id");
  const patch: Record<string, unknown> = {};
  if (body.status !== undefined) {
    if (typeof body.status !== "string" || !DEVICE_JOB_STATUS.has(body.status)) throw new HttpError(400, "bad status");
    patch.status = body.status;
  }
  if (typeof body.progress === "string") patch.progress = body.progress.slice(0, 200);
  if (typeof body.error === "string") patch.error = body.error.slice(0, 2000);
  if (body.result !== undefined) { sizeOk(body.result, "result"); patch.result = body.result; }
  if (body.plan_id !== undefined) patch.plan_id = uuid(body.plan_id, "plan_id");
  if (!Object.keys(patch).length) throw new HttpError(400, "nothing to update");

  // Only this device's live jobs; a job the user cancelled stays cancelled.
  const { data, error } = await admin.from("studio_jobs").update(patch)
    .eq("id", jobId).eq("owner", dev.owner).eq("device_id", dev.id).in("status", ["claimed", "running"])
    .select("id, status").maybeSingle();
  if (error) throw error;
  if (data) return { job: data };

  const { data: cur } = await admin.from("studio_jobs").select("status")
    .eq("id", jobId).eq("owner", dev.owner).maybeSingle();
  if (cur?.status === "cancelled") return { cancelled: true };
  throw new HttpError(404, "job not found");
}

async function projectStatus(admin: SupabaseClient, dev: Device, body: Record<string, unknown>) {
  const projectId = uuid(body.project_id, "project_id");
  if (typeof body.status !== "string" || !PROJECT_STATUS.has(body.status)) throw new HttpError(400, "bad status");
  const note = typeof body.status_note === "string" ? body.status_note.slice(0, 300) : null;
  const { error } = await admin.from("studio_projects").update({ status: body.status, status_note: note })
    .eq("id", projectId).eq("owner", dev.owner);
  if (error) throw error;
  return { ok: true };
}

async function putPlan(admin: SupabaseClient, dev: Device, body: Record<string, unknown>) {
  const projectId = uuid(body.project_id, "project_id");
  await ownProject(admin, dev, projectId);
  const plan = body.plan as Record<string, unknown> | undefined;
  if (!plan || typeof plan !== "object" || plan.schema !== "kv.plan/1") throw new HttpError(400, "plan must be kv.plan/1");
  for (const f of ["plan", "bundle", "brief_summary", "usage"]) sizeOk(body[f], f);
  const source = typeof body.source === "string" && ["ai", "review", "manual"].includes(body.source) ? body.source : "ai";

  // Next version number; retry once if two uploads race for it.
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data: last } = await admin.from("studio_plans").select("version")
      .eq("project_id", projectId).order("version", { ascending: false }).limit(1).maybeSingle();
    const version = (last?.version ?? 0) + 1;
    const { data, error } = await admin.from("studio_plans").insert({
      project_id: projectId, owner: dev.owner, version, plan, source,
      bundle: body.bundle ?? null, brief_summary: body.brief_summary ?? null, usage: body.usage ?? null,
    }).select("id, version").single();
    if (!error) return { plan_id: data.id, version: data.version, folder: `${dev.owner}/${projectId}/${data.id}` };
    if (error.code !== "23505") throw error;
  }
  throw new HttpError(409, "version conflict, try again");
}

async function setBundle(admin: SupabaseClient, dev: Device, body: Record<string, unknown>) {
  const projectId = uuid(body.project_id, "project_id");
  const planId = uuid(body.plan_id, "plan_id");
  await ownPlan(admin, dev, projectId, planId);
  sizeOk(body.bundle, "bundle");
  if (!body.bundle || typeof body.bundle !== "object") throw new HttpError(400, "bundle required");
  const { error } = await admin.from("studio_plans").update({ bundle: body.bundle }).eq("id", planId).eq("owner", dev.owner);
  if (error) throw error;
  return { ok: true };
}

async function uploadUrls(admin: SupabaseClient, dev: Device, body: Record<string, unknown>) {
  const projectId = uuid(body.project_id, "project_id");
  const planId = uuid(body.plan_id, "plan_id");
  await ownPlan(admin, dev, projectId, planId);
  const files = Array.isArray(body.files) ? body.files : [];
  if (!files.length || files.length > 120) throw new HttpError(400, "files: 1-120 names");

  const out: Record<string, { path: string; token: string; signed_url: string }> = {};
  for (const name of files) {
    if (typeof name !== "string" || !UPLOAD_NAME.test(name)) throw new HttpError(400, `bad file name: ${String(name).slice(0, 40)}`);
    const path = `${dev.owner}/${projectId}/${planId}/${name}`;
    const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path, { upsert: true });
    if (error) throw error;
    out[name] = { path, token: data.token, signed_url: data.signedUrl };
  }
  return { bucket: BUCKET, uploads: out };
}

// A voiceover take recorded in the browser: <owner>/<project_id>/takes/<name>. The PC downloads it to the
// footage folder. Only takes of the device owner's own projects, and the link lasts 10 minutes.
async function takeUrl(admin: SupabaseClient, dev: Device, body: Record<string, unknown>) {
  const projectId = uuid(body.project_id, "project_id");
  await ownProject(admin, dev, projectId);
  const name = typeof body.name === "string" ? body.name : "";
  if (!TAKE_NAME.test(name)) throw new HttpError(400, "bad take name");
  const path = `${dev.owner}/${projectId}/takes/${name}`;
  const { data, error } = await admin.storage.from(BUCKET).createSignedUrl(path, 600);
  if (error || !data) throw new HttpError(404, "take not found");
  return { path, signed_url: data.signedUrl };
}

async function syncStyles(admin: SupabaseClient, dev: Device, body: Record<string, unknown>) {
  const styles = Array.isArray(body.styles) ? body.styles : [];
  if (!styles.length || styles.length > 20) throw new HttpError(400, "styles: 1-20 entries");
  sizeOk(styles, "styles");
  const saved: string[] = [];
  for (const s of styles as Record<string, unknown>[]) {
    if (typeof s.slug !== "string" || !SLUG.test(s.slug)) throw new HttpError(400, "bad style slug");
    if (typeof s.name !== "string" || !s.name.trim()) throw new HttpError(400, "style name required");
    if (!s.profile || typeof s.profile !== "object") throw new HttpError(400, "style profile required");
    const row = { owner: dev.owner, slug: s.slug, name: s.name.trim().slice(0, 80), profile: s.profile, card: s.card ?? {} };
    const { data: existing } = await admin.from("style_profiles").select("id")
      .eq("owner", dev.owner).eq("slug", s.slug).maybeSingle();
    const { error } = existing
      ? await admin.from("style_profiles").update(row).eq("id", existing.id)
      : await admin.from("style_profiles").insert(row);
    if (error) throw error;
    saved.push(s.slug);
  }
  return { saved };
}

// ------------------------------------------------------------------ router
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  try {
    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body.action !== "string") return json({ error: "action required" }, 400);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    if (body.action === "pair") return json(await pair(admin, req, body));

    const dev = await deviceFrom(admin, req);
    switch (body.action) {
      case "hello":          return json({ device: { id: dev.id, name: dev.name } });
      case "claim":          return json(await claim(admin, dev));
      case "job_update":     return json(await jobUpdate(admin, dev, body));
      case "project_status": return json(await projectStatus(admin, dev, body));
      case "put_plan":       return json(await putPlan(admin, dev, body));
      case "set_bundle":     return json(await setBundle(admin, dev, body));
      case "upload_urls":    return json(await uploadUrls(admin, dev, body));
      case "sync_styles":    return json(await syncStyles(admin, dev, body));
      case "take_url":       return json(await takeUrl(admin, dev, body));
      default:               return json({ error: "unknown action" }, 400);
    }
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error("[studio-device]", err);
    return json({ error: "internal error" }, 500);
  }
});
