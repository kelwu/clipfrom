import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { T } from "@/lib/tokens";
import { saveNotes } from "@/lib/studioApi";
import { CONTEXT_HINT, CONTEXT_MAX } from "@/lib/studioProject";

const sans = '"Geist", system-ui, sans-serif';

// "What's this video about?" on an existing project: the facts every plan and AI revision reads.
// `footer` renders under the box once the text is saved (e.g. a button to apply it to the current edit).
export default function AboutVideo({ projectId, notes, engine, onSaved, intro, footer }: {
  projectId: string; notes: string; engine?: string; onSaved: (notes: string) => void;
  intro: ReactNode; footer?: (saved: string) => ReactNode;
}) {
  const [text, setText] = useState(notes);
  const [saving, setSaving] = useState(false);
  const dirty = text.trim() !== notes.trim();
  useEffect(() => { if (!dirty) setText(notes); }, [notes]);   // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    setSaving(true);
    try { await saveNotes(projectId, text.trim()); onSaved(text.trim()); toast.success("Saved. The next plan or revision uses it."); }
    catch (e) { toast.error((e as Error).message); }
    finally { setSaving(false); }
  };

  return (
    <div style={{ fontFamily: sans }}>
      <label htmlFor="sr-about" style={{ display: "block", fontSize: 15, fontWeight: 500, color: T.ink, marginBottom: 4 }}>What's this video about?</label>
      <p style={{ margin: "0 0 10px", fontSize: 13, lineHeight: 1.5, color: T.inkMuted }}>{intro}</p>
      <textarea id="sr-about" rows={7} maxLength={CONTEXT_MAX} value={text} onChange={e => setText(e.target.value)}
        placeholder={CONTEXT_HINT[engine ?? "montage"] ?? CONTEXT_HINT.montage}
        style={{ width: "100%", boxSizing: "border-box", resize: "vertical", minHeight: 120, padding: "10px 12px", borderRadius: 9,
                 border: `1px solid ${T.borderSoft}`, background: T.bgDeep, color: T.ink, font: `14.5px/1.5 ${sans}` }} />
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 10, flexWrap: "wrap" }}>
        <button className="sr-btn" onClick={save} disabled={saving || !dirty}>{saving ? "Saving…" : "Save"}</button>
        {dirty && <span style={{ fontSize: 12.5, color: T.amber }}>Not saved yet</span>}
        <span style={{ marginLeft: "auto", fontSize: 12, color: T.inkDim }}>{text.length}/{CONTEXT_MAX}</span>
      </div>
      {!dirty && notes.trim() && footer?.(notes)}
    </div>
  );
}
