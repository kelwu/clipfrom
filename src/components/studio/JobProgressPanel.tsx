import { useEffect, useState } from "react";
import { T } from "@/lib/tokens";
import type { JobRow } from "@/lib/studioApi";
import { fmtLen } from "@/lib/studioProject";
import { jobProgress } from "@/lib/studioProgress";

const mono = '"Geist Mono", "Fira Mono", monospace';
const sans = '"Geist", system-ui, sans-serif';

/** The steps of the PC's current job, with the running one highlighted. No made-up percentages: only the render
 *  step has a real count, so only it gets a bar. `claudeSeconds` is the longest earlier planning run for this style. */
export default function JobProgressPanel({ job, voiced, pcOnline, waitingText, claudeSeconds, bar, busy, onCancel }: {
  job: JobRow; voiced?: boolean; pcOnline: boolean; waitingText?: string; claudeSeconds?: number | null; bar?: boolean;
  busy: boolean; onCancel: () => void;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const p = jobProgress(job, voiced);
  const queued = p.current < 0;
  const step = p.steps[p.current]?.id;
  const elapsed = job.claimed_at && !queued ? Math.max(0, (now - Date.parse(job.claimed_at)) / 1000) : null;
  const detail = queued
    ? waitingText ?? (pcOnline ? "Your PC picks this up in a moment" : "Waiting for your PC to come online")
    : p.detail;

  return (
    <div style={{ fontFamily: sans }}>
      <style>{`
        @keyframes jp-pulse { 50% { opacity: 0.35; } }
        .jp-now { animation: jp-pulse 1.6s ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) { .jp-now { animation: none; } }
      `}</style>
      <div style={{ display: "flex", alignItems: "center", gap: "8px 20px", flexWrap: "wrap" }}>
        <ol aria-label="Steps" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: "6px 18px" }}>
          {p.steps.map((s, i) => {
            const done = i < p.current, cur = i === p.current;
            return (
              <li key={s.id} aria-current={cur ? "step" : undefined} style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 13.5, fontWeight: cur ? 600 : 400, color: cur ? T.ink : done ? T.inkMuted : T.inkDim }}>
                <span aria-hidden="true" className={cur ? "jp-now" : undefined} style={{
                  width: 9, height: 9, borderRadius: 99, flexShrink: 0, boxSizing: "border-box",
                  background: done ? T.green : cur ? T.accent : "transparent", border: done || cur ? "none" : `1.5px solid ${T.inkDim}`,
                }} />
                {s.label}
              </li>
            );
          })}
        </ol>
        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 12 }}>
          {elapsed !== null && <span style={{ fontFamily: mono, fontSize: 13, color: T.inkMuted }} title="Time since your PC started this job">{fmtLen(Math.floor(elapsed))}</span>}
          <button className="sr-btn" onClick={onCancel} disabled={busy}>Cancel</button>
        </div>
      </div>
      <p role="status" aria-live="polite" style={{ margin: "6px 0 0", fontSize: 13, lineHeight: 1.5, color: queued && !pcOnline ? T.amber : T.inkMuted, overflowWrap: "anywhere" }}>
        {detail}
        {(step === "claude" || step === "agent") && claudeSeconds ? ` · the longest run so far in this style took about ${Math.max(1, Math.round(claudeSeconds / 60))} min` : ""}
      </p>
      {bar && p.render && (
        <div role="progressbar" aria-label="Rendering" aria-valuemin={0} aria-valuemax={p.render.total} aria-valuenow={p.render.n - 1}
          style={{ display: "flex", gap: 2, height: 8, marginTop: 10 }}>
          {Array.from({ length: p.render.total }, (_, i) => (
            <span key={i} className={i === p.render!.n - 1 ? "jp-now" : undefined} style={{ flex: 1, borderRadius: 2, background: i < p.render!.n ? T.accent : T.surfaceLifted }} />
          ))}
        </div>
      )}
    </div>
  );
}
