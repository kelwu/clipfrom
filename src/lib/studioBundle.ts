// ClipFrom Studio: review bundles made by the PC (kv/bundle.py, schema kv.bundle/1), one per plan version.
// They are stored in studio_plans.bundle; the preview and thumbnails sit in the private "studio" bucket
// (see studioApi.loadPlanBundle). Review edits are kept per plan version in localStorage until sent.

export interface HookOption { summary: string; source_moments: string; why: string }
export interface VoLine { section: string; at: number; text: string; verify: string }
/** A recorded take, cut into lines and placed on the edit by the PC (kv.voalign). */
export interface PlacedVo {
  file: string;                                            // take file name (the path stays on the PC)
  lines: { in: number; out: number; at: number; text: string }[];
  issues: string[];
}
export interface MontageItem {
  section?: string; kind: "video" | "photo"; src: string;
  in?: number; out?: number; dur?: number;
  grade: string; push?: number; pan?: [number, number]; crop_y?: number; room_in?: number; note?: string;
}
export interface TalkItem {
  section?: string; layout: string;
  voice: { src: string | null; in: number; out: number };
  picture?: { src: string; in?: number; speed?: number };
  crop?: unknown; note?: string;
}
export type PlanItem = MontageItem | TalkItem;

export interface Plan {
  schema: string; engine: "montage" | "talk"; profile?: string; deliverable?: string; name: string;
  size: [number, number]; items: PlanItem[]; vo_draft?: VoLine[];
  meta?: Record<string, unknown>;
  [k: string]: unknown;
}

export interface Bundle {
  schema: "kv.bundle/1"; id: string; name: string; engine: "montage" | "talk"; created: string;
  style: {
    id: string; name: string; about?: string; never_add?: string[];
    hook?: { max_s?: number; patterns?: string[] };
    deliverable?: { id: string; size: [number, number]; platforms?: string[]; target_s?: [number, number] };
  } | null;
  size: [number, number]; proxy: string; proxy_seconds: number | null; times_exact: boolean;
  timeline: { start: number; end: number; thumb: string }[];
  plan: Plan;
  hook_options: HookOption[]; chosen_hook: number;
  vo_draft: VoLine[]; vo?: PlacedVo | null; notes: string[]; fixes: string[]; issues: [string, string][];
  usage?: { model: string; cost_usd: number; seconds: number } | null;
  urls?: Record<string, string>;    // signed URLs for proxy and thumbs, added when loaded
}

/** URL of a file in the bundle (the preview or a thumbnail). */
export const asset = (b: Bundle, rel: string) => b.urls?.[rel] ?? "";

// ---------------------------------------------------------------- review edits

export interface ItemEdit { drop?: boolean; dIn?: number; dOut?: number }
export interface Review {
  items: Record<number, ItemEdit>;
  hook: number | null;              // null = keep the AI's pick
  vo: Record<number, string>;       // edited voiceover text by line index
}
export const emptyReview = (): Review => ({ items: {}, hook: null, vo: {} });

const key = (id: string) => `studio-review:${id}`;
export function loadReview(id: string): Review {
  try { return { ...emptyReview(), ...JSON.parse(localStorage.getItem(key(id)) ?? "{}") }; }
  catch { return emptyReview(); }
}
export const saveReview = (id: string, r: Review) => localStorage.setItem(key(id), JSON.stringify(r));

export const isMontage = (it: PlanItem): it is MontageItem => "kind" in it;

/** Seconds an item lasts in the edit, after trims. */
export function itemSeconds(it: PlanItem, e?: ItemEdit): number {
  if (e?.drop) return 0;
  const dIn = e?.dIn ?? 0, dOut = e?.dOut ?? 0;
  if (isMontage(it)) return it.kind === "photo" ? (it.dur ?? 0) + dOut : (it.out ?? 0) + dOut - ((it.in ?? 0) + dIn);
  return it.voice.out + dOut - (it.voice.in + dIn);
}

export const MIN_SHOT = 0.4;
export const TRIM_STEP = 0.1;

/** Can this trim be applied? Keeps every shot at least MIN_SHOT long and in/out inside the clip's start. */
export function canTrim(it: PlanItem, e: ItemEdit | undefined, which: "dIn" | "dOut", delta: number): boolean {
  const next = { ...e, [which]: round((e?.[which] ?? 0) + delta) };
  if (itemSeconds(it, next) < MIN_SHOT - 1e-6) return false;
  if (which === "dIn") {
    const base = isMontage(it) ? it.in ?? 0 : it.voice.in;
    if (base + (next.dIn ?? 0) < 0) return false;
  }
  // Extending past the planned out point can run off the end of the clip; the toolkit
  // re-checks clip lengths when it applies the review, so allow at most +0.5s here.
  if (which === "dOut" && (next.dOut ?? 0) > 0.5 + 1e-6) return false;
  return true;
}

export const round = (x: number) => Math.round(x * 1000) / 1000;

export function editCount(r: Review, b: Bundle): number {
  const items = Object.values(r.items).filter(e => e.drop || e.dIn || e.dOut).length;
  const vo = Object.entries(r.vo).filter(([i, t]) => t !== b.vo_draft[+i]?.text).length;
  return items + vo + (r.hook !== null && r.hook !== b.chosen_hook ? 1 : 0);
}

/** The reviewed plan, ready for `python -m kv.bundle apply`. */
export function exportReview(b: Bundle, r: Review) {
  const items: PlanItem[] = [];
  let carry = "";  // a dropped shot's section label moves to the next kept shot
  b.plan.items.forEach((orig, i) => {
    const e = r.items[i];
    if (e?.drop) { if (orig.section) carry = orig.section; return; }
    const it = carry && !orig.section ? { ...orig, section: carry } : orig;
    carry = "";
    const dIn = e?.dIn ?? 0, dOut = e?.dOut ?? 0;
    if (isMontage(it)) {
      items.push(it.kind === "photo"
        ? { ...it, dur: round((it.dur ?? 0) + dOut) }
        : { ...it, in: round((it.in ?? 0) + dIn), out: round((it.out ?? 0) + dOut) });
    } else {
      items.push({ ...it, voice: { ...it.voice, in: round(it.voice.in + dIn), out: round(it.voice.out + dOut) } });
    }
  });
  const vo_draft = b.vo_draft.map((l, i) => (r.vo[i] !== undefined ? { ...l, text: r.vo[i] } : l));
  return {
    schema: "kv.review/1", bundle: b.id, plan_name: b.plan.name, reviewed: new Date().toISOString(),
    hook: r.hook ?? b.chosen_hook, hook_changed: r.hook !== null && r.hook !== b.chosen_hook,
    dropped: Object.entries(r.items).filter(([, e]) => e.drop).map(([i]) => +i),
    items, vo_draft,
  };
}

export function fmt(t: number, dp = 1): string {
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(dp).padStart(dp ? dp + 3 : 2, "0")}`;
}
