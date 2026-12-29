// What the PC is doing right now, worked out from the job's progress text (kv.agent Job.step / Job.rendering).
import type { JobRow } from "@/lib/studioApi";

export interface JobStep { id: string; label: string }
export interface JobProgress {
  steps: JobStep[];
  current: number;                          // index into steps; -1 while the job is still queued
  detail: string;                           // the PC's own words for this moment
  render: { n: number; total: number; unit: "shot" | "part" } | null;   // n is the one being rendered
}

// Order matters: "checking the render" and "rendering …" both mention a render.
const MATCH: [string, RegExp][] = [
  ["agent", /^agent:/],
  ["read", /^footage brief/],
  ["check", /^checking the render/],
  ["captions", /^writing caption files/],
  ["post", /^drafting the post caption/],
  ["upload", /^(uploading|saved your feedback)/],
  ["render", /^(rendering|final render|joining the shots|mixing your voiceover|encoding the video)/],
  ["voice", /^(placing your voiceover|placed \d+ of|downloading your recording)/],
  ["claude", /^(planning the edit|plan:|revising|revised)/],
  ["apply", /^(applying your review|style update)/],
];

/** voiced: the version on screen has a recorded voiceover, which a revision places again on the new cut. */
export function jobProgress(job: JobRow, voiced = false): JobProgress {
  const text = job.progress ?? "";
  const at = MATCH.find(([, re]) => re.test(text))?.[0];
  const s = (id: string, label: string, show = true) => (show || at === id ? [{ id, label }] : []);
  const steps =
    job.kind === "plan" ? [
      ...s("read", "Read footage"), ...s("claude", "Claude plans"), ...s("render", "Render preview"), ...s("upload", "Upload"),
    ] : job.kind === "final" ? [
      ...s("render", "Render full quality"), ...s("check", "Quality check"),
      ...s("captions", "Caption files", voiced), ...s("post", "Post caption", job.wants_post != null),
    ] : [
      ...s("apply", "Apply your changes", job.wants_revise == null && job.wants_agent == null),
      ...s("read", "Read footage", job.wants_revise != null || job.wants_agent != null),
      ...s("agent", "Agent reviews and edits", job.wants_agent != null),
      ...s("claude", "Claude revises", job.wants_revise != null),
      ...s("voice", "Place voiceover", job.wants_vo != null || (job.wants_revise != null && voiced)),
      ...s("render", "Render preview"), ...s("upload", "Upload"),
    ];
  const m = text.match(/^rendering (shot|part) (\d+) of (\d+)/);
  return {
    steps,
    current: job.status === "queued" ? -1 : Math.max(0, steps.findIndex(x => x.id === at)),
    detail: text && text !== "starting" ? text[0].toUpperCase() + text.slice(1) : "Starting",
    render: m && +m[3] > 0 ? { unit: m[1] as "shot" | "part", n: +m[2], total: +m[3] } : null,
  };
}

/** Seconds of the timeline already rendered. Shot by shot when the counts match, else by proportion
 *  (a new version can have more or fewer shots than the one on screen). */
export function renderedSeconds(p: JobProgress, timeline: { start: number; end: number }[], total: number): number | null {
  const step = p.steps[p.current]?.id;
  if (p.render) {
    const done = p.render.n - 1;
    if (p.render.unit === "shot" && p.render.total === timeline.length) return done ? timeline[done - 1].end : 0;
    return (done / p.render.total) * total;
  }
  if (step !== "render") return null;
  return /^(rendering the preview|final render)/i.test(p.detail) ? 0 : total;   // joining, mixing, encoding: every shot is done
}
