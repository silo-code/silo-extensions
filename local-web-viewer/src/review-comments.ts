import { clampUnit, type PinAnchor } from "./review-anchor";

/**
 * Review comments — point at something on the page, say what's wrong, send
 * the pile to a coding agent.
 *
 * Unlike the chat badges in `page-actions.ts`, nothing here needs the page's
 * cooperation. The viewer picks the element and the user writes the note, so
 * this works on any site the panel can load — which is the point: the page
 * you are reviewing is usually an app you are building, not one you have
 * taught to emit Silo actions.
 *
 * Pure on purpose. Building the prompt is the part worth testing, and it
 * needs no frame, no panel and no agent.
 */

/** One comment, pinned to the element it was made on. */
export interface ReviewComment {
  /** Stable id for list keys and deletion. Minted by the in-page runtime,
   *  which is the side that owns the pin it names. */
  readonly id: string;
  /** What the user typed. */
  readonly comment: string;
  /** Element plus a fraction across and down it — see `review-anchor.ts`.
   *  Kept rather than a bare selector so the pin can be put back on the
   *  page after a reload, at the right spot inside its element. */
  readonly anchor: PinAnchor;
  /** The element's own trimmed text, truncated by the bridge. May be empty. */
  readonly text: string;
  /** The page the comment was made on — comments outlive navigation. */
  readonly url: string;
  /** The frame's size when the comment was made, in CSS pixels. Layout
   *  complaints are meaningless without knowing how wide the page was. */
  readonly viewport: { readonly width: number; readonly height: number };
}

/**
 * A short, readable form of a selector breadcrumb for the rail.
 *
 * `pickElement` walks all the way to `<html>`, which is far too long for a
 * narrow list. The last two steps are what identify the element to a human;
 * the full selector still goes to the agent.
 */
export function shortSelector(selector: string): string {
  const parts = selector.split(">").map((s) => s.trim()).filter(Boolean);
  if (parts.length <= 2) return parts.join(" › ");
  return "… › " + parts.slice(-2).join(" › ");
}

/** Clip an element's text for a one-line preview. */
export function previewText(text: string, max = 60): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
}

/**
 * Where the review was taken — the workspace the viewer sits in.
 *
 * Deliberately not a panel or tab id. Nothing an agent can reach acts on
 * one: `DockPanelApi` exposes no id, and the Control API it could call
 * through the `silo` CLI offers only `status`, `ws list` and `agent run`.
 * An id would be a string the agent can read and never use. The folder is
 * the opposite — `localhost:9205` says nothing about which checkout serves
 * it, and that is exactly what an agent needs to find the source.
 */
export interface ReviewOrigin {
  /** The workspace's name, as the user sees it in Silo. */
  readonly workspace: string;
  /** Its primary folder — the checkout the page is almost certainly from. */
  readonly folder: string;
}

/**
 * Turn the accumulated comments into one prompt.
 *
 * Grouped by page, because a review session can wander across routes and an
 * agent fixing three things on one screen wants them together. Each entry
 * leads with the user's own words — that is the instruction; the selector and
 * text are the evidence that locates it in the source.
 *
 * Ends with a blank line so the composer leaves the caret below the context
 * and whatever the user adds reads as their closing instruction.
 */
export function commentsPrompt(
  comments: readonly ReviewComment[],
  origin?: ReviewOrigin,
): string {
  if (comments.length === 0) return "";

  const byUrl = new Map<string, ReviewComment[]>();
  for (const c of comments) {
    const list = byUrl.get(c.url);
    if (list) list.push(c);
    else byUrl.set(c.url, [c]);
  }

  const lines: string[] = [
    comments.length === 1
      ? "1 review comment from the page I'm looking at:"
      : `${comments.length} review comments from the page I'm looking at:`,
  ];

  if (origin) {
    lines.push(`Silo workspace: ${origin.workspace} — ${origin.folder}`);
  }

  for (const [url, group] of byUrl) {
    const v = group[0]!.viewport;
    lines.push("", `## ${url}`, `Viewport: ${v.width}×${v.height}`);
    group.forEach((c, i) => {
      lines.push("", `${i + 1}. ${c.comment}`);
      lines.push(`   Element: ${c.anchor.selector}`);
      if (c.text) lines.push(`   Text: "${previewText(c.text, 120)}"`);
    });
  }

  lines.push("", "");
  return lines.join("\n");
}

/** A tab label for the chat a review opens — short, and says what it is. */
export function reviewChatLabel(comments: readonly ReviewComment[]): string {
  return comments.length === 1 ? "1 comment" : `${comments.length} comments`;
}

/**
 * What the in-page runtime tells the panel. The page's only channel back is
 * a `silo:` URL (see `page-actions.ts`), so every event arrives as a query
 * string and has to be re-typed on arrival.
 */
export type ReviewMessage =
  /** A comment was written on a pin. */
  | {
      readonly kind: "add";
      readonly id: string;
      readonly text: string;
      readonly selector: string;
      readonly label: string;
      /** Fractions within the element, so the pin can be replaced later. */
      readonly x: number;
      readonly y: number;
    }
  /** A pin was abandoned or deleted in the page. */
  | { readonly kind: "remove"; readonly id: string }
  /** The pointer entered or left a pin — drives the rail's highlight. */
  | { readonly kind: "enter"; readonly id: string }
  | { readonly kind: "leave"; readonly id: string }
  /** Escape was pressed in the page; comment mode is off. */
  | { readonly kind: "disarm" };

/** True for a URL the review runtime posted, as opposed to a chat action. */
export function isReviewUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "silo:" && u.hostname === "review";
  } catch {
    return false;
  }
}

/**
 * Parse one runtime message, or `null` when it is malformed.
 *
 * Every arm needs an id except `disarm`, and `add` additionally needs text —
 * a comment with nothing in it is not a comment.
 */
export function parseReviewMessage(url: string): ReviewMessage | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "silo:" || parsed.hostname !== "review") return null;

  const kind = parsed.searchParams.get("kind");
  if (kind === "disarm") return { kind: "disarm" };

  const id = parsed.searchParams.get("id");
  if (!id) return null;

  if (kind === "remove") return { kind: "remove", id };
  if (kind === "enter") return { kind: "enter", id };
  if (kind === "leave") return { kind: "leave", id };
  if (kind === "add") {
    const text = parsed.searchParams.get("text")?.trim();
    if (!text) return null;
    return {
      kind: "add",
      id,
      text,
      selector: parsed.searchParams.get("selector") ?? "",
      label: parsed.searchParams.get("label") ?? "",
      x: clampUnit(Number(parsed.searchParams.get("x"))),
      y: clampUnit(Number(parsed.searchParams.get("y"))),
    };
  }
  return null;
}
