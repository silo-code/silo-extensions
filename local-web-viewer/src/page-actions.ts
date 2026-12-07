/**
 * The page→panel action channel.
 *
 * An embedded page has no way to call back into Silo. The webview bridge
 * reports navigation, new-window requests and `exec` responses, and nothing
 * else — there is no `postMessage` path from the page up to the extension.
 * So a page asks for an action by opening a `silo:` URL in a new browsing
 * context (`<a target="_blank">` or `window.open`). The engine has no window
 * to hand out, so the request surfaces on `WebFrame.onNewWindow` instead,
 * which is where the panel intercepts it.
 *
 * The action is **page-authored**: the page is the thing that knows what a
 * card means, so it supplies the label and the prompt text. The viewer only
 * routes it. Nothing in here knows what a Jira ticket is, and adding a new
 * kind of action is a change to the page, not to this extension.
 *
 * Pure on purpose — the parsing and the profile choice are the parts worth
 * testing, and neither needs a mounted panel.
 */

import type { AgentProfileSummary, DockPanelRecord } from "@silo-code/sdk";

/** The scheme a page uses to address the viewer. Never registered with the
 *  OS — it only ever exists inside the frame, and is intercepted before it
 *  can reach a navigation. */
const ACTION_SCHEME = "silo:";

/**
 * Open a Chat panel with a prompt already typed into the composer.
 *
 * The prompt is **seeded, not sent**. A click lands you in a chat you can
 * read and edit before committing to it, so a misfire costs nothing — which
 * matters when the action was one button among several on a dense board.
 */
export interface ChatAction {
  readonly kind: "chat";
  /** Short name for what was clicked; seeds the chat tab's label. */
  readonly label: string;
  /** The composer's opening text. */
  readonly prompt: string;
  /**
   * Which Agent Profile to use, matched case-insensitively against the
   * profile's own label. Absent — or naming a profile the user doesn't have —
   * falls through to asking, which is the honest default: the page has no
   * business knowing what agents this machine is set up with.
   */
  readonly profile?: string;
  /**
   * Where the click happened, in the frame's own CSS pixels — the page's
   * `clientX`/`clientY`.
   *
   * The panel needs this because the click lands inside a cross-origin
   * iframe: the host document never sees the pointer enter it, so its
   * last-known cursor position is wherever the mouse was before, and a
   * cursor-positioned menu opens somewhere unrelated. The frame is the only
   * one who knows. Absent when the page doesn't send it.
   */
  readonly at?: { readonly x: number; readonly y: number };
}

/** Everything a page can ask the viewer to do. One member today; the union is
 *  the extension point. */
export type PageAction = ChatAction;

/**
 * True for any URL addressed to the viewer rather than to the web. Separate
 * from {@link parsePageAction} so the caller can tell "not for us, open it
 * externally" apart from "for us, but malformed" — the second deserves a
 * warning and the first does not.
 */
export function isActionUrl(url: string): boolean {
  try {
    return new URL(url).protocol === ACTION_SCHEME;
  } catch {
    return false;
  }
}

/**
 * Parse `silo://chat?label=…&prompt=…&profile=…` into an action, or `null`
 * when the URL is not a well-formed one.
 *
 * `silo://chat` is the only accepted spelling — the authority form, not
 * `silo:chat`. One canonical shape keeps the page contract unambiguous, and
 * the caller warns on anything else rather than failing silently.
 */
export function parsePageAction(url: string): PageAction | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== ACTION_SCHEME) return null;
  if (parsed.hostname !== "chat") return null;

  const prompt = parsed.searchParams.get("prompt")?.trim();
  if (!prompt) return null;

  const label = parsed.searchParams.get("label")?.trim();
  const profile = parsed.searchParams.get("profile")?.trim();
  const at = parsePoint(
    parsed.searchParams.get("x"),
    parsed.searchParams.get("y"),
  );

  return {
    kind: "chat",
    label: label || "Chat",
    prompt,
    ...(profile ? { profile } : {}),
    ...(at ? { at } : {}),
  };
}

/**
 * Both coordinates, or neither. A half-supplied point is worse than none —
 * it would place the menu confidently in the wrong spot, where falling back
 * to the frame puts it somewhere defensible.
 */
function parsePoint(
  rawX: string | null,
  rawY: string | null,
): { x: number; y: number } | undefined {
  if (rawX === null || rawY === null) return undefined;
  const x = Number(rawX);
  const y = Number(rawY);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  if (x < 0 || y < 0) return undefined;
  return { x, y };
}

/**
 * What to do about choosing an Agent Profile for a {@link ChatAction}.
 *
 * - `"none"` — the user has no Chat profile at all; tell them, don't guess.
 * - `"use"` — exactly one candidate, or the page's hint matched one. Go.
 * - `"ask"` — several to choose from. The page deliberately does not get to
 *   pick for the user, so this is the common case and not a fallback.
 */
export type ProfileChoice =
  | { readonly outcome: "none" }
  | { readonly outcome: "use"; readonly profile: AgentProfileSummary }
  | {
      readonly outcome: "ask";
      readonly candidates: readonly AgentProfileSummary[];
    };

/**
 * Narrow the user's profiles down to the ones that can render a transcript,
 * and decide whether there is still a choice left to make.
 *
 * Filtering on `interface === "chat"` is not cosmetic: a Terminal profile
 * runs a PTY and draws its own TUI, so opening one in a Chat panel cannot
 * work and offering it would be a dead end.
 */
export function chooseChatProfile(
  all: readonly AgentProfileSummary[],
  hint?: string,
): ProfileChoice {
  const candidates = all.filter((p) => p.interface === "chat");
  if (candidates.length === 0) return { outcome: "none" };

  if (hint) {
    const wanted = hint.toLowerCase();
    const matched = candidates.find((p) => p.label.toLowerCase() === wanted);
    // An unmatched hint falls through rather than failing: the page named a
    // profile this machine doesn't have, which is the page being wrong about
    // someone else's setup — not a reason to refuse the action.
    if (matched) return { outcome: "use", profile: matched };
  }

  if (candidates.length === 1) {
    return { outcome: "use", profile: candidates[0]! };
  }
  return { outcome: "ask", candidates };
}

/**
 * The one chat tab this viewer can send follow-up items into — the "board
 * chat".
 *
 * Why there is only one: the sole way to put text into an *already open*
 * panel is `ctx.layout.openPanel(kind, params, { singleton: true })`, which
 * shallow-merges params into the panel whose id equals the kind id. That id
 * is fixed, so exactly one chat tab per kind is addressable. Tabs opened
 * without `singleton` get a generated id the host never hands back, which
 * makes them unreachable afterwards — fine for a one-off conversation,
 * useless as a running thread.
 *
 * The menu names this chat's agent rather than saying "current chat", so
 * picking a different agent for a one-off later never leaves the user
 * guessing where a follow-up would land.
 */
export interface BoardChat {
  /** The live dock panel id — equal to the chat kind id, since it is the singleton. */
  readonly panelId: string;
  /** The profile it was opened on, when the panel recorded one. */
  readonly profileId?: string;
  /** The agent's own name, for the menu row. Falls back when it can't be resolved. */
  readonly agentLabel: string;
}

/**
 * Find the board chat among a workspace's recorded panels, or `null` when
 * this viewer has not opened one yet (or the user has since closed it).
 *
 * Matches on `panelId === chatKindId`, which is precisely what "the
 * singleton instance of this kind" means. Enumerating `Workspace.panels` and
 * reading `panelId` is the supported bridge from listing panels to acting on
 * one — the id is never composed by hand, because its format is host-owned.
 */
export function findBoardChat(
  panels: readonly DockPanelRecord[],
  chatKindId: string,
  profiles: readonly AgentProfileSummary[],
): BoardChat | null {
  const record = panels.find(
    (p) => p.kindId === chatKindId && p.panelId === chatKindId,
  );
  if (!record) return null;
  const profileId = (record.state as { profileId?: string } | undefined)
    ?.profileId;
  const label = profiles.find((p) => p.id === profileId)?.label;
  return {
    panelId: record.panelId,
    ...(profileId ? { profileId } : {}),
    // A profile the user has since deleted or renamed still has a live tab;
    // naming it "the open chat" beats naming an id nobody recognises.
    agentLabel: label ?? "the open chat",
  };
}

/** Where a chat action should land. */
export type ChatTarget =
  /** Start a conversation on this profile. */
  | { readonly kind: "new"; readonly profileId: string }
  /** Append to the board chat that is already running. */
  | { readonly kind: "reuse" };

/**
 * The rows the picker should offer, in order, for one click.
 *
 * Returns `null` when there is nothing to offer — no Chat profile exists, so
 * the caller tells the user rather than opening an empty menu.
 *
 * With a board chat open the picker is always shown, even when the user has
 * only one profile: the choice is no longer *which agent* but *this thread or
 * a new one*, and that question is real whatever the profile count.
 */
export function chatMenuRows(
  profiles: readonly AgentProfileSummary[],
  board: BoardChat | null,
  hint?: string,
): readonly { readonly label: string; readonly target: ChatTarget }[] | null {
  const choice = chooseChatProfile(profiles, hint);
  if (choice.outcome === "none") return null;

  const candidates =
    choice.outcome === "use" ? [choice.profile] : choice.candidates;

  // No thread to join: the existing behaviour, unchanged — one profile goes
  // straight through without a menu, several ask which.
  if (!board) {
    return candidates.map((p) => ({
      label: p.label,
      target: { kind: "new", profileId: p.id } as const,
    }));
  }

  return [
    { label: `Add to ${board.agentLabel}`, target: { kind: "reuse" } as const },
    ...candidates.map((p) => ({
      label: `New chat — ${p.label}`,
      target: { kind: "new", profileId: p.id } as const,
    })),
  ];
}
