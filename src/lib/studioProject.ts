// ClipFrom Studio: style cards and new-project helpers.
// Style cards (kv.styles/1) are sent up by the paired PC (kv.agent) into style_profiles.card.

/** The dearest and longest earlier run. `revise` is the same for AI revisions of a finished plan and `agent` for
 *  Agent mode reviews (null: none yet). */
export interface RunCost { usd: number; seconds: number; runs: number }
export interface CostHint extends RunCost { revise?: RunCost | null; agent?: RunCost | null }
export interface StyleDeliverable {
  id: string; size: [number, number]; platforms: string[]; target_s: [number, number] | null;
  cost: { opus: CostHint | null; sonnet: CostHint | null };
}
export interface Style {
  id: string; name: string; engine: "montage" | "talk"; engine_label: string; about: string;
  deliverables: StyleDeliverable[]; never_add: string[];
  hook: { max_s: number | null; rule: string };
  structure?: Record<string, string> | null; has_voiceover: boolean;
  /** The style has post-caption rules, so a final render can also draft the caption (a paid web-search lookup). */
  post_caption?: boolean;
}

export type Model = "opus" | "sonnet";
export const MODELS: { id: Model; label: string }[] = [
  { id: "opus", label: "Claude Opus 5.5" },
  { id: "sonnet", label: "Claude Sonnet 5.5" },
];

export const slug = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);

export const projectId = (name: string, deliverable: string) => {
  const base = slug(name);
  return base ? `${base}-${deliverable}` : "";
};

/** "Copy as path" in Explorer wraps the path in quotes; people also paste trailing slashes. */
export const cleanPath = (p: string) => p.trim().replace(/^["']|["']$/g, "").replace(/[\\/]+$/, "");

export const looksLikeFolder = (p: string) => /^([a-zA-Z]:[\\/]|\\\\|\/|~[\\/])/.test(p);

export const fmtLen = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
export const shape = (size: [number, number]) =>
  size[1] > size[0] ? "Vertical 9:16" : size[0] === size[1] ? "Square" : "Landscape 16:9";
export const costText = (c: CostHint | null) =>
  c ? `up to $${c.usd.toFixed(2)} · about ${Math.max(1, Math.round(c.seconds / 60))} min` : "no runs yet";

// "What's this video about?": the creator's facts. The planner and every AI revision read them as facts to
// follow over their own guesses (kv.studio.notes_for_planner). Stored in studio_projects.notes (max 4000).
export const CONTEXT_MAX = 4000;
export const CONTEXT_HINT: Record<string, string> = {
  montage: [
    "Where you went and when (e.g. Meat Carnival 2026, a food festival at Pier 70, SF, July 18)",
    "Who you were with",
    "What you ate or saw, in order: dishes, chefs, restaurants or stations",
    "What to highlight, and anything to leave out",
  ].join("\n"),
  talk: [
    "What the video is about and who it's for",
    "The sponsor and what they want said, if any",
    "Lines that must stay, and anything to cut",
  ].join("\n"),
};
