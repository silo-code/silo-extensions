/**
 * Anchoring a review pin to the page.
 *
 * A pin is an element plus a fraction across and down it — never raw page
 * coordinates. Raw x/y drift the moment the page reflows at a different
 * width, while "40% across the hero, 60% down it" stays on the hero at any
 * width. Borrowed from Scribe's proof runtime, which solved this same
 * problem for design proofs.
 *
 * Pure so the maths is testable without a page. The code that *uses* these
 * shapes runs inside the frame (see `review-runtime.ts`) where no test can
 * reach it, which is exactly why the parts that can live out here do.
 */

/** Where a pin hangs: an element, and where inside it. */
export interface PinAnchor {
  /** A selector that finds the element again on the same page. */
  readonly selector: string;
  /** Fraction across the element, 0–1. */
  readonly x: number;
  /** Fraction down the element, 0–1. */
  readonly y: number;
}

/** Clamp to 0–1, treating nonsense as 0 — a pin must always be placeable. */
export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/**
 * Where a pin sits inside its element, from a click at viewport
 * (`clientX`, `clientY`) over an element occupying `rect`.
 *
 * A zero-sized element (a collapsed wrapper, an inline element mid-reflow)
 * pins to its top-left rather than dividing by zero.
 */
export function fractionWithin(
  rect: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  return {
    x: clampUnit(rect.width > 0 ? (clientX - rect.left) / rect.width : 0),
    y: clampUnit(rect.height > 0 ? (clientY - rect.top) / rect.height : 0),
  };
}

/**
 * Put a pin back on the page: the viewport point an anchor resolves to,
 * given where its element currently is.
 *
 * The inverse of {@link fractionWithin}, and the reason a pin survives the
 * page being resized — the element moves, the fractions don't.
 */
export function pointFromAnchor(
  rect: { left: number; top: number; width: number; height: number },
  anchor: Pick<PinAnchor, "x" | "y">,
): { x: number; y: number } {
  return {
    x: rect.left + rect.width * clampUnit(anchor.x),
    y: rect.top + rect.height * clampUnit(anchor.y),
  };
}
