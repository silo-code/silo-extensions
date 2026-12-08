import { Globe } from "@phosphor-icons/react";
import type { DockPanelProps, Extension, MenuContext } from "@silo-code/sdk";
import { LocalWebViewerPanel } from "./WebViewerPanel";

/* -------------------------------------------------------------------------- */
/* Styles. Runtime-loaded extensions must inject their own <style> — the host  */
/* only imports the JS bundle. Use --silo-* design tokens only so the panel    */
/* themes correctly and scales with uiFontSize.                                */
/* -------------------------------------------------------------------------- */

const STYLE_ID = "silo-local-web-viewer-styles";

const STYLES = `
.lwv {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  color-scheme: inherit;
}

.lwv ::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

.lwv ::-webkit-scrollbar-track {
  background: var(--silo-color-content-bg);
}

.lwv ::-webkit-scrollbar-thumb {
  background: var(--silo-color-border-strong);
  border-radius: 4px;
  border: 2px solid var(--silo-color-content-bg);
}

.lwv ::-webkit-scrollbar-thumb:hover {
  background: var(--silo-color-toolbar-text-disabled);
  border: 2px solid var(--silo-color-content-bg);
}

.lwv-bar {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px 6px;
  background: var(--silo-color-toolbar-bg);
  border-bottom: 1px solid var(--silo-color-border);
  flex-shrink: 0;
}

.lwv-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  flex-shrink: 0;
  border: none;
  background: transparent;
  color: var(--silo-color-toolbar-text);
  border-radius: var(--silo-radius-sm);
  cursor: pointer;
  opacity: 1;
}

.lwv-btn:hover:not(:disabled) {
  background: var(--silo-color-bg-hover);
}


.lwv-btn:disabled {
  color: var(--silo-color-toolbar-text-disabled);
  cursor: default;
}

.lwv-url-input {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 8px;
  font-size: var(--silo-font-size-sm);
  font-family: var(--silo-font-ui);
  background: var(--silo-color-toolbar-input-bg);
  color: var(--silo-color-toolbar-text);
  border: 1px solid var(--silo-color-toolbar-input-bg);
  border-radius: var(--silo-radius-sm);
  /* Suppress the native ring; focus is the shared accent ring from the global
     input:focus-visible rule in theme.css (higher specificity, so it still
     wins on focus). Don't also recolor the border on focus here, or the two
     accent rings stack into a double outline. */
  outline: none;
}

/* Frame and review rail sit side by side; the column above them is the bar. */
.lwv-body {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
}

.lwv-content {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
}

/* ---- Review comments ---- */

/* Count on the toolbar's comment button. */
.lwv-count {
  margin-left: 4px;
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

/* The note popover. Lives in the host over the frame — a cross-origin
   document can't be given UI of ours. */
.lwv-note {
  position: absolute;
  z-index: 6;
  width: 264px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  background: var(--silo-color-bg);
  border: 1px solid var(--silo-color-border);
  border-radius: var(--silo-radius-md);
  box-shadow: 0 8px 24px rgb(0 0 0 / 28%);
}

.lwv-note-target {
  font-size: var(--silo-font-size-sm);
  color: var(--silo-color-text-lo);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.lwv-note-input {
  min-height: 54px;
  resize: vertical;
  padding: 6px 7px;
  font: inherit;
  font-size: var(--silo-font-size-sm);
  color: var(--silo-color-text);
  background: var(--silo-color-bg-raised);
  border: 1px solid var(--silo-color-border);
  border-radius: var(--silo-radius-sm);
}

.lwv-note-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}

.lwv-note-cancel,
.lwv-note-save {
  font: inherit;
  font-size: var(--silo-font-size-sm);
  padding: 4px 10px;
  border-radius: var(--silo-radius-sm);
  border: 1px solid var(--silo-color-border);
  background: transparent;
  color: var(--silo-color-text);
  cursor: pointer;
}

.lwv-note-save {
  background: var(--silo-color-accent);
  border-color: var(--silo-color-accent);
  color: var(--silo-color-bg);
  font-weight: 500;
}

.lwv-note-save:disabled {
  opacity: 0.5;
  cursor: default;
}

/* The accumulating rail. */
.lwv-rail {
  flex: 0 0 236px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-left: 1px solid var(--silo-color-border);
  background: var(--silo-color-toolbar-bg);
}

.lwv-rail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 8px 7px 10px;
  font-size: var(--silo-font-size-sm);
  font-weight: 600;
  color: var(--silo-color-text-lo);
  border-bottom: 1px solid var(--silo-color-border);
}

.lwv-rail-clear,
.lwv-rail-del {
  display: inline-flex;
  padding: 3px;
  border: 0;
  border-radius: var(--silo-radius-sm);
  background: transparent;
  color: var(--silo-color-text-lo);
  cursor: pointer;
}

.lwv-rail-clear:hover,
.lwv-rail-del:hover {
  color: var(--silo-color-text);
  background: var(--silo-color-bg-raised);
}

/* Sized to content, not to the rail: the list takes only the height its
   comments need, so the buttons sit directly beneath the last one instead
   of being pushed to the bottom of an empty rail. It still shrinks and
   scrolls once the comments outgrow the space, and the footer stays put. */
.lwv-rail-list {
  flex: 0 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.lwv-rail-empty {
  margin: 10px 4px;
  font-size: var(--silo-font-size-sm);
  color: var(--silo-color-text-lo);
}

.lwv-rail-item {
  position: relative;
  display: flex;
  gap: 7px;
  padding: 7px 7px 7px 9px;
  border: 1px solid var(--silo-color-border);
  border-radius: var(--silo-radius-sm);
  background: var(--silo-color-bg-raised);
  cursor: pointer;
  transition:
    border-color 120ms ease,
    background 120ms ease;
}

/* Hover and selection are different states and read differently: hover is
   a light lift that follows the pointer, selection is a persistent accent
   rail down the left edge, so a chosen row stays obvious once the pointer
   has moved back over the page. */
.lwv-rail-item:hover {
  border-color: var(--silo-color-border-strong);
  background: var(--silo-color-bg-hover);
}

.lwv-rail-item.lwv-rail-hot {
  border-color: var(--silo-color-accent);
}

.lwv-rail-item.lwv-rail-sel-on {
  border-color: var(--silo-color-accent);
  background: var(--silo-color-bg-hover);
}

.lwv-rail-item.lwv-rail-sel-on::before {
  content: "";
  position: absolute;
  left: 0;
  top: 6px;
  bottom: 6px;
  width: 2px;
  border-radius: 0 2px 2px 0;
  background: var(--silo-color-accent);
}

/* The delete button stays out of the way until the row is engaged with —
   it is the one destructive control in a list you are scanning. */
.lwv-rail-del {
  opacity: 0;
  transition: opacity 120ms ease;
}

.lwv-rail-item:hover .lwv-rail-del,
.lwv-rail-item:focus-within .lwv-rail-del {
  opacity: 1;
}

@media (hover: none) {
  .lwv-rail-del {
    opacity: 1;
  }
}

.lwv-rail-item.lwv-rail-sel-on .lwv-rail-n,
.lwv-rail-item.lwv-rail-hot .lwv-rail-n {
  color: var(--silo-color-accent);
}

.lwv-rail-n {
  flex: none;
  font-size: var(--silo-font-size-sm);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--silo-color-text-lo);
}

.lwv-rail-body {
  flex: 1 1 auto;
  min-width: 0;
}

.lwv-rail-text {
  margin: 0;
  font-size: var(--silo-font-size-sm);
  color: var(--silo-color-text);
  overflow-wrap: anywhere;
}

.lwv-rail-sel,
.lwv-rail-snip {
  margin: 3px 0 0;
  font-size: var(--silo-font-size-sm);
  color: var(--silo-color-text-lo);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Pinned beneath the list, which is why it carries its own top border:
   once the comments scroll, the rule is what separates them from the
   controls. */
.lwv-rail-foot {
  flex: none;
  display: flex;
  gap: 6px;
  padding: 6px;
  border-top: 1px solid var(--silo-color-border);
}

.lwv-rail-copy,
.lwv-rail-send {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px;
  font: inherit;
  font-size: var(--silo-font-size-sm);
  font-weight: 500;
  border-radius: var(--silo-radius-sm);
  cursor: pointer;
  transition:
    background 120ms ease,
    border-color 120ms ease,
    color 120ms ease;
}

.lwv-rail-copy {
  flex: none;
  padding: 7px 10px;
  color: var(--silo-color-text);
  background: transparent;
  border: 1px solid var(--silo-color-border);
}

.lwv-rail-copy:hover:not(:disabled) {
  border-color: var(--silo-color-border-strong);
  background: var(--silo-color-bg-hover);
}

.lwv-rail-send {
  flex: 1 1 auto;
  color: #fff;
  background: var(--silo-color-accent);
  border: 1px solid var(--silo-color-accent);
}

/* The accent is already the brightest thing in the rail, so hover can't go
   brighter without glaring. Darkening it keeps the button solid and reads
   as a press — the previous version had no hover rule at all, which let the
   generic button hover wash it out. */
.lwv-rail-send:hover:not(:disabled) {
  background: color-mix(in srgb, var(--silo-color-accent) 82%, black);
  border-color: color-mix(in srgb, var(--silo-color-accent) 82%, black);
}

.lwv-rail-copy:disabled,
.lwv-rail-send:disabled {
  opacity: 0.45;
  cursor: default;
}

.lwv-frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: none;
  background: var(--silo-color-content-bg);
  color-scheme: inherit;
}

.lwv-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--silo-color-content-bg);
  color: var(--silo-color-content-text);
  font-size: var(--silo-font-size-sm);
  font-family: var(--silo-font-ui);
}

.lwv-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  background: var(--silo-color-content-bg);
  color: var(--silo-color-content-text);
  font-size: var(--silo-font-size-sm);
  font-family: var(--silo-font-ui);
}

.lwv-overlay svg {
  opacity: 0.4;
}

.lwv-overlay p {
  margin: 0;
}

.lwv-open-external {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 12px;
  border: 1px solid var(--silo-color-border-strong);
  border-radius: var(--silo-radius-sm);
  background: transparent;
  color: var(--silo-color-toolbar-text);
  font-size: var(--silo-font-size-sm);
  font-family: var(--silo-font-ui);
  cursor: pointer;
}

.lwv-open-external:hover {
  background: var(--silo-color-bg-hover);
}

@keyframes lwv-spin {
  to { transform: rotate(360deg); }
}

.lwv-spinner {
  width: 20px;
  height: 20px;
  border: 2px solid var(--silo-color-border);
  border-top-color: var(--silo-color-accent);
  border-radius: 50%;
  animation: lwv-spin 0.8s linear infinite;
}

/* ── Picker button active state ─────────────────────────────────────────── */

.lwv-btn-active {
  background: color-mix(in srgb, var(--silo-color-accent, #4f8ef7) 15%, transparent) !important;
  color: var(--silo-color-accent, #4f8ef7) !important;
}

/* ── Marquee region-select overlay ──────────────────────────────────────── */

.lwv-marquee-overlay {
  position: absolute;
  inset: 0;
  cursor: crosshair;
  z-index: 10;
  user-select: none;
}

.lwv-marquee {
  position: absolute;
  border: 1px solid var(--silo-color-accent, #4f8ef7);
  background: color-mix(in srgb, var(--silo-color-accent, #4f8ef7) 15%, transparent);
}

/* ── Annotation modal internals ─────────────────────────────────────────── */

.lwv-ann {
  display: flex;
  flex-direction: column;
  /* The host's .silo-modal card has no max-height of its own — it sizes to
     content, so a tall full-page capture would push the card past the
     viewport top/bottom. Cap here and let .lwv-ann-canvas-wrap's existing
     overflow:auto scroll the image instead. */
  max-height: 85vh;
  min-height: 0;
  font-size: var(--silo-font-size-base, 13px);
  font-family: var(--silo-font-ui);
}

.lwv-ann-subtitle {
  margin: 0 0 10px;
  color: var(--silo-color-text-lo, rgba(128,128,128,0.7));
  font-size: var(--silo-font-size-sm, 12px);
}

.lwv-ann-footer-left {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-right: auto;
}

.lwv-ann-pen-label {
  font-size: var(--silo-font-size-base, 13px);
  color: var(--silo-color-text, currentColor);
  font-weight: 500;
  letter-spacing: 0.05em;
  user-select: none;
}

.lwv-ann-swatches {
  display: flex;
  gap: 7px;
}

.lwv-ann-swatch {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 1.5px solid rgba(128,128,128,0.4);
  cursor: pointer;
  padding: 0;
  flex-shrink: 0;
}

.lwv-ann-swatch-active {
  outline: 2px solid var(--silo-color-text, currentColor);
  outline-offset: 2px;
}

.lwv-ann-sep {
  width: 1px;
  height: 20px;
  background: var(--silo-color-border, rgba(128,128,128,0.3));
  margin: 0 2px;
}

.lwv-ann-action {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  flex-shrink: 0;
  background: transparent;
  border: none;
  cursor: pointer;
  color: var(--silo-color-text, currentColor);
  border-radius: var(--silo-radius-sm, 4px);
}

.lwv-ann-action:hover:not(:disabled) {
  background: var(--silo-color-bg-hover, rgba(128,128,128,0.08));
}

.lwv-ann-action:disabled {
  color: var(--silo-color-text-lo, rgba(128,128,128,0.5));
  cursor: default;
}

.lwv-ann-canvas-wrap {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  display: flex;
  justify-content: center;
  margin-bottom: 10px;
}

.lwv-ann-canvas-stack {
  position: relative;
  display: inline-block;
  line-height: 0;
}

.lwv-ann-img {
  display: block;
  max-width: 100%;
  user-select: none;
  pointer-events: none;
}

.lwv-ann-canvas {
  position: absolute;
  inset: 0;
  cursor: crosshair;
}

.lwv-ann-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding-top: 12px;
  border-top: 1px solid var(--silo-color-border, rgba(128,128,128,0.2));
}

.lwv-ann-error {
  font-size: var(--silo-font-size-base, 13px);
  color: var(--silo-color-err, #e5484d);
}

.lwv-ann-btn {
  padding: 7px 16px;
  border-radius: var(--silo-radius-sm, 4px);
  border: 1px solid var(--silo-color-border-strong, rgba(128,128,128,0.35));
  background: transparent;
  color: var(--silo-color-text, currentColor);
  font-size: var(--silo-font-size-base, 13px);
  font-family: var(--silo-font-ui);
  cursor: pointer;
}

.lwv-ann-btn:hover {
  background: var(--silo-color-bg-hover, rgba(128,128,128,0.08));
}

.lwv-ann-btn-primary {
  background: var(--silo-color-accent, #4f8ef7);
  border-color: var(--silo-color-accent, #4f8ef7);
  color: #fff;
}

.lwv-ann-btn-primary:hover {
  opacity: 0.9;
  background: var(--silo-color-accent, #4f8ef7);
}
`;

export const extension: Extension = {
  id: "silo.local-web-viewer",
  manifest: {
    name: "Local Web Viewer",
    description:
      "Embed local dev servers and file:// pages as dock panels alongside your code. Best suited for localhost — remote URLs that block iframe embedding will show a fallback instead.",
  },
  activate(ctx) {
    if (!document.getElementById(STYLE_ID)) {
      const el = document.createElement("style");
      el.id = STYLE_ID;
      el.textContent = STYLES;
      document.head.appendChild(el);
    }
    ctx.subscriptions.push({
      dispose() {
        document.getElementById(STYLE_ID)?.remove();
      },
    });

    ctx.registerDockPanelKind({
      id: "local-web-viewer",
      component: ((props) => (
        <LocalWebViewerPanel {...props} ctx={ctx} />
      )) as React.ComponentType<DockPanelProps>,
      addMenuItem: {
        label: "New Local Web Viewer",
        icon: <Globe size={14} weight="regular" />,
        params: { title: "Web View" },
      },
    });

    ctx.registerCommand({
      id: "silo.local-web-viewer.open",
      label: "Local Web Viewer: Open",
      run: () => ctx.layout.openPanel("local-web-viewer", { title: "Web View" }),
    });

    ctx.registerCommand({
      id: "silo.local-web-viewer.openLink",
      label: "Local Web Viewer: Open Link",
      run: (...args) => {
        const target = args[0] as MenuContext["link"];
        ctx.layout.openPanel("local-web-viewer", { url: target.text });
      },
    });

    ctx.registerContextMenuItem({
      // "link", not the deprecated "terminal/link" — this fires for a link
      // anywhere it is rendered (a terminal, the Chat transcript), which is
      // the whole point of one registration. `target.source` says where it
      // came from; nothing here needs it, only the URL.
      surface: "link",
      command: "silo.local-web-viewer.openLink",
      label: "Open in Local Web Viewer",
      icon: <Globe size={14} weight="regular" />,
      when: (_, target) => target.kind === "url",
    });
  },
};
