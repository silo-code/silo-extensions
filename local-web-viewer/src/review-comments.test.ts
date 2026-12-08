import { describe, expect, it } from "vitest";
import {
  commentsPrompt,
  isReviewUrl,
  parseReviewMessage,
  previewText,
  reviewChatLabel,
  shortSelector,
  type ReviewComment,
} from "./review-comments";

function comment(over: Partial<ReviewComment> = {}): ReviewComment {
  return {
    id: "c1",
    comment: "Move this above the fold",
    anchor: { selector: "html > body > div.app > main > h2.title", x: 0.4, y: 0.6 },
    text: "Quarterly revenue",
    url: "http://localhost:3000/dashboard",
    viewport: { width: 1280, height: 800 },
    ...over,
  };
}

describe("shortSelector", () => {
  it("keeps the last two steps, which are what identify the element", () => {
    expect(shortSelector("html > body > div.app > main > h2.title")).toBe(
      "… › main › h2.title",
    );
  });

  it("leaves a short breadcrumb whole", () => {
    expect(shortSelector("body > h1")).toBe("body › h1");
    expect(shortSelector("h1")).toBe("h1");
  });
});

describe("previewText", () => {
  it("flattens whitespace so a wrapped element reads as one line", () => {
    expect(previewText("  one\n  two   three ")).toBe("one two three");
  });

  it("truncates with an ellipsis", () => {
    expect(previewText("abcdefghij", 5)).toBe("abcd…");
  });

  it("leaves text at the limit alone", () => {
    expect(previewText("abcde", 5)).toBe("abcde");
  });
});

describe("commentsPrompt", () => {
  it("is empty with no comments — there is nothing to send", () => {
    expect(commentsPrompt([])).toBe("");
  });

  it("leads with the user's words and follows with the evidence", () => {
    const out = commentsPrompt([comment()]);
    expect(out).toContain("1 review comment from the page I'm looking at:");
    expect(out).toContain("## http://localhost:3000/dashboard");
    expect(out).toContain("Viewport: 1280×800");
    expect(out).toContain("1. Move this above the fold");
    expect(out).toContain(
      "   Element: html > body > div.app > main > h2.title",
    );
    expect(out).toContain('   Text: "Quarterly revenue"');
  });

  it("omits the text line for an element that has none", () => {
    expect(commentsPrompt([comment({ text: "" })])).not.toContain("Text:");
  });

  it("groups by page and restarts numbering per page", () => {
    // A review wanders across routes; an agent fixing one screen wants that
    // screen's notes together.
    const out = commentsPrompt([
      comment({ id: "a", comment: "First on A" }),
      comment({
        id: "b",
        comment: "Only on B",
        url: "http://localhost:3000/settings",
      }),
      comment({ id: "c", comment: "Second on A" }),
    ]);
    expect(out.indexOf("## http://localhost:3000/dashboard")).toBeLessThan(
      out.indexOf("## http://localhost:3000/settings"),
    );
    expect(out).toContain("1. First on A");
    expect(out).toContain("2. Second on A");
    expect(out).toContain("1. Only on B");
    expect(out).toContain("3 review comments");
  });

  it("names the workspace and folder when given an origin", () => {
    // The point is the folder: an agent handed localhost:3000 cannot tell
    // which checkout serves it.
    const out = commentsPrompt([comment()], {
      workspace: "xerro-edit",
      folder: "/Users/dweaver/Projects/ai/xerro-agent/projects/xerro-edit",
    });
    expect(out).toContain(
      "Silo workspace: xerro-edit — /Users/dweaver/Projects/ai/xerro-agent/projects/xerro-edit",
    );
  });

  it("omits the workspace line when there is no origin", () => {
    expect(commentsPrompt([comment()])).not.toContain("Silo workspace");
  });

  it("ends with a blank line so the caret lands below the context", () => {
    expect(commentsPrompt([comment()]).endsWith("\n\n")).toBe(true);
  });
});

describe("reviewChatLabel", () => {
  it("counts, and gets the singular right", () => {
    expect(reviewChatLabel([comment()])).toBe("1 comment");
    expect(reviewChatLabel([comment(), comment({ id: "c2" })])).toBe(
      "2 comments",
    );
  });
});

describe("parseReviewMessage", () => {
  const base = "silo://review?id=p1";

  it("reads an add with its anchor fractions", () => {
    expect(
      parseReviewMessage(
        `${base}&kind=add&text=Move%20this&selector=main%20%3E%20h2&x=0.4&y=0.6&label=Title`,
      ),
    ).toEqual({
      kind: "add",
      id: "p1",
      text: "Move this",
      selector: "main > h2",
      label: "Title",
      x: 0.4,
      y: 0.6,
    });
  });

  it("clamps fractions that arrive out of range or unparseable", () => {
    // The page computes these; a reflow mid-click shouldn't strand a pin
    // outside its own element.
    const m = parseReviewMessage(`${base}&kind=add&text=hi&x=3&y=nope`);
    expect(m).toMatchObject({ x: 1, y: 0 });
  });

  it("reads the pointer and removal events", () => {
    expect(parseReviewMessage(`${base}&kind=enter`)).toEqual({
      kind: "enter",
      id: "p1",
    });
    expect(parseReviewMessage(`${base}&kind=leave`)).toEqual({
      kind: "leave",
      id: "p1",
    });
    expect(parseReviewMessage(`${base}&kind=remove`)).toEqual({
      kind: "remove",
      id: "p1",
    });
  });

  it("reads disarm, which carries no pin", () => {
    expect(parseReviewMessage("silo://review?kind=disarm")).toEqual({
      kind: "disarm",
    });
  });

  it("rejects an add with no text — that is an abandoned pin, not a comment", () => {
    expect(parseReviewMessage(`${base}&kind=add&text=%20%20`)).toBeNull();
    expect(parseReviewMessage(`${base}&kind=add`)).toBeNull();
  });

  it("rejects a missing id, an unknown kind, and other schemes", () => {
    expect(parseReviewMessage("silo://review?kind=enter")).toBeNull();
    expect(parseReviewMessage(`${base}&kind=wat`)).toBeNull();
    expect(parseReviewMessage("silo://chat?id=p1&kind=enter")).toBeNull();
    expect(parseReviewMessage("https://review?id=p1&kind=enter")).toBeNull();
    expect(parseReviewMessage("garbage")).toBeNull();
  });
});

describe("isReviewUrl", () => {
  it("separates review traffic from chat actions", () => {
    expect(isReviewUrl("silo://review?kind=disarm")).toBe(true);
    expect(isReviewUrl("silo://chat?prompt=hi")).toBe(false);
    expect(isReviewUrl("https://example.com")).toBe(false);
    expect(isReviewUrl("nonsense")).toBe(false);
  });
});
