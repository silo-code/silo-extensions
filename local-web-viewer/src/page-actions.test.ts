import { describe, expect, it } from "vitest";
import type { AgentProfileSummary, DockPanelRecord } from "@silo-code/sdk";
import {
  chatMenuRows,
  chooseChatProfile,
  findBoardChat,
  isActionUrl,
  parsePageAction,
} from "./page-actions";

function profile(
  id: string,
  label: string,
  iface: "chat" | "terminal",
): AgentProfileSummary {
  return { id, label, isDefault: false, acceptsPrompt: true, interface: iface };
}

describe("isActionUrl", () => {
  it("claims silo: URLs and nothing else", () => {
    expect(isActionUrl("silo://chat?prompt=hi")).toBe(true);
    expect(isActionUrl("https://example.com")).toBe(false);
    expect(isActionUrl("mailto:a@b.c")).toBe(false);
  });

  it("is false for unparseable input rather than throwing", () => {
    expect(isActionUrl("not a url")).toBe(false);
    expect(isActionUrl("")).toBe(false);
  });
});

describe("parsePageAction", () => {
  it("reads label, prompt and profile", () => {
    const action = parsePageAction(
      "silo://chat?label=Deploy&prompt=Did%20it%20ship%3F&profile=Claude%20(work)",
    );
    expect(action).toEqual({
      kind: "chat",
      label: "Deploy",
      prompt: "Did it ship?",
      profile: "Claude (work)",
    });
  });

  it("survives the characters a real prompt contains", () => {
    // `#` would truncate the query as a fragment if the page forgot to
    // encode it; newlines and `&` are the other two that bite.
    const prompt = "Has hotfix #150025 shipped?\nCheck stage & prod.";
    const action = parsePageAction(
      `silo://chat?prompt=${encodeURIComponent(prompt)}`,
    );
    expect(action?.prompt).toBe(prompt);
  });

  it("falls back to a generic label, and omits an absent profile", () => {
    expect(parsePageAction("silo://chat?prompt=hi")).toEqual({
      kind: "chat",
      label: "Chat",
      prompt: "hi",
    });
  });

  it("reads the click point when the page sends one", () => {
    expect(parsePageAction("silo://chat?prompt=hi&x=412&y=168")?.at).toEqual({
      x: 412,
      y: 168,
    });
  });

  it("omits the point when either coordinate is missing or unusable", () => {
    // Half a point would place the menu confidently in the wrong spot;
    // omitting it lets the panel fall back to the frame.
    expect(parsePageAction("silo://chat?prompt=hi")?.at).toBeUndefined();
    expect(parsePageAction("silo://chat?prompt=hi&x=412")?.at).toBeUndefined();
    expect(
      parsePageAction("silo://chat?prompt=hi&x=abc&y=168")?.at,
    ).toBeUndefined();
    expect(
      parsePageAction("silo://chat?prompt=hi&x=-5&y=168")?.at,
    ).toBeUndefined();
  });

  it("keeps a 0,0 point — the top-left corner is a real position", () => {
    expect(parsePageAction("silo://chat?prompt=hi&x=0&y=0")?.at).toEqual({
      x: 0,
      y: 0,
    });
  });

  it("rejects a missing or blank prompt — there would be nothing to seed", () => {
    expect(parsePageAction("silo://chat?label=Deploy")).toBeNull();
    expect(parsePageAction("silo://chat?prompt=%20%20")).toBeNull();
  });

  it("rejects other schemes, other hosts, and the non-authority spelling", () => {
    expect(parsePageAction("https://chat?prompt=hi")).toBeNull();
    expect(parsePageAction("silo://terminal?prompt=hi")).toBeNull();
    expect(parsePageAction("silo:chat?prompt=hi")).toBeNull();
    expect(parsePageAction("garbage")).toBeNull();
  });
});

describe("chooseChatProfile", () => {
  const chatA = profile("a", "Claude (work)", "chat");
  const chatB = profile("b", "Codex", "chat");
  const term = profile("t", "Shell agent", "terminal");

  it("refuses when the user has no chat profile, ignoring terminal ones", () => {
    expect(chooseChatProfile([term])).toEqual({ outcome: "none" });
    expect(chooseChatProfile([])).toEqual({ outcome: "none" });
  });

  it("uses the only chat profile without asking", () => {
    expect(chooseChatProfile([chatA, term])).toEqual({
      outcome: "use",
      profile: chatA,
    });
  });

  it("asks when there is a genuine choice", () => {
    expect(chooseChatProfile([chatA, chatB, term])).toEqual({
      outcome: "ask",
      candidates: [chatA, chatB],
    });
  });

  it("honours a page's hint, case-insensitively", () => {
    expect(chooseChatProfile([chatA, chatB], "codex")).toEqual({
      outcome: "use",
      profile: chatB,
    });
  });

  it("asks anyway when the hint names a profile this machine lacks", () => {
    // The page guessed about someone else's setup. That is the page being
    // wrong, not a reason to refuse the action.
    expect(chooseChatProfile([chatA, chatB], "Gemini")).toEqual({
      outcome: "ask",
      candidates: [chatA, chatB],
    });
  });

  it("never offers a terminal profile, even when the hint names one", () => {
    expect(chooseChatProfile([chatA, term], "Shell agent")).toEqual({
      outcome: "use",
      profile: chatA,
    });
  });
});

function panel(
  panelId: string,
  kindId: string,
  state: Record<string, unknown> = {},
): DockPanelRecord {
  return {
    id: "rec-" + panelId,
    panelId,
    kindId,
    workspaceId: "ws1",
    state,
  } as DockPanelRecord;
}

const CHAT_KIND = "agents-chat-panel";

describe("findBoardChat", () => {
  const chatA = profile("a", "Claude Personal", "chat");

  it("finds the singleton chat and names its agent", () => {
    const panels = [panel(CHAT_KIND, CHAT_KIND, { profileId: "a" })];
    expect(findBoardChat(panels, CHAT_KIND, [chatA])).toEqual({
      panelId: CHAT_KIND,
      profileId: "a",
      agentLabel: "Claude Personal",
    });
  });

  it("ignores ordinary chat tabs — only the singleton is addressable", () => {
    // A tab opened without `singleton` gets a generated id the host never
    // hands back, so no params can ever be pushed into it.
    const panels = [panel(CHAT_KIND + ":uuid-1", CHAT_KIND, { profileId: "a" })];
    expect(findBoardChat(panels, CHAT_KIND, [chatA])).toBeNull();
  });

  it("ignores a singleton of some other kind", () => {
    expect(findBoardChat([panel("other", "other")], CHAT_KIND, [chatA])).toBeNull();
  });

  it("is null when nothing is open", () => {
    expect(findBoardChat([], CHAT_KIND, [chatA])).toBeNull();
  });

  it("falls back to a readable name when the profile is gone", () => {
    // The tab outlives a profile the user deleted; naming a raw id would be
    // worse than saying nothing useful.
    const panels = [panel(CHAT_KIND, CHAT_KIND, { profileId: "deleted" })];
    expect(findBoardChat(panels, CHAT_KIND, [chatA])?.agentLabel).toBe(
      "the open chat",
    );
    const noState = [panel(CHAT_KIND, CHAT_KIND)];
    expect(findBoardChat(noState, CHAT_KIND, [chatA])?.agentLabel).toBe(
      "the open chat",
    );
  });
});

describe("chatMenuRows", () => {
  const chatA = profile("a", "Claude Personal", "chat");
  const chatB = profile("b", "Codex CLI", "chat");
  const term = profile("t", "Shell agent", "terminal");
  const board = {
    panelId: CHAT_KIND,
    profileId: "a",
    agentLabel: "Claude Personal",
  } as const;

  it("is null with no chat profile at all", () => {
    expect(chatMenuRows([term], null)).toBeNull();
    expect(chatMenuRows([], board)).toBeNull();
  });

  it("offers just the agents when no thread is open", () => {
    expect(chatMenuRows([chatA, chatB, term], null)).toEqual([
      { label: "Claude Personal", target: { kind: "new", profileId: "a" } },
      { label: "Codex CLI", target: { kind: "new", profileId: "b" } },
    ]);
  });

  it("collapses to a single row when there is one profile and no thread", () => {
    // The caller takes this path without showing a menu at all.
    expect(chatMenuRows([chatA, term], null)).toEqual([
      { label: "Claude Personal", target: { kind: "new", profileId: "a" } },
    ]);
  });

  it("puts a named reuse row first once a thread is open", () => {
    // Named, not "current chat": after opening a one-off on another agent,
    // an unnamed row would leave you guessing where a follow-up lands.
    expect(chatMenuRows([chatA, chatB], board)).toEqual([
      { label: "Add to Claude Personal", target: { kind: "reuse" } },
      { label: "New chat — Claude Personal", target: { kind: "new", profileId: "a" } },
      { label: "New chat — Codex CLI", target: { kind: "new", profileId: "b" } },
    ]);
  });

  it("still asks with one profile once a thread is open", () => {
    // The question is no longer which agent but this thread or a new one,
    // and that is real whatever the profile count.
    const rows = chatMenuRows([chatA], board);
    expect(rows).toHaveLength(2);
    expect(rows![0].target).toEqual({ kind: "reuse" });
  });

  it("honours a page's agent hint for the new-chat rows", () => {
    expect(chatMenuRows([chatA, chatB], null, "codex cli")).toEqual([
      { label: "Codex CLI", target: { kind: "new", profileId: "b" } },
    ]);
  });
});
