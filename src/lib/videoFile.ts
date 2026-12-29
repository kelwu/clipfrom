export type VideoCheck =
  | { ok: true; durationFrames: number } // 0 = length unknown; the pipeline falls back to the transcript
  | { ok: false; reason: "unreadable" | "not_video" };

const FPS = 30;
const METADATA_TIMEOUT_MS = 10_000;

/** MP4/MOV files name a box at byte 4; WebM starts with the EBML marker. */
export function looksLikeVideo(head: Uint8Array): boolean {
  const box = String.fromCharCode(...head.slice(4, 8));
  if (["ftyp", "moov", "mdat", "wide", "free", "skip"].includes(box)) return true;
  return head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
}

function readDurationSeconds(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const vid = document.createElement("video");
    const url = URL.createObjectURL(file);
    const finish = (seconds: number | null) => {
      clearTimeout(timer);
      vid.onloadedmetadata = vid.onerror = null;
      vid.removeAttribute("src");
      URL.revokeObjectURL(url);
      resolve(seconds);
    };
    const timer = setTimeout(() => finish(null), METADATA_TIMEOUT_MS);
    vid.preload = "metadata";
    vid.onloadedmetadata = () => finish(Number.isFinite(vid.duration) ? vid.duration : null);
    vid.onerror = () => {
      console.warn("[upload] browser could not open the video:", vid.error?.code, vid.error?.message);
      finish(null);
    };
    vid.src = url;
  });
}

/**
 * Only turns away files we can't read or that aren't video. A browser that can't play the
 * file (HEVC, some phones) is not a reason to refuse it: the server doesn't use the browser.
 */
export async function checkVideoFile(file: File): Promise<VideoCheck> {
  let head: Uint8Array;
  try {
    head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  } catch (err) {
    console.warn("[upload] file could not be read:", err);
    return { ok: false, reason: "unreadable" };
  }
  if (!looksLikeVideo(head)) return { ok: false, reason: "not_video" };
  const seconds = await readDurationSeconds(file);
  return { ok: true, durationFrames: seconds ? Math.round(seconds * FPS) : 0 };
}
