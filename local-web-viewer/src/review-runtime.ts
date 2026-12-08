/**
 * The review runtime — the half of the commenting UI that lives *inside* the
 * page being reviewed.
 *
 * Why in the page rather than in the panel: everything that makes this feel
 * right depends on being in the same coordinate space and scroll container as
 * the content. A pin drawn in the host drifts the instant the page scrolls
 * (the bridge reports no scroll event), a bubble drawn in the host can never
 * open exactly where you clicked, and the host cannot change the cursor
 * inside a cross-origin frame at all. In the page, all three are free.
 *
 * It is delivered by `frame.exec()`, which evaluates in the page, so this
 * module is a **source string** rather than imported code. That is the cost
 * of the approach, and the reason the geometry lives next door in
 * `review-anchor.ts` where it can be tested properly.
 *
 * Talking back to the panel reuses the one channel a page has — a `silo:`
 * URL opened in a new browsing context, which surfaces on
 * `WebFrame.onNewWindow`. See `page-actions.ts`.
 *
 * Modelled on Scribe's `proof-runtime`, which solved this for design proofs:
 * pins anchored to an element plus a fraction, and a bubble animated open
 * with `@starting-style`.
 */

/** The global the panel drives the runtime through, inside the frame. */
export const RUNTIME_GLOBAL = "__siloReview";

/** Scheme + host the runtime posts back on, matching `parseReviewMessage`. */
export const REVIEW_SCHEME = "silo://review";

/**
 * The runtime's source, as an expression `exec` can evaluate.
 *
 * Re-running it is safe and is how the panel recovers after a navigation:
 * the old instance tears its own DOM down first.
 */
export function reviewRuntimeSource(accent: string): string {
  // JSON.stringify so a theme colour can never break out of the string.
  return `(function(){
var G = ${JSON.stringify(RUNTIME_GLOBAL)};
if (window[G] && window[G].destroy) { try { window[G].destroy(); } catch (e) {} }

var ACCENT = ${JSON.stringify(accent)};
var pins = {};          // id -> { anchor, n, el, bubble, comment }
var armed = false;
var openId = null;

// A chat bubble, drawn as a cursor. 28px so it reads at pointer size, with
// a hotspot at the bubble's tail — the point you are actually aiming.
var CURSOR =
  "url(\\"data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28">' +
    '<path d="M24 16.5a3 3 0 0 1-3 3H10l-5 4.5V6a3 3 0 0 1 3-3h13a3 3 0 0 1 3 3z" ' +
    'fill="' + ACCENT + '" stroke="white" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<circle cx="10" cy="11" r="1.4" fill="white"/><circle cx="14.5" cy="11" r="1.4" fill="white"/>' +
    '<circle cx="19" cy="11" r="1.4" fill="white"/></svg>'
  ) + "\\") 5 23, crosshair";

var style = document.createElement("style");
style.textContent = [
  '.__sr-pin{position:absolute;z-index:2147483600;width:22px;height:22px;margin:-11px 0 0 -11px;',
  'display:flex;align-items:center;justify-content:center;border-radius:999px 999px 999px 2px;',
  'background:' + ACCENT + ';color:#fff;font:600 11px/1 ui-sans-serif,system-ui,sans-serif;',
  'box-shadow:0 1px 3px rgb(0 0 0/.35);cursor:pointer;border:1.5px solid #fff;',
  'transition:transform 140ms ease,box-shadow 140ms ease}',
  '.__sr-pin:hover,.__sr-pin.__sr-hot{transform:scale(1.25)}',
  '.__sr-pin.__sr-hot{box-shadow:0 0 0 4px ' + ACCENT + '55,0 1px 3px rgb(0 0 0/.35)}',
  // The expand/collapse. Driven off [hidden] alone so no code has to know
  // the animation exists; allow-discrete + @starting-style animate both ways.
  '.__sr-bub{position:absolute;z-index:2147483601;width:244px;transform-origin:top left;',
  'background:#1b2430;color:#eaeef5;border-radius:8px;padding:9px;',
  'box-shadow:0 8px 28px rgb(0 0 0/.4);font:13px/1.45 ui-sans-serif,system-ui,sans-serif;',
  'transition:opacity 170ms ease,transform 170ms ease,display 170ms allow-discrete}',
  '.__sr-bub[hidden]{display:none;opacity:0;transform:translateY(-4px) scale(.96)}',
  '@starting-style{.__sr-bub:not([hidden]){opacity:0;transform:translateY(-4px) scale(.96)}}',
  '.__sr-bub textarea{width:100%;box-sizing:border-box;min-height:58px;resize:none;',
  'background:#0e131c;color:#eaeef5;border:1px solid #2a3443;border-radius:5px;',
  'padding:6px 7px;font:inherit;font-size:12.5px}',
  '.__sr-bub textarea:focus{outline:2px solid ' + ACCENT + ';outline-offset:-1px}',
  '.__sr-bub p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}',
  '.__sr-row{display:flex;justify-content:flex-end;gap:6px;margin-top:7px}',
  '.__sr-row button{font:inherit;font-size:12px;padding:4px 10px;border-radius:5px;cursor:pointer;',
  'border:1px solid #2a3443;background:transparent;color:#eaeef5}',
  '.__sr-row button.__sr-go{background:' + ACCENT + ';border-color:' + ACCENT + ';color:#fff;font-weight:500}',
  // The element a comment is about, outlined. An outline rather than a
  // border so it never takes layout space or nudges the page, and
  // pointer-events:none so it can sit over the thing it is describing.
  '.__sr-box{position:absolute;z-index:2147483599;pointer-events:none;border-radius:2px;',
  'outline:2px solid ' + ACCENT + ';outline-offset:1px;background:' + ACCENT + '14;',
  'transition:opacity 120ms ease}',
  '.__sr-box[hidden]{display:none}',
  '.__sr-hint{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:2147483602;',
  'background:#1b2430;color:#eaeef5;border-radius:999px;padding:6px 14px;',
  'font:12px ui-sans-serif,system-ui,sans-serif;box-shadow:0 4px 16px rgb(0 0 0/.4);pointer-events:none}',
  '@media (prefers-reduced-motion:reduce){.__sr-pin,.__sr-bub{transition:none}}',
].join("");
var layer = document.createElement("div");
layer.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;z-index:2147483600";

// The panel re-injects on every fresh document, and the first navigation
// event can arrive before <body> exists — frameworks call replaceState
// while booting. Appending blind would throw and leave the page with no
// pins at all, so attach when there is something to attach to, and
// re-measure once the document has finished arriving.
function attach() {
  (document.head || document.documentElement).appendChild(style);
  (document.body || document.documentElement).appendChild(layer);
  placeAll();
}
if (document.body) attach();
else document.addEventListener("DOMContentLoaded", attach);
// Late images and webfonts move things; one more pass at load costs
// nothing and stops a pin sitting where its element used to be.
window.addEventListener("load", placeAll);

// A page that builds itself after load — fetches its data, renders, or
// switches its own tabs — would otherwise leave pins permanently hidden,
// because their elements did not exist at the moment we measured. This is
// the common case, not an edge one: the first thing this was used on
// renders everything from a fetch. Coalesced to one pass per frame so a
// chatty page cannot turn this into a layout loop.
var pending = false;
var observer = new MutationObserver(function (records) {
  // Ignore our own writes. Placing a pin sets its style, which is itself a
  // mutation — without this the observer re-triggers on every frame it
  // caused, and the page pays for a layout pass forever.
  var ours = true;
  for (var i = 0; i < records.length; i++) {
    if (!layer.contains(records[i].target)) { ours = false; break; }
  }
  if (ours || pending) return;
  pending = true;
  requestAnimationFrame(function () { pending = false; placeAll(); });
});
observer.observe(document.documentElement, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["hidden", "style", "class"],
});

var hint = null;

// The outline that shows which element a comment is (or would be) about.
// One box reused for every purpose — while arming, hovering a pin, or
// hovering a row in the rail — because only one can ever be meaningful.
var box = document.createElement("div");
box.className = "__sr-box";
box.hidden = true;
layer.appendChild(box);
var boxEl = null;

function showBox(el) {
  if (!el || el.nodeType !== 1 || el === document.body || el === document.documentElement) {
    return hideBox();
  }
  boxEl = el;
  var r = el.getBoundingClientRect();
  box.style.left = (window.scrollX + r.left) + "px";
  box.style.top = (window.scrollY + r.top) + "px";
  box.style.width = r.width + "px";
  box.style.height = r.height + "px";
  box.hidden = false;
}

function hideBox() {
  boxEl = null;
  box.hidden = true;
}

/** Re-measure the outline where it is already showing — scroll, resize. */
function placeBox() {
  if (!boxEl || box.hidden) return;
  if (!boxEl.isConnected) return hideBox();
  showBox(boxEl);
}

/** The element a pin is about, or null when it has gone from the page. */
function elementFor(pin) {
  try { return document.querySelector(pin.anchor.selector); } catch (e) { return null; }
}

function post(params) {
  try { window.open(${JSON.stringify(REVIEW_SCHEME)} + "?" + params); } catch (e) {}
}

function selectorFor(el) {
  if (el.id) return "#" + CSS.escape(el.id);
  var steps = [], cur = el;
  while (cur && steps.length < 4) {
    if (cur.id) { steps.unshift("#" + CSS.escape(cur.id)); break; }
    var tag = cur.tagName.toLowerCase();
    if (tag === "body" || tag === "html") { steps.unshift(tag); break; }
    var p = cur.parentElement;
    var same = p ? Array.prototype.filter.call(p.children, function (c) {
      return c.tagName === cur.tagName;
    }) : [];
    steps.unshift(same.length > 1 ? tag + ":nth-of-type(" + (same.indexOf(cur) + 1) + ")" : tag);
    cur = p;
  }
  return steps.join(" > ");
}

function place(pin) {
  var el = null;
  try { el = document.querySelector(pin.anchor.selector); } catch (e) {}
  // An element that has gone (a route change, a re-render) leaves its pin
  // in the panel but takes it off the page — better than stranding it at 0,0.
  if (!el) { pin.el.style.display = "none"; return; }
  var r = el.getBoundingClientRect();
  // Present but not rendered — inside a tab panel the page is hiding, or
  // not laid out yet. Pinning it would stack the pin at the document's
  // top-left corner, which looks like a bug; hiding it means the pin
  // reappears the moment its element does.
  if (r.width === 0 && r.height === 0) { pin.el.style.display = "none"; return; }
  pin.el.style.display = "";
  var x = window.scrollX + r.left + r.width * pin.anchor.x;
  var y = window.scrollY + r.top + r.height * pin.anchor.y;
  pin.el.style.left = x + "px";
  pin.el.style.top = y + "px";
  if (pin.bubble) { pin.bubble.style.left = (x + 14) + "px"; pin.bubble.style.top = (y + 10) + "px"; }
}

function placeAll() {
  Object.keys(pins).forEach(function (id) { place(pins[id]); });
  placeBox();
}
window.addEventListener("scroll", placeAll, true);
window.addEventListener("resize", placeAll);

function closeBubble(id) {
  var pin = pins[id];
  if (!pin || !pin.bubble) return;
  pin.bubble.hidden = true;
  if (openId === id) { openId = null; hideBox(); }
}

function makeBubble(pin, draft) {
  var b = document.createElement("div");
  b.className = "__sr-bub";
  b.hidden = true;
  layer.appendChild(b);
  pin.bubble = b;
  render(pin, draft);
  return b;
}

function render(pin, editing) {
  var b = pin.bubble;
  b.textContent = "";
  if (editing) {
    var ta = document.createElement("textarea");
    ta.placeholder = "What should change here?";
    ta.value = pin.comment || "";
    var row = document.createElement("div");
    row.className = "__sr-row";
    var cancel = document.createElement("button");
    cancel.textContent = "Cancel";
    var save = document.createElement("button");
    save.textContent = "Add";
    save.className = "__sr-go";
    row.appendChild(cancel); row.appendChild(save);
    b.appendChild(ta); b.appendChild(row);
    function commit() {
      var v = ta.value.trim();
      if (!v) return;
      pin.comment = v;
      post("id=" + encodeURIComponent(pin.id) + "&kind=add" +
           "&text=" + encodeURIComponent(v) +
           "&selector=" + encodeURIComponent(pin.anchor.selector) +
           "&x=" + pin.anchor.x + "&y=" + pin.anchor.y +
           "&label=" + encodeURIComponent(pin.label || ""));
      render(pin, false);
      closeBubble(pin.id);
    }
    function abandon() {
      closeBubble(pin.id);
      // A pin with nothing in it is noise, not a comment.
      if (!pin.comment) removePin(pin.id);
    }
    save.onclick = commit;
    cancel.onclick = abandon;
    ta.onkeydown = function (e) {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); commit(); }
      else if (e.key === "Escape") { e.preventDefault(); abandon(); }
    };
    setTimeout(function () { ta.focus(); }, 30);
  } else {
    var p = document.createElement("p");
    p.textContent = pin.comment || "";
    b.appendChild(p);
  }
}

function removePin(id) {
  var pin = pins[id];
  if (!pin) return;
  if (pin.bubble) pin.bubble.remove();
  pin.el.remove();
  delete pins[id];
  post("id=" + encodeURIComponent(id) + "&kind=remove");
}

function addPin(id, n, anchor, label, comment) {
  var el = document.createElement("div");
  el.className = "__sr-pin";
  el.textContent = String(n);
  el.onclick = function (e) {
    e.preventDefault(); e.stopPropagation();
    api.open(openId === id ? null : id);
  };
  el.onmouseenter = function () {
    if (!armed) showBox(elementFor(pins[id]));
    post("id=" + encodeURIComponent(id) + "&kind=enter");
  };
  el.onmouseleave = function () {
    if (!armed) hideBox();
    post("id=" + encodeURIComponent(id) + "&kind=leave");
  };
  layer.appendChild(el);
  var pin = { id: id, n: n, anchor: anchor, el: el, bubble: null, comment: comment || "", label: label || "" };
  pins[id] = pin;
  place(pin);
  return pin;
}

function onArmedClick(e) {
  if (!armed) return;
  if (e.target && e.target.closest && e.target.closest(".__sr-pin,.__sr-bub")) return;
  e.preventDefault(); e.stopPropagation();
  var el = e.target;
  if (!el || el.nodeType !== 1) return;
  var r = el.getBoundingClientRect();
  var anchor = {
    selector: selectorFor(el),
    x: r.width > 0 ? Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) : 0,
    y: r.height > 0 ? Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) : 0,
  };
  var id = "p" + Date.now() + Math.floor(Math.random() * 1000);
  var n = Object.keys(pins).length + 1;
  var label = (el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 200);
  var pin = addPin(id, n, anchor, label, "");
  // Keep the outline on the element being commented on while the bubble is
  // open — it is the subject of what you are about to write.
  showBox(el);
  makeBubble(pin, true);
  api.arm(false);
  api.open(id, true);
}
document.addEventListener("click", onArmedClick, true);

// Arming turns the page into a target, so show what each click would
// capture. This is the comment's context, not decoration: the outlined
// element is exactly the one whose selector and text go to the agent.
function onArmedMove(e) {
  if (!armed) return;
  var t = e.target;
  if (t && t.closest && t.closest(".__sr-pin,.__sr-bub")) return hideBox();
  showBox(t);
}
document.addEventListener("mousemove", onArmedMove, true);

var api = {
  // Put a pin back that the panel already knows about — a reload, or a
  // review carried across a restart. Idempotent: re-adding an id replaces it.
  restore: function (c) {
    if (pins[c.id]) api.remove(c.id);
    addPin(c.id, c.n, c.anchor, "", c.comment || "");
  },
  arm: function (on) {
    armed = !!on;
    document.body.style.cursor = armed ? CURSOR : "";
    if (armed && !hint) {
      hint = document.createElement("div");
      hint.className = "__sr-hint";
      hint.textContent = "Click anything to comment · Esc to stop";
      document.body.appendChild(hint);
    } else if (!armed && hint) { hint.remove(); hint = null; }
    if (!armed) hideBox();
  },
  open: function (id, editing) {
    Object.keys(pins).forEach(function (k) { if (k !== id) closeBubble(k); });
    if (!id) { openId = null; return; }
    var pin = pins[id];
    if (!pin) return;
    if (!pin.bubble) makeBubble(pin, !!editing);
    else if (!editing) render(pin, false);
    place(pin);
    pin.bubble.hidden = false;
    openId = id;
    showBox(elementFor(pin));
  },
  // Driven from the rail: light the pin *and* outline the element it is
  // about, so hovering a row in the panel shows you the thing on the page.
  hot: function (id) {
    Object.keys(pins).forEach(function (k) {
      pins[k].el.classList.toggle("__sr-hot", k === id);
    });
    if (id && pins[id]) showBox(elementFor(pins[id]));
    else hideBox();
  },
  remove: function (id) {
    var pin = pins[id];
    if (!pin) return;
    if (pin.bubble) pin.bubble.remove();
    pin.el.remove();
    delete pins[id];
    api.renumber();
  },
  clear: function () {
    Object.keys(pins).forEach(function (k) {
      if (pins[k].bubble) pins[k].bubble.remove();
      pins[k].el.remove();
    });
    pins = {}; openId = null;
  },
  renumber: function () {
    Object.keys(pins).forEach(function (k, i) {
      pins[k].n = i + 1;
      pins[k].el.textContent = String(i + 1);
    });
  },
  destroy: function () {
    api.clear();
    api.arm(false);
    document.removeEventListener("click", onArmedClick, true);
    document.removeEventListener("mousemove", onArmedMove, true);
    window.removeEventListener("scroll", placeAll, true);
    window.removeEventListener("resize", placeAll);
    window.removeEventListener("load", placeAll);
    observer.disconnect();
    layer.remove(); style.remove();
  },
};

document.addEventListener("keydown", function (e) {
  if (e.key === "Escape" && armed) { api.arm(false); post("kind=disarm"); }
}, true);

window[G] = api;
return true;
})()`;
}
