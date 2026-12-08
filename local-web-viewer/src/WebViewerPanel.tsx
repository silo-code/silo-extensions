import { useEffect, useRef, useState } from "react";
import type { DockPanelProps, ExtensionContext, WebFrame } from "@silo-code/sdk";
import { Tooltip } from "@silo-code/sdk";
import {
  ArrowClockwise,
  ArrowLeft,
  ArrowRight,
  ArrowSquareOut,
  Camera,
  ChatCircleDots,
  Cursor,
  Check,
  Copy,
  PaperPlaneTilt,
  ProhibitInset,
  Trash,
  WifiX,
} from "@phosphor-icons/react";
import { normalizeUrl, tabTitleFromUrl, isLocalUrl, parseTitleFromHtml } from "./local-web-viewer-model";
import { AnnotationModal } from "./AnnotationModal";
import {
  chatMenuRows,
  findBoardChat,
  isActionUrl,
  parsePageAction,
  type ChatAction,
  type ChatTarget,
} from "./page-actions";
import {
  commentsPrompt,
  parseReviewMessage,
  type ReviewOrigin,
  reviewChatLabel,
  type ReviewComment,
  type ReviewMessage,
} from "./review-comments";
import { RUNTIME_GLOBAL, reviewRuntimeSource } from "./review-runtime";

interface LocalWebViewerParams {
  /** Full navigation stack, oldest first. Source of truth for back/forward — see HistoryState. */
  history?: string[];
  /** Current position within `history`. */
  historyIndex?: number;
  /** @deprecated Pre-history-stack persisted shape; still read as a fallback for panels saved before this field existed. */
  url?: string;
  title?: string;
  /** Review comments not yet sent to an agent. Persisted so a workspace
   *  switch or a restart doesn't silently bin a review in progress. */
  comments?: ReviewComment[];
}

interface Props extends DockPanelProps<LocalWebViewerParams> {
  ctx: ExtensionContext;
}

interface Marquee {
  startX: number;
  startY: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

// The browser DOM has no canGoBack/canGoForward query, and a freshly (re)created
// iframe — after a workspace switch or app restart — has no real session
// history to fall back on anyway. So this is the source of truth for both
// button-enabled state and navigation, persisted verbatim via updateParameters;
// `frame.back()`/`forward()` (real iframe session history) are unused here.
interface HistoryState {
  entries: string[];
  index: number;
}

function initialHistoryState(params: LocalWebViewerParams | undefined): HistoryState {
  if (params?.history && params.history.length > 0) {
    const index = params.historyIndex ?? params.history.length - 1;
    return { entries: params.history, index: Math.min(Math.max(index, 0), params.history.length - 1) };
  }
  if (params?.url) return { entries: [params.url], index: 0 };
  return { entries: [], index: -1 };
}

/**
 * The dock panel kind that renders a Chat session.
 *
 * Hardcoded, and it shouldn't have to be. The host resolves this properly —
 * a kind claims the job by declaring `DockPanelKind.chatProfileHost`, and
 * `resolveChatProfileHost()` finds it — but that resolution is internal to
 * the extension host, so an extension outside the bundle has no way to ask
 * "which panel opens a Chat profile?" and must name one. If the user
 * disables this panel in favour of another Chat panel, the action below
 * stops working with no good diagnostic.
 *
 * This is the **dock panel kind** id, which is not the extension id — the
 * extension is `silo.agents-chat-panel`, the kind it registers is plain
 * `agents-chat-panel`. Getting that wrong is silent: `ctx.layout.openPanel`
 * hands the id straight to the dock as a component name without checking
 * that any kind claims it, so a wrong value opens a dead tab (or nothing)
 * rather than throwing. Guessing from the extension id is the obvious
 * mistake and there is nothing to catch it.
 *
 * The fix belongs in the SDK, not here: a `ctx.agents.profiles.openChat()`
 * that resolves the host and seeds the composer would make this constant —
 * and the `draft` param below — unnecessary. See Silo RFC 0069.
 */
const CHAT_PANEL_KIND = "agents-chat-panel";

/**
 * Open a Chat panel for a page-authored action: pick the profile (asking
 * when there is a real choice), then open a tab with the prompt already in
 * the composer.
 *
 * `draft` is the Chat panel's own param for an unsent composer draft — it
 * exists so a restart doesn't lose your typing, and seeding it from outside
 * is leaning on another extension's internals. It works, and it is the whole
 * reason this prototype can exist without an SDK change, but it is coupling
 * worth paying off (see {@link CHAT_PANEL_KIND}).
 */
/**
 * Where to open the profile menu, as `showMenu` position options.
 *
 * Prefers the in-frame click point translated into the host viewport. With
 * no point (an older page, or one that doesn't send coordinates) it falls
 * back to anchoring the frame — imprecise, but on screen and predictable,
 * which beats the host's stale cursor.
 */
function menuOrigin(
  frame: HTMLIFrameElement | null,
  at: ChatAction["at"],
): { at: { x: number; y: number } } | { anchor: HTMLElement | null } {
  if (!frame || !at) return { anchor: frame };
  const rect = frame.getBoundingClientRect();
  return { at: { x: rect.left + at.x, y: rect.top + at.y } };
}

async function runChatAction(
  ctx: ExtensionContext,
  action: ChatAction,
  /** This panel's own workspace — never "whichever is active". A background
   *  viewer's badge must resolve the board chat in the workspace it lives in. */
  workspaceId: string,
  /** The frame the click came from — the origin for the profile menu. See
   *  {@link ChatAction.at} for why the host can't work this out itself. */
  frame: HTMLIFrameElement | null,
): Promise<void> {
  const profiles = ctx.agents.profiles.list();
  const panels =
    ctx.workspaces.getState().all.find((w) => w.id === workspaceId)?.panels ??
    [];
  const board = findBoardChat(panels, CHAT_PANEL_KIND, profiles);
  const rows = chatMenuRows(profiles, board, action.profile);

  if (!rows) {
    ctx.ui.notify(
      "warn",
      "No Chat agent profile is set up — add one under Settings → Agents.",
    );
    return;
  }

  let target: ChatTarget | undefined;
  if (rows.length === 1 && rows[0]!.target.kind === "new") {
    // One profile and no thread to join — nothing to ask about.
    target = rows[0]!.target;
  } else {
    // `showMenu` resolves when the menu closes, not with a selection, so the
    // pick is captured by the rows' own `run` handlers. Safe ordering: the
    // host closes the menu and *then* calls `run` synchronously, while this
    // `await` resumes a microtask later — so `target` is already set.
    await ctx.ui.showMenu({
      items: rows.map((r) => ({
        label: r.label,
        run: () => {
          target = r.target;
        },
      })),
      // Frame coordinates are relative to the embedded document; the menu
      // lives in the host's viewport, so shift by where the frame sits.
      // Anchoring to the frame instead would hang the menu off a box the
      // size of the whole panel, which is how this first shipped — the menu
      // opened in the bottom corner, nowhere near the button.
      ...menuOrigin(frame, action.at),
    });
    if (!target) return; // dismissed
  }

  if (target.kind === "reuse") {
    // Params are shallow-merged into the open singleton; the Chat panel
    // appends an incoming draft below whatever the composer already holds
    // rather than replacing it. Deliberately no `profileId` or `title`:
    // re-asserting them on a live tab would be inert at best and is not
    // this action's business — it is adding to a conversation, not
    // reconfiguring one.
    ctx.layout.openPanel(
      CHAT_PANEL_KIND,
      { draft: action.prompt },
      { singleton: true },
    );
    return;
  }

  // No `cwd`: the Chat panel falls back to the workspace's primary folder,
  // which is the right answer here. The page has no opinion about which root
  // of a multi-root workspace the agent should run in, so inventing one
  // would be worse than letting the panel decide.
  const params = {
    profileId: target.profileId,
    title: action.label,
    draft: action.prompt,
  };

  // The first chat opens as the **singleton**, which is what makes it
  // addressable later — "Add to …" has nothing to target otherwise. Once one
  // exists, picking an agent means "a separate conversation", so those open
  // as ordinary tabs and the board chat stays where it is.
  ctx.layout.openPanel(
    CHAT_PANEL_KIND,
    params,
    board ? undefined : { singleton: true },
  );
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

const DEFAULT_TITLE = "Web View";

export function LocalWebViewerPanel({ api, params, workspaceId, onScreen, ctx }: Props) {
  const [historyState, setHistoryState] = useState<HistoryState>(() => initialHistoryState(params));
  const url = historyState.index >= 0 ? historyState.entries[historyState.index] : "";
  const canGoBack = historyState.index > 0;
  const canGoForward = historyState.index >= 0 && historyState.index < historyState.entries.length - 1;

  const [addressBar, setAddressBar] = useState(url);
  const [blocked, setBlocked] = useState(false);
  const [unreachable, setUnreachable] = useState(false);
  const [checking, setChecking] = useState(false);
  const [picking, setPicking] = useState(false);
  const [marqueeMode, setMarqueeMode] = useState(false);
  const [marquee, setMarquee] = useState<Marquee | null>(null);

  // ---- Review comments ----
  // The pins, bubbles and cursor all live inside the frame (review-runtime.ts);
  // this side keeps the list, the rail, and the handoff to an agent.
  const [comments, setComments] = useState<ReviewComment[]>(
    () => params?.comments ?? [],
  );
  const [commentMode, setCommentMode] = useState(false);
  /** Pin the pointer is over, on either side — the rail and the page
   *  highlight together whichever end you are hovering. */
  const [hotId, setHotId] = useState<string | null>(null);
  /** The row last clicked. Distinct from `hotId`: hover is transient and
   *  follows the pointer, selection persists so you can read a long comment
   *  in the rail while looking at its pin on the page. */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // Read by the onNewWindow handler, which is wired once per connect and
  // would otherwise close over the first render's empty list.
  const commentsRef = useRef(comments);
  commentsRef.current = comments;
  const commentModeRef = useRef(commentMode);
  commentModeRef.current = commentMode;
  // Open whenever there is something in it, so a comment visibly lands
  // somewhere rather than vanishing into a counter.
  const railOpen = comments.length > 0 || commentMode;

  const urlInputRef = useRef<HTMLInputElement>(null);
  // Set when focus arrives from a pointer press, so the click that focused
  // the field doesn't then collapse the selection to a caret.
  const selectOnMouseUpRef = useRef(false);
  // Set while focus is being moved programmatically (a tab coming on
  // screen), so the focus handler can tell that apart from a click.
  const autoFocusRef = useRef(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const frameRef = useRef<WebFrame | null>(null);
  const cameraButtonRef = useRef<HTMLButtonElement>(null);
  const marqueeOverlayRef = useRef<HTMLDivElement>(null);
  // Mirrors `marquee` state for the window-level drag listeners. Updated
  // synchronously alongside every setMarquee call so that finishMarquee
  // always reads the latest drag position — a useEffect sync would lag by
  // one render cycle and give captureRect a stale (wrong) rect.
  const marqueeRef = useRef<Marquee | null>(null);
  // The mount effect (and goToIndex when called from it) closes over the
  // initial state — this ref gives those call sites the current historyState.
  // Note: onNavigate deliberately does NOT read it; nav events can arrive
  // within one render flush of each other, so it works off setHistoryState's
  // `prev` instead.
  const historyStateRef = useRef(historyState);
  historyStateRef.current = historyState;
  // Set immediately before we assign iframe.src ourselves (navigateToNew /
  // goToIndex), consumed by the first onNavigate event of the next fresh
  // document (e.newDocument) — NOT by whichever event arrives first, since a
  // single full-page load reports several. Distinguishes "we triggered this"
  // from a link click / SPA route change / redirect inside the page —
  // comparing URL strings doesn't work because the browser can normalize the
  // URL we set (e.g. add a trailing slash) before reporting it back, which
  // would otherwise look like a brand-new destination.
  const pendingOwnNavRef = useRef(false);
  // Bumped on every onNavigate event; each title fetch captures its own
  // value and checks it back before applying. A single page transition
  // reports multiple events (see isOwnNav's comment above), each firing its
  // own async document.title fetch — without this guard, an earlier event's
  // fetch resolving after a later event's would clobber the correct title
  // with a stale one.
  const navTokenRef = useRef(0);
  // A single page transition reports multiple onNavigate events (boot-time
  // replaceState + load, etc. — see isOwnNav's comment above) that all carry
  // the same final URL; logging every one of them would print duplicate
  // lines for what the user experiences as one navigation. Only log when
  // the URL actually changes from the last one logged.
  const lastLoggedUrlRef = useRef<string | null>(null);
  // Guards async title work (frame.exec, the delayed re-check, the local-URL
  // HTML fetch) against firing after the panel has unmounted and its frame
  // has been disposed.
  const disposedRef = useRef(false);
  // Holds the pending setTimeout(applyTitle, 400) id so it can be cleared on
  // unmount — otherwise a navigation immediately followed by closing the
  // panel leaves a timer that fires after frame.dispose() has already run.
  const titleTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Coming on screen hands focus to the address bar with the caret at the
  // end, so the tab is ready to type into without a keystroke first.
  //
  // The caret, not a selection: focus arriving on its own is not a request
  // to replace the URL, and a selected field turns the next character typed
  // into a wipe of what was there. Appending to the end is the safe default
  // when the user did not ask for anything yet.
  //
  // Keyed to `onScreen` rather than mount: a dock panel mounts once, when
  // its tab is created, and is never unmounted for being deselected. Mount
  // would fire for a tab created in the background, and never again for the
  // switches that actually matter.
  useEffect(() => {
    if (!onScreen) return;
    // After the host has re-attached this panel's DOM; focusing a detached
    // node does nothing.
    const id = requestAnimationFrame(() => {
      const el = urlInputRef.current;
      if (!el) return;
      // Tells the shared focus handler this focus was not a click, so it
      // places the caret instead of selecting.
      autoFocusRef.current = true;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
      autoFocusRef.current = false;
    });
    return () => cancelAnimationFrame(id);
  }, [onScreen]);

  // Persist on every history change — survives workspace switches and app
  // restarts. `url`/`title` kept in sync too for anything still reading them.
  useEffect(() => {
    api.updateParameters({
      history: historyState.entries,
      historyIndex: historyState.index,
      url: url || undefined,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyState]);

  // Bumped on every loadIntoFrame call; each call captures its own value and
  // checks it back in after the async reachability check. Back/Forward
  // clicked twice in quick succession starts two overlapping calls — without
  // this guard, whichever one's fetchHeaders resolves *last* would win,
  // regardless of which navigation the user actually landed on: a slow,
  // already-superseded call could still assign iframe.src (silently
  // navigating away from where the user is) or flip setUnreachable(true)
  // over a page that's already loaded and working.
  const loadTokenRef = useRef(0);

  // Reachability pre-check, then point the iframe at `target`. Does not touch
  // historyState — callers (navigateToNew / goToIndex) own that.
  async function loadIntoFrame(target: string) {
    const token = ++loadTokenRef.current;
    setBlocked(false);
    setUnreachable(false);
    setChecking(true);
    try {
      await ctx.net.fetchHeaders(target, { timeoutMs: 8000 });
    } catch (err) {
      if (loadTokenRef.current !== token) return; // superseded by a newer navigation
      setChecking(false);
      setUnreachable(true);
      ctx.log.warn(`Cannot reach ${target}`, err instanceof Error ? err.message : String(err));
      return;
    }
    if (loadTokenRef.current !== token) return; // superseded by a newer navigation
    setChecking(false);
    const iframe = iframeRef.current;
    if (iframe) {
      // Only flip the flag once we're actually about to navigate — if the
      // reachability check above had failed, no navigation happens and the
      // flag must stay false, or the *next* real navigation would wrongly
      // get treated as "ours" and skip being pushed.
      pendingOwnNavRef.current = true;
      iframe.src = target;
    }
  }

  // A genuinely new destination — truncate any forward history (matches
  // standard browser behavior: navigating away from a back-state drops what
  // was ahead of it), push, and load.
  function navigateToNew(target: string) {
    setHistoryState((prev) => {
      const truncated = prev.entries.slice(0, prev.index + 1);
      return { entries: [...truncated, target], index: truncated.length };
    });
    void loadIntoFrame(target);
  }

  // Move within the existing stack (back/forward button, or restoring a
  // persisted session on mount) — no truncation, no push.
  function goToIndex(newIndex: number) {
    const hs = historyStateRef.current;
    if (newIndex < 0 || newIndex >= hs.entries.length) return;
    setHistoryState((prev) => ({ ...prev, index: newIndex }));
    void loadIntoFrame(hs.entries[newIndex]);
  }

  useEffect(() => {
    // Tabs otherwise start with an empty title — nothing sets one until the
    // first onNavigate fires, which never happens if the panel opens with no
    // URL. params?.title covers the "Local" default from addMenuItem/the open
    // command; DEFAULT_TITLE covers everything else (e.g. a saved layout
    // restoring a panel with no title recorded).
    api.setTitle(params?.title || DEFAULT_TITLE);
    disposedRef.current = false;

    const iframe = iframeRef.current;
    if (!iframe) return;
    const frame = ctx.webview.attach(iframe);
    frameRef.current = frame;

    const navSub = frame.onNavigate((e) => {
      setAddressBar(e.url);
      setBlocked(false);

      if (e.url !== lastLoggedUrlRef.current) {
        lastLoggedUrlRef.current = e.url;
        ctx.log.info(`Navigated to ${e.url}`);
      }

      // One full-page navigation reports several events (frameworks call
      // replaceState while booting, then the window "load" fires), so the
      // own-nav flag can't be consumed by whichever event happens to arrive
      // first — that left the trailing "load" looking user-initiated, which
      // pushed a duplicate entry and broke the second consecutive Back. The
      // flag belongs to exactly one thing: the first event of the next fresh
      // document (our iframe.src assignment always creates one).
      const isOwnNav = e.newDocument && pendingOwnNavRef.current;
      if (e.newDocument) pendingOwnNavRef.current = false;

      // A fresh document has no runtime and no pins — put them back. Only
      // when there is something to show: a viewer being used for reading
      // should not carry the overlay. Failures are swallowed deliberately
      // (see injectRuntime) rather than warning on every page load.
      if (e.newDocument && (commentsRef.current.length > 0 || commentModeRef.current)) {
        void injectRuntime(frame)
          .then(() => {
            if (commentModeRef.current) runtime("arm(true)");
          })
          .catch(() => {});
      }

      // All stack decisions live inside the updater: events can arrive
      // closer together than a render flush, so anything read outside prev
      // (historyStateRef included) may be one event behind.
      setHistoryState((prev) => {
        const current = prev.index >= 0 ? prev.entries[prev.index] : null;

        // Re-report of where we already are — the "load" that trails a
        // boot-time replaceState, or a reload. Never a new entry.
        if (current === e.url) return prev;

        // First navigation in a panel that had no stack yet.
        if (prev.index < 0) return { entries: [e.url], index: 0 };

        const rewriteInPlace =
          // Our own navigation landing at a normalized/redirected URL —
          // reconcile the entry we already moved to, don't push a duplicate.
          isOwnNav ||
          // A genuine in-page replaceState rewrites the current entry by
          // definition. A boot-time replace (newDocument) of a page we did
          // NOT load ourselves is different: that's a user-initiated
          // full-page navigation reporting early, handled by the push below.
          (e.type === "replace" && !e.newDocument);

        if (rewriteInPlace) {
          const entries = [...prev.entries];
          entries[prev.index] = e.url;
          return { ...prev, entries };
        }

        // popstate = the page traversed its own session history — mirror the
        // move within our stack instead of pushing, when the target lines
        // up. Not necessarily adjacent: a page can call history.go(-2) and
        // report a single pop event several slots away. Search the whole
        // stack and prefer the occurrence closest to where we are now, in
        // case the same URL appears more than once.
        if (e.type === "pop") {
          let matchIndex = -1;
          let matchDist = Infinity;
          prev.entries.forEach((entry, i) => {
            if (entry !== e.url) return;
            const dist = Math.abs(i - prev.index);
            if (dist < matchDist) {
              matchDist = dist;
              matchIndex = i;
            }
          });
          if (matchIndex >= 0) return { ...prev, index: matchIndex };
        }

        // A navigation the user caused inside the page — link click, SPA
        // route change, redirect. Push, truncating any forward history.
        const truncated = prev.entries.slice(0, prev.index + 1);
        return { entries: [...truncated, e.url], index: truncated.length };
      });

      const fallbackTitle = tabTitleFromUrl(e.url);
      api.setTitle(fallbackTitle);
      const token = ++navTokenRef.current;

      // Cross-origin exec failure (or an empty <title>) leaves nothing but
      // the hostname-derived fallback — for local URLs (localhost, *.local,
      // file://) try a server-side fetch-and-parse instead. Skipped for
      // external sites since many return WAF/bot-block pages to non-browser
      // user-agents, which would show a wrong title.
      const applyLocalTitleFallback = async () => {
        if (!isLocalUrl(e.url)) return;
        try {
          const { body, headers } = await ctx.net.fetch(e.url, { timeoutMs: 3000 });
          if (disposedRef.current || navTokenRef.current !== token) return;
          const contentType = headers["content-type"] ?? "";
          if (!contentType.includes("text/html")) return;
          const fetched = parseTitleFromHtml(body);
          if (!fetched) return;
          api.setTitle(fetched);
          api.updateParameters({ title: fetched });
        } catch {
          /* ignore — hostname-derived fallback title already set */
        }
      };

      const applyTitle = () => {
        frame
          .exec<string>("document.title")
          .then((title) => {
            // A newer navigation has since started — this response belongs
            // to a page we've already left; applying it would show that
            // page's (possibly not-yet-updated) title over the current one.
            // Also bail if the panel has since unmounted.
            if (disposedRef.current || navTokenRef.current !== token) return;
            const trimmed = title?.trim();
            if (trimmed) {
              api.setTitle(trimmed);
              api.updateParameters({ title: trimmed });
              return;
            }
            void applyLocalTitleFallback();
          })
          .catch(() => {
            void applyLocalTitleFallback();
          });
      };
      applyTitle();
      // SPA route changes (client-side, no full reload) can lazy-load the
      // destination page's <title> slightly after these nav events fire —
      // e.g. VitePress fetches the route's content chunk asynchronously —
      // so the immediate read above can catch the *previous* page's title
      // mid-transition. A full reload doesn't need this (the title is
      // already baked into the static HTML by the time "load" fires), but
      // re-checking unconditionally is harmless in that case.
      if (titleTimeoutRef.current !== null) clearTimeout(titleTimeoutRef.current);
      titleTimeoutRef.current = setTimeout(applyTitle, 400);
    });

    const blockedSub = frame.onBlocked(() => {
      setBlocked(true);
      const hs = historyStateRef.current;
      const blockedUrl = hs.index >= 0 ? hs.entries[hs.index] : "";
      ctx.log.warn(`Embedding blocked for ${blockedUrl}`);
    });

    // A `target="_blank"` link (or `window.open`) is the page asking for a
    // new tab. The panel has no second browsing context to give it, and the
    // standard signal already says what the user wants: open it outside the
    // app. Same-window links are untouched — they keep navigating in the
    // panel via onNavigate above.
    //
    // It is also the only channel a page has for talking *back* to the
    // viewer, so a `silo:` URL arriving here is an action request rather
    // than a link — see page-actions.ts.
    const newWindowSub = frame.onNewWindow(({ url }) => {
      const review = parseReviewMessage(url);
      if (review) {
        onReviewMessage(review);
        return;
      }
      if (isActionUrl(url)) {
        const action = parsePageAction(url);
        if (!action) {
          // Addressed to us but unreadable — almost always a page-authoring
          // mistake (missing `prompt`, or `silo:chat` for `silo://chat`).
          // Silence here would look like a dead button.
          ctx.log.warn(`Ignoring malformed action URL: ${url}`);
          return;
        }
        void runChatAction(ctx, action, workspaceId, iframe);
        return;
      }

      let protocol: string;
      try {
        protocol = new URL(url).protocol;
      } catch {
        return;
      }
      // Only web URLs. Anything else (mailto:, custom app schemes) is left
      // alone rather than handed to the OS from an embedded page.
      if (protocol !== "http:" && protocol !== "https:") return;
      ctx.log.info(`Opening externally: ${url}`);
      void ctx.ui.openExternal(url);
    });

    // Restore: a freshly (re)created iframe has no browser history of its
    // own, so bringing back a persisted session is a real navigation, not a
    // "back" move — goToIndex to the already-restored current position.
    if (historyStateRef.current.index >= 0) {
      goToIndex(historyStateRef.current.index);
    }

    return () => {
      disposedRef.current = true;
      if (titleTimeoutRef.current !== null) clearTimeout(titleTimeoutRef.current);
      navSub.dispose();
      blockedSub.dispose();
      newWindowSub.dispose();
      frame.dispose();
      frameRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function refresh() {
    if (unreachable || blocked) {
      // Re-run the full reachability/navigation flow rather than a plain
      // iframe reload — this also picks up an address bar the user edited
      // but never pressed Enter for, instead of silently re-loading the
      // stale blocked/unreachable URL.
      if (addressBar) void loadIntoFrame(addressBar);
      return;
    }
    if (!url) return;
    frameRef.current?.reload();
  }

  function handleError() {
    setUnreachable(true);
  }

  async function captureAndAnnotate(getBlob: () => Promise<Blob>) {
    try {
      const blob = await getBlob();
      const dataUrl = await blobToDataUrl(blob);
      void ctx.ui.showModal(
        (close) => <AnnotationModal dataUrl={dataUrl} close={close} />,
        { title: "Screenshot", dismissible: true, size: "lg" },
      );
    } catch (err) {
      ctx.log.error("Screenshot failed", err instanceof Error ? err.message : String(err));
      ctx.log.show();
      ctx.ui.notify("error", "Screenshot failed — see Output for details.");
    }
  }

  async function captureElementImage() {
    const frame = frameRef.current;
    if (!frame) return;
    const picked = await frame.pickElement();
    if (!picked) return;
    await captureAndAnnotate(() => frame.captureRect(picked.rect));
  }

  function openCameraMenu() {
    const frame = frameRef.current;
    if (!frame) return;
    void ctx.ui.showMenu({
      items: [
        { label: "Visible area", run: () => void captureAndAnnotate(() => frame.capture()) },
        { label: "Full page", run: () => void captureAndAnnotate(() => frame.captureFullPage()) },
        { label: "Select region", run: () => setMarqueeMode(true) },
        { label: "Capture element", run: () => void captureElementImage() },
      ],
      anchor: cameraButtonRef.current ?? undefined,
      align: "end",
    });
  }

  async function pickElementForPrompt() {
    const frame = frameRef.current;
    if (!frame || picking) return;
    setPicking(true);
    try {
      const picked = await frame.pickElement();
      if (picked) {
        const snippet = picked.text ? ` (it says "${picked.text}")` : "";
        const prompt = `\`${picked.selector}\`${snippet}`;
        await navigator.clipboard.writeText(prompt);
        ctx.ui.notify("info", "Copied to clipboard.");
      }
    } catch {
      ctx.ui.notify("error", "Copy failed.");
    } finally {
      setPicking(false);
    }
  }

  // ---- Review comments ----

  // Persist alongside the rest of the panel's restore state. Written through
  // a helper rather than a `comments` effect so a render triggered by
  // anything else can't re-save an unchanged list.
  function writeComments(next: ReviewComment[]) {
    setComments(next);
    api.updateParameters({ comments: next });
  }

  // Escape cancels comment mode from the host side too.
  //
  // The runtime has its own Escape handler, but it only ever sees the key
  // when focus is inside the frame. Arming starts with a click on a toolbar
  // button up here, so focus is in the host and the first Escape goes
  // nowhere — the same blind spot that stopped menus closing over a
  // webview. Two listeners, because the keystroke genuinely lands in two
  // different documents depending on where you last clicked.
  useEffect(() => {
    if (!commentMode) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      // A menu is the more immediate thing to dismiss — Send opens the
      // agent picker while comment mode can still be on, and swallowing
      // Escape here would leave it stuck open.
      if (document.querySelector("[data-silo-menu]")) return;
      e.preventDefault();
      e.stopPropagation();
      setCommentMode(false);
      runtime("arm(false)");
    }
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commentMode]);

  /** Run something in the page's runtime. Silent on failure — a page that
   *  forbids `eval` in its CSP, or one mid-navigation, simply has no pins. */
  function runtime(call: string) {
    void frameRef.current?.exec(`${RUNTIME_GLOBAL} && ${RUNTIME_GLOBAL}.${call}`)
      .catch(() => {});
  }

  /**
   * Make sure the page is carrying the review runtime, then toggle comment
   * mode on it.
   *
   * Injected on demand rather than on every load: a viewer used for reading
   * should not be paying for pin machinery it never shows. Re-injecting is
   * safe — the runtime tears down any previous instance first — which is
   * also how a navigation recovers.
   */
  async function toggleCommentMode() {
    const frame = frameRef.current;
    if (!frame) return;
    const next = !commentMode;
    setCommentMode(next);
    if (!next) {
      runtime("arm(false)");
      return;
    }
    try {
      await injectRuntime(frame);
      runtime("arm(true)");
    } catch {
      setCommentMode(false);
      ctx.ui.notify(
        "warn",
        "This page won't allow the comment overlay (its CSP blocks injected script).",
      );
    }
  }

  /**
   * Put the runtime into the page and re-place every comment's pin.
   *
   * Needed on every fresh document, not just when comment mode is switched
   * on: the pins live in the page, so anything that reloads it — a
   * navigation, or this panel remounting when you leave the tab and come
   * back — takes them with it. The comments themselves survive in the
   * panel's params, which is why the rail stayed right while the page went
   * blank. Throws so the toggle can report a CSP refusal; the navigation
   * path swallows it, since a page that cannot take the overlay should not
   * nag on every load.
   */
  async function injectRuntime(frame: WebFrame) {
    await frame.exec(reviewRuntimeSource(accentColor()));
    for (const [i, c] of commentsRef.current.entries()) {
      await frame.exec(
        `${RUNTIME_GLOBAL}.restore(${JSON.stringify({
          id: c.id,
          n: i + 1,
          anchor: c.anchor,
          comment: c.comment,
        })})`,
      );
    }
  }

  /** Which workspace this viewer lives in, for the prompt's header. The
   *  folder is the point: an agent handed `localhost:9205` cannot tell
   *  which checkout serves it. */
  function reviewOrigin(): ReviewOrigin | undefined {
    const ws = ctx.workspaces
      .getState()
      .all.find((w) => w.id === workspaceId);
    if (!ws) return undefined;
    return { workspace: ws.name, folder: ws.folder };
  }

  /** The accent the pins and cursor are drawn in, read off the live theme so
   *  the overlay matches the app rather than hard-coding a colour. */
  function accentColor(): string {
    const v = getComputedStyle(document.documentElement)
      .getPropertyValue("--silo-color-accent")
      .trim();
    return v || "#2F54D4";
  }

  /** One message from the in-page runtime. */
  function onReviewMessage(msg: ReviewMessage) {
    if (msg.kind === "disarm") {
      setCommentMode(false);
      return;
    }
    if (msg.kind === "enter") {
      setHotId(msg.id);
      return;
    }
    if (msg.kind === "leave") {
      setHotId((cur) => (cur === msg.id ? null : cur));
      return;
    }
    if (msg.kind === "remove") {
      writeComments(commentsRef.current.filter((c) => c.id !== msg.id));
      return;
    }
    // "add" — a comment was written on a pin in the page.
    const iframe = iframeRef.current;
    writeComments([
      ...commentsRef.current,
      {
        id: msg.id,
        comment: msg.text,
        anchor: { selector: msg.selector, x: msg.x, y: msg.y },
        text: msg.label,
        url: frameRef.current?.url ?? url,
        // The iframe's own box *is* the page's viewport, so no round trip
        // into the frame is needed to learn how wide the page was.
        viewport: {
          width: Math.round(iframe?.clientWidth ?? 0),
          height: Math.round(iframe?.clientHeight ?? 0),
        },
      },
    ]);
    // One comment per click: the runtime disarms itself after placing a pin,
    // so arming again here would make every click a new comment.
    setCommentMode(false);
  }

  /**
   * Hand the whole review to an agent.
   *
   * Goes through the same action path a page-authored chat badge takes, so a
   * review lands in the picker the user already knows — "Add to <agent>" when
   * a chat is running, "New chat — <agent>" otherwise.
   *
   * The review is **cleared** once it has been handed over — the comments
   * now live in the composer, and leaving the pins up invites sending the
   * same notes twice. The text is seeded rather than sent, so nothing is
   * lost: it is sitting in the chat tab, editable, until the user sends it.
   */
  async function sendReview() {
    if (comments.length === 0) return;
    const iframe = iframeRef.current;
    const rect = iframe?.getBoundingClientRect();
    await runChatAction(
      ctx,
      {
        kind: "chat",
        label: reviewChatLabel(comments),
        prompt: commentsPrompt(comments, reviewOrigin()),
        // Anchor the picker near the rail's button rather than the stale
        // host cursor — same problem the badges had.
        ...(rect
          ? { at: { x: rect.width - 40, y: rect.height - 40 } }
          : {}),
      },
      workspaceId,
      iframe,
    );
    writeComments([]);
    runtime("clear()");
    setCommentMode(false);
    setSelectedId(null);
  }

  /** Put the same text on the clipboard instead of handing it to an agent —
   *  for pasting into a PR, an issue, or an agent running elsewhere. */
  async function copyReview() {
    if (comments.length === 0) return;
    try {
      await navigator.clipboard.writeText(
        commentsPrompt(comments, reviewOrigin()),
      );
      setCopied(true);
      // Confirm in place rather than with a toast: the button is right
      // under the user's eye, and a toast for a copy is noise.
      setTimeout(() => setCopied(false), 1400);
    } catch {
      ctx.ui.notify("error", "Couldn't copy the review.");
    }
  }

  function marqueePoint(clientX: number, clientY: number) {
    const rect = marqueeOverlayRef.current?.getBoundingClientRect();
    return { x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) };
  }

  function onMarqueeDown(e: React.MouseEvent<HTMLDivElement>) {
    if (!marqueeMode) return;
    e.preventDefault();
    const { x, y } = marqueePoint(e.clientX, e.clientY);
    const m = { startX: x, startY: y, x, y, width: 0, height: 0 };
    marqueeRef.current = m;
    setMarquee(m);
  }

  async function finishMarquee() {
    const m = marqueeRef.current;
    marqueeRef.current = null;
    setMarqueeMode(false);
    setMarquee(null);
    if (!m || m.width < 4 || m.height < 4) return;
    const rect = { x: m.x, y: m.y, width: m.width, height: m.height };
    const frame = frameRef.current;
    if (frame) await captureAndAnnotate(() => frame.captureRect(rect));
  }

  // The overlay only covers .lwv-content, so a drag that ends over the
  // toolbar (or anywhere outside the overlay's bounds) would never reach an
  // element-scoped mouseup handler, leaving marqueeMode stuck on with no way
  // to cancel it. Track the drag and allow Escape-to-cancel at the window
  // level instead, for the lifetime of an active selection.
  useEffect(() => {
    if (!marqueeMode) return;
    function onMove(e: MouseEvent) {
      const { x, y } = marqueePoint(e.clientX, e.clientY);
      setMarquee((m) => {
        if (!m) return m;
        const next = {
          ...m,
          x: Math.min(m.startX, x),
          y: Math.min(m.startY, y),
          width: Math.abs(x - m.startX),
          height: Math.abs(y - m.startY),
        };
        marqueeRef.current = next;
        return next;
      });
    }
    function onUp() {
      // Window-level, so this also catches the tail of the very click that
      // armed marquee mode from the camera menu — arriving before any drag
      // has started. Only a mousedown on the overlay begins a drag (sets
      // marqueeRef); finishing on any earlier mouseup would instantly
      // disarm the mode.
      if (!marqueeRef.current) return;
      void finishMarquee();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        marqueeRef.current = null;
        setMarqueeMode(false);
        setMarquee(null);
      }
    }
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marqueeMode]);

  return (
    <div className="lwv">
      <div className="lwv-bar">
        <Tooltip content="Back">
          <button
            className="lwv-btn"
            onClick={() => goToIndex(historyState.index - 1)}
            disabled={!canGoBack}
          >
            <ArrowLeft weight="bold" size={13} />
          </button>
        </Tooltip>
        <Tooltip content="Forward">
          <button
            className="lwv-btn"
            onClick={() => goToIndex(historyState.index + 1)}
            disabled={!canGoForward}
          >
            <ArrowRight weight="bold" size={13} />
          </button>
        </Tooltip>
        <Tooltip content="Refresh">
          <button
            className="lwv-btn"
            onClick={refresh}
            disabled={!addressBar || checking}
          >
            <ArrowClockwise weight="bold" size={13} />
          </button>
        </Tooltip>
        <input
          ref={urlInputRef}
          onFocus={(e) => {
            // Focus moved here on its own — the tab came on screen. The
            // caret goes to the end; the effect that did this places it.
            if (autoFocusRef.current) return;
            // A click: select on focus, not on every click, since clicking a
            // field that already has focus should place the caret — how an
            // address bar behaves once you are working in it.
            e.currentTarget.select();
            selectOnMouseUpRef.current = true;
          }}
          onMouseDown={() => {
            if (document.activeElement !== urlInputRef.current) {
              selectOnMouseUpRef.current = true;
            }
          }}
          onMouseUp={(e) => {
            // The press that moved focus here also sets a caret, undoing the
            // selection made in onFocus. Swallow that one mouseup only.
            if (selectOnMouseUpRef.current) {
              e.preventDefault();
              selectOnMouseUpRef.current = false;
            }
          }}
          onBlur={() => {
            selectOnMouseUpRef.current = false;
          }}
          className="lwv-url-input"
          type="text"
          value={addressBar}
          onChange={(e) => setAddressBar(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              const normalized = normalizeUrl(addressBar);
              if (normalized) {
                setAddressBar(normalized);
                navigateToNew(normalized);
              }
            }
            if (e.key === "Escape") setAddressBar(url);
          }}
          placeholder="Enter a URL and press Enter"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
        {url && (
          <>
            <Tooltip content="Open in browser">
              <button
                className="lwv-btn"
                onClick={() => void ctx.ui.openExternal(url)}
              >
                <ArrowSquareOut weight="bold" size={13} />
              </button>
            </Tooltip>
            <Tooltip content="Screenshot">
              <button
                ref={cameraButtonRef}
                className="lwv-btn"
                onClick={openCameraMenu}
              >
                <Camera weight="bold" size={13} />
              </button>
            </Tooltip>
            <Tooltip content={picking ? "Picking… (Esc to cancel)" : "Pick element"}>
              <button
                className={`lwv-btn${picking ? " lwv-btn-active" : ""}`}
                onClick={() => void pickElementForPrompt()}
                disabled={picking}
              >
                <Cursor weight="bold" size={13} />
              </button>
            </Tooltip>
            <Tooltip
              content={
                commentMode ? "Click anything to comment (Esc to stop)" : "Comment on the page"
              }
            >
              <button
                className={`lwv-btn${commentMode ? " lwv-btn-active" : ""}`}
                onClick={() => void toggleCommentMode()}
              >
                <ChatCircleDots weight="bold" size={13} />
                {comments.length > 0 && (
                  <span className="lwv-count">{comments.length}</span>
                )}
              </button>
            </Tooltip>
          </>
        )}
      </div>
      <div className="lwv-body">
      <div className="lwv-content">
        <iframe
          ref={iframeRef}
          className="lwv-frame"
          style={marqueeMode ? { pointerEvents: "none" } : undefined}
          onError={handleError}
          title="Local Web Viewer"
        />
        {marqueeMode && (
          <div
            ref={marqueeOverlayRef}
            className="lwv-marquee-overlay"
            onMouseDown={onMarqueeDown}
          >
            {marquee && (
              <div
                className="lwv-marquee"
                style={{
                  left: marquee.x,
                  top: marquee.y,
                  width: marquee.width,
                  height: marquee.height,
                }}
              />
            )}
          </div>
        )}
        {!url && !checking && !blocked && !unreachable && (
          <div className="lwv-empty">
            <span>Enter a URL and press Enter.</span>
          </div>
        )}
        {checking && (
          <div className="lwv-overlay">
            <div className="lwv-spinner" />
          </div>
        )}
        {unreachable && (
          <div className="lwv-overlay">
            <WifiX size={32} weight="duotone" />
            <p>Can&apos;t reach this address.</p>
          </div>
        )}
        {blocked && (
          <div className="lwv-overlay">
            <ProhibitInset size={32} weight="duotone" />
            <p>This page doesn&apos;t allow embedding.</p>
            <button
              className="lwv-open-external"
              onClick={() => void ctx.ui.openExternal(addressBar)}
            >
              <ArrowSquareOut size={13} weight="bold" />
              Open in Browser
            </button>
          </div>
        )}
      </div>
      {railOpen && (
        <div className="lwv-rail">
          <div className="lwv-rail-head">
            <span>
              {comments.length} {comments.length === 1 ? "comment" : "comments"}
            </span>
            {comments.length > 0 && (
              <Tooltip content="Clear all">
                <button
                  className="lwv-rail-clear"
                  onClick={() => {
                    writeComments([]);
                    runtime("clear()");
                    setSelectedId(null);
                  }}
                >
                  <Trash weight="bold" size={12} />
                </button>
              </Tooltip>
            )}
          </div>
          <div className="lwv-rail-list">
            {comments.length === 0 && (
              <p className="lwv-rail-empty">
                Add a note and it shows up here.
              </p>
            )}
            {comments.map((c, i) => (
              <div
                className={
                  "lwv-rail-item" +
                  (hotId === c.id ? " lwv-rail-hot" : "") +
                  (selectedId === c.id ? " lwv-rail-sel-on" : "")
                }
                key={c.id}
                // Hovering either end lights up both, so you can see which
                // pin a comment belongs to without clicking anything.
                onMouseEnter={() => {
                  setHotId(c.id);
                  runtime(`hot(${JSON.stringify(c.id)})`);
                }}
                onMouseLeave={() => {
                  setHotId(null);
                  runtime("hot(null)");
                }}
                onClick={() => {
                  setSelectedId(c.id);
                  runtime(`open(${JSON.stringify(c.id)})`);
                }}
              >
                <div className="lwv-rail-n">{i + 1}</div>
                {/* Number and the user's own words, nothing else. The
                    selector and element text are still carried on the
                    comment and still go to the agent — they are evidence
                    for the agent, not something to read while reviewing. */}
                <p className="lwv-rail-text">{c.comment}</p>
                <Tooltip content="Delete">
                  <button
                    className="lwv-rail-del"
                    onClick={(e) => {
                      e.stopPropagation();
                      writeComments(comments.filter((x) => x.id !== c.id));
                      runtime(`remove(${JSON.stringify(c.id)})`);
                      setSelectedId((cur) => (cur === c.id ? null : cur));
                    }}
                  >
                    <Trash weight="bold" size={11} />
                  </button>
                </Tooltip>
              </div>
            ))}
          </div>
          <div className="lwv-rail-foot">
            <Tooltip content="Copy the review as text">
              <button
                className="lwv-rail-copy"
                onClick={() => void copyReview()}
                disabled={comments.length === 0}
              >
                {copied ? (
                  <Check weight="bold" size={12} />
                ) : (
                  <Copy weight="bold" size={12} />
                )}
                {copied ? "Copied" : "Copy"}
              </button>
            </Tooltip>
            <button
              className="lwv-rail-send"
              onClick={() => void sendReview()}
              disabled={comments.length === 0}
            >
              <PaperPlaneTilt weight="bold" size={12} />
              Send to an agent
            </button>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
