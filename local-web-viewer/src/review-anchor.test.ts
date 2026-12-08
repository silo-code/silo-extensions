import { describe, expect, it } from "vitest";
import { clampUnit, fractionWithin, pointFromAnchor } from "./review-anchor";

const rect = { left: 100, top: 50, width: 200, height: 100 };

describe("clampUnit", () => {
  it("passes a fraction through and clamps the ends", () => {
    expect(clampUnit(0.4)).toBe(0.4);
    expect(clampUnit(-2)).toBe(0);
    expect(clampUnit(5)).toBe(1);
  });

  it("treats nonsense as 0 — a pin must always be placeable", () => {
    expect(clampUnit(NaN)).toBe(0);
    expect(clampUnit(Infinity)).toBe(0);
  });
});

describe("fractionWithin", () => {
  it("measures a click as a fraction of the element", () => {
    expect(fractionWithin(rect, 180, 75)).toEqual({ x: 0.4, y: 0.25 });
  });

  it("clamps a click outside the element to its edge", () => {
    expect(fractionWithin(rect, 0, 0)).toEqual({ x: 0, y: 0 });
    expect(fractionWithin(rect, 999, 999)).toEqual({ x: 1, y: 1 });
  });

  it("pins a zero-sized element to its top-left instead of dividing by zero", () => {
    const flat = { left: 10, top: 10, width: 0, height: 0 };
    expect(fractionWithin(flat, 10, 10)).toEqual({ x: 0, y: 0 });
  });
});

describe("pointFromAnchor", () => {
  it("is the inverse of fractionWithin — this is what survives a reflow", () => {
    const f = fractionWithin(rect, 180, 75);
    expect(pointFromAnchor(rect, f)).toEqual({ x: 180, y: 75 });
  });

  it("follows the element when the page reflows to a different width", () => {
    // Same fractions, element now narrower and further down: the pin moves
    // with its element rather than staying at the old page coordinates.
    const f = fractionWithin(rect, 180, 75); // 0.4 / 0.25
    const reflowed = { left: 0, top: 300, width: 100, height: 40 };
    expect(pointFromAnchor(reflowed, f)).toEqual({ x: 40, y: 310 });
  });
});
