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
  /** Stable id for list keys and deletion. */
  readonly id: string;
  /** What the user typed. */
  readonly comment: string;
  /** CSS selector breadcrumb from `pickElement`, e.g. `div.card > h2`. */
  readonly selector: string;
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
export function commentsPrompt(comments: readonly ReviewComment[]): string {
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

  for (const [url, group] of byUrl) {
    const v = group[0]!.viewport;
    lines.push("", `## ${url}`, `Viewport: ${v.width}×${v.height}`);
    group.forEach((c, i) => {
      lines.push("", `${i + 1}. ${c.comment}`);
      lines.push(`   Element: ${c.selector}`);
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
