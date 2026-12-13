/**
 * Operator-side cursor hiding for the remote-desktop viewer.
 *
 * This hides ONLY the operator's own mouse cursor while it is over the remote screen
 * inside the Client Connect viewer, in the operator's own browser. It is purely
 * cosmetic: nothing is sent to the remote agent, and the remote computer's own cursor
 * (which is painted into the video stream) is never touched.
 *
 * The viewer is a cross-origin iframe (the dashboard and MeshCentral are served from
 * different hosts), so the parent page's CSS cannot reach inside it. Instead the
 * dashboard posts a message into the iframe, and MeshCentral's custom.js/custom.css
 * (which run inside the sharing page) toggle `cursor: none` on the desktop canvas.
 */

export const CURSOR_PREF_KEY = "cc.viewer.hideCursor";

export interface CursorMessage {
  source: "client-connect";
  type: "cursor";
  hide: boolean;
}

/** The message the dashboard posts into the viewer iframe. */
export function cursorMessage(hide: boolean): CursorMessage {
  return { source: "client-connect", type: "cursor", hide };
}

/** The origin to post the cursor message to: the MeshCentral host serving the viewer. */
export function meshOrigin(sessionUrl: string): string {
  return new URL(sessionUrl).origin;
}

/** Minimal shape of window.localStorage, so the preference helpers stay testable. */
export interface PrefStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Reads the saved preference. Defaults to false, and never throws (storage can be blocked). */
export function loadCursorPref(store: PrefStore | null | undefined): boolean {
  try { return store?.getItem(CURSOR_PREF_KEY) === "1"; } catch { return false; }
}

/** Saves the preference. Never throws. */
export function saveCursorPref(store: PrefStore | null | undefined, value: boolean): void {
  try { store?.setItem(CURSOR_PREF_KEY, value ? "1" : "0"); } catch { /* storage blocked: ignore */ }
}

/**
 * Whether the cursor should actually be hidden right now. It is hidden only when the
 * operator has turned it on AND the viewer has focus, so leaving or blurring the viewer
 * always brings the normal cursor back.
 */
export function effectiveHide(pref: boolean, focused: boolean): boolean {
  return pref && focused;
}

/** A message arriving at the viewer, reduced to what the accept rule needs. */
export interface IncomingMessage {
  /** The viewer is actually embedded (window.parent !== window). */
  framed: boolean;
  /** The sender is this viewer's embedding parent (event.source === window.parent). */
  fromParent: boolean;
  /** The browser-stamped sender origin (event.origin). Opaque senders give "null". */
  origin: string | null | undefined;
  data: unknown;
}

/**
 * The exact rule the viewer (meshcentral/web/custom.js) uses to decide whether to act on
 * a cursor message. Strict on both source and origin: it must come from the embedding
 * parent, from a real http(s) origin (never an opaque "null" origin), and carry our
 * own well-formed payload. Kept here so the rule is unit-tested; custom.js mirrors it.
 */
export function acceptCursorMessage(m: IncomingMessage): boolean {
  if (!m.framed || !m.fromParent) return false;
  if (typeof m.origin !== "string" || !/^https?:\/\/[^/]+$/.test(m.origin)) return false;
  const d = m.data as Partial<CursorMessage> | null | undefined;
  return !!d && d.source === "client-connect" && d.type === "cursor" && typeof d.hide === "boolean";
}
