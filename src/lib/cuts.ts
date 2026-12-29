// Which parts of an uploaded video to keep once fillers and long pauses are cut.
// Same file in both repos (clipfrom: src/lib/cuts.ts, clipfrom-remotion: render-endpoint/cuts.ts)
// so the live preview matches the render. Change them together.

export interface CutWord { startFrame: number; endFrame: number; type: string; is_filler?: boolean }
export interface KeepRange { source_start_frame: number; source_end_frame: number }
export interface CutOptions {
  removeFillers: boolean;
  fillerOverrides?: Iterable<number>; // word positions the user chose to keep
  trimPauses: boolean;
}

const FILLER_BUFFER = 4;  // ~130ms cut either side of a filler
const LONG_PAUSE = 23;    // ~0.75s: shorter gaps are normal breathing and stay
const PAUSE_PAD = 6;      // 0.2s kept either side, so a trimmed pause still breathes for 0.4s
const TAIL_PAD = 15;      // 0.5s after the last word

export function buildKeepSegments(words: CutWord[], totalFrames: number, opts: CutOptions): KeepRange[] {
  const full = [{ source_start_frame: 0, source_end_frame: totalFrames }];
  const overrides = new Set(opts.fillerOverrides ?? []);
  const spoken = words.filter(w => w.type === "word");
  const isCut = (w: CutWord, i: number) => opts.removeFillers && !!w.is_filler && !overrides.has(i);
  const kept = spoken.filter((w, i) => !isCut(w, i));

  const cuts = spoken
    .filter(isCut)
    .map(w => ({ start: w.startFrame - FILLER_BUFFER, end: w.endFrame + FILLER_BUFFER }));

  if (opts.trimPauses && kept.length > 0) {
    // Measured between the words that stay, so "word … um … word" closes up as one pause
    let spokenUntil = kept[0].endFrame;
    if (kept[0].startFrame >= LONG_PAUSE) cuts.push({ start: 0, end: kept[0].startFrame - PAUSE_PAD });
    for (const w of kept.slice(1)) {
      if (w.startFrame - spokenUntil >= LONG_PAUSE) {
        cuts.push({ start: spokenUntil + PAUSE_PAD, end: w.startFrame - PAUSE_PAD });
      }
      spokenUntil = Math.max(spokenUntil, w.endFrame);
    }
    if (totalFrames - spokenUntil >= LONG_PAUSE) cuts.push({ start: spokenUntil + TAIL_PAD, end: totalFrames });
  }
  if (cuts.length === 0) return full;

  const keeps: KeepRange[] = [];
  let cursor = 0;
  for (const cut of cuts.sort((a, b) => a.start - b.start)) {
    const start = Math.min(totalFrames, Math.max(0, cut.start));
    if (start > cursor) keeps.push({ source_start_frame: cursor, source_end_frame: start });
    cursor = Math.max(cursor, Math.min(totalFrames, cut.end));
  }
  if (cursor < totalFrames) keeps.push({ source_start_frame: cursor, source_end_frame: totalFrames });
  return keeps.length > 0 ? keeps : full;
}

export function keptFrames(segments: KeepRange[]): number {
  return segments.reduce((sum, s) => sum + (s.source_end_frame - s.source_start_frame), 0);
}

/**
 * Cutaways are spaced on the uncut video; cutting a pause between two can make them collide.
 * Shortens each to end before the next one (and before the video ends), dropping any left too short.
 */
export function fitCutaways<T extends { from: number; durationInFrames: number }>(
  cutaways: T[], outputFrames: number, gap = 15, minFrames = 45,
): T[] {
  const sorted = [...cutaways].sort((a, b) => a.from - b.from);
  return sorted
    .map((c, i) => {
      const limit = i + 1 < sorted.length ? sorted[i + 1].from - gap : outputFrames;
      return { ...c, durationInFrames: Math.min(c.durationInFrames, limit - c.from) };
    })
    .filter(c => c.durationInFrames >= minFrames);
}
