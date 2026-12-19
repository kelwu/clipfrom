// ClipFrom Studio: styles and new projects.
// Styles are exported by the local toolkit (python -m kv.studio styles -> styles.json, schema kv.styles/1).
// A project file (kv.project/1) is what the PC runs: python -m kv.studio run <file>.
// Until the Supabase link exists, the file is downloaded and projects waiting for the PC are kept in localStorage.

import { BUNDLE_ROOT } from "@/lib/studioBundle";

export interface CostHint { usd: number; seconds: number; runs: number }
export interface StyleDeliverable {
  id: string; size: [number, number]; platforms: string[]; target_s: [number, number] | null;
  cost: { opus: CostHint | null; sonnet: CostHint | null };
}
export interface Style {
  id: string; name: string; engine: "montage" | "talk"; engine_label: string; about: string;
  deliverables: StyleDeliverable[]; never_add: string[];
  hook: { max_s: number | null; rule: string };
  structure?: Record<string, string> | null; has_voiceover: boolean;
}

export async function loadStyles(): Promise<Style[]> {
  const r = await fetch(`${BUNDLE_ROOT}/styles.json`, { cache: "no-store" });
  if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return [];
  return (await r.json()).styles ?? [];
}

export type Model = "opus" | "sonnet";
export const MODELS: { id: Model; label: string }[] = [
  { id: "opus", label: "Claude Opus 5.5" },
  { id: "sonnet", label: "Claude Sonnet 5.5" },
];

export interface Project {
  schema: "kv.project/1"; id: string; name: string; style: string; deliverable: string;
  footage: string; model: Model; notes: string; names: string; exclude: string[]; created: string;
}

export const slug = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);

export const projectId = (name: string, deliverable: string) => {
  const base = slug(name);
  return base ? `${base}-${deliverable}` : "";
};

/** "Copy as path" in Explorer wraps the path in quotes; people also paste trailing slashes. */
export const cleanPath = (p: string) => p.trim().replace(/^["']|["']$/g, "").replace(/[\\/]+$/, "");

export const looksLikeFolder = (p: string) => /^([a-zA-Z]:[\\/]|\\\\|\/|~[\\/])/.test(p);

export const fileName = (id: string) => `${id}.project.json`;

/** Run from the toolkit folder; kv.studio expands the ~. */
export const runCommand = (id: string) =>
  `venv\\Scripts\\python -m kv.studio run "~/Downloads/${fileName(id)}"`;

export function downloadProject(p: Project) {
  const blob = new Blob([JSON.stringify(p, null, 1)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: fileName(p.id) });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------- projects waiting for the PC
export interface PendingProject { id: string; name: string; style: string; deliverable: string; created: string }
const KEY = "studio-projects";

export function loadPending(): PendingProject[] {
  try { return JSON.parse(localStorage.getItem(KEY) ?? "[]"); } catch { return []; }
}
export function savePending(p: PendingProject) {
  localStorage.setItem(KEY, JSON.stringify([p, ...loadPending().filter(x => x.id !== p.id)].slice(0, 30)));
}
export function removePending(id: string) {
  localStorage.setItem(KEY, JSON.stringify(loadPending().filter(x => x.id !== id)));
}

export const fmtLen = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
export const shape = (size: [number, number]) =>
  size[1] > size[0] ? "Vertical 9:16" : size[0] === size[1] ? "Square" : "Landscape 16:9";
export const costText = (c: CostHint | null) =>
  c ? `up to $${c.usd.toFixed(2)} · about ${Math.max(1, Math.round(c.seconds / 60))} min` : "no runs yet";
