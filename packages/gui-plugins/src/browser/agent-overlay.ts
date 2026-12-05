export type AgentOverlayRect = {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export type AgentOverlayEvent = {
  readonly kind: "move" | "click" | "type" | "scroll" | "clear"
  readonly x?: number
  readonly y?: number
  readonly rect?: AgentOverlayRect
  readonly label?: string
}

/** Builds a safe page-injected script that renders an Antigravity-style closed Shadow DOM AI cursor, spotlight, ripple, and action tag. */
export function agentOverlayScript(event: AgentOverlayEvent): string {
  const payload = JSON.stringify({
    kind: event.kind,
    x: event.x,
    y: event.y,
    rect: event.rect,
    label: event.label,
  })

  return `(() => {
  const evt = ${payload};
  const HOST_ID = "__onethy_agent_overlay__";
  const existing = document.getElementById(HOST_ID);
  if (evt.kind === "clear") {
    if (existing) existing.remove();
    return;
  }

  let state = window.__onethyOverlayState;
  if (!existing || !state) {
    if (existing) existing.remove();
    const host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;";
    const shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = \`
      @keyframes onethy-ripple {
        0% { transform: translate(-50%, -50%) scale(0.35); opacity: 0.95; }
        100% { transform: translate(-50%, -50%) scale(2.6); opacity: 0; }
      }
      .spotlight {
        position: fixed;
        border: 2px solid rgba(56, 189, 248, 0.92);
        background: rgba(56, 189, 248, 0.12);
        border-radius: 6px;
        box-shadow: 0 0 0 1px rgba(14, 165, 233, 0.25), 0 0 18px rgba(56, 189, 248, 0.28);
        transition: all 180ms cubic-bezier(0.22, 1, 0.36, 1);
        opacity: 0;
      }
      .cursor {
        position: fixed;
        top: 0;
        left: 0;
        transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;
        filter: drop-shadow(0 3px 8px rgba(0, 0, 0, 0.45));
        opacity: 0;
      }
      .pill {
        position: fixed;
        padding: 3px 8px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.92);
        color: #e0f2fe;
        border: 1px solid rgba(56, 189, 248, 0.45);
        font: 500 11px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        letter-spacing: 0.01em;
        white-space: nowrap;
        max-width: 240px;
        overflow: hidden;
        text-overflow: ellipsis;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
        transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;
        opacity: 0;
      }
      .ripple {
        position: fixed;
        width: 26px;
        height: 26px;
        border-radius: 999px;
        border: 2px solid rgba(56, 189, 248, 0.95);
        background: rgba(56, 189, 248, 0.2);
        animation: onethy-ripple 520ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
      }
    \`;
    const spotlight = document.createElement("div");
    spotlight.className = "spotlight";
    const cursor = document.createElement("div");
    cursor.className = "cursor";
    cursor.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M5 3L19 11.5L12 13.5L9.5 20L5 3Z" fill="#38bdf8" stroke="#0f172a" stroke-width="1.8" stroke-linejoin="round"/></svg>';
    const pill = document.createElement("div");
    pill.className = "pill";
    shadow.append(style, spotlight, cursor, pill);
    (document.documentElement || document.body).appendChild(host);
    state = { host, shadow, spotlight, cursor, pill, timer: 0 };
    window.__onethyOverlayState = state;
  }

  clearTimeout(state.timer);

  if (evt.rect && evt.rect.width > 0 && evt.rect.height > 0) {
    state.spotlight.style.left = evt.rect.x + "px";
    state.spotlight.style.top = evt.rect.y + "px";
    state.spotlight.style.width = evt.rect.width + "px";
    state.spotlight.style.height = evt.rect.height + "px";
    state.spotlight.style.opacity = "1";
  } else {
    state.spotlight.style.opacity = "0";
  }

  const x = typeof evt.x === "number" ? evt.x : evt.rect ? evt.rect.x + evt.rect.width / 2 : 24;
  const y = typeof evt.y === "number" ? evt.y : evt.rect ? evt.rect.y + evt.rect.height / 2 : 24;
  state.cursor.style.transform = "translate(" + Math.round(x) + "px," + Math.round(y) + "px)";
  state.cursor.style.opacity = "1";

  if (evt.label) {
    state.pill.textContent = evt.label;
    const pillX = Math.max(8, Math.min(window.innerWidth - 180, Math.round(x + 14)));
    const pillY = Math.max(8, Math.min(window.innerHeight - 32, Math.round(y + 18)));
    state.pill.style.transform = "translate(" + pillX + "px," + pillY + "px)";
    state.pill.style.opacity = "1";
  } else {
    state.pill.style.opacity = "0";
  }

  if (evt.kind === "click") {
    const ripple = document.createElement("div");
    ripple.className = "ripple";
    ripple.style.left = Math.round(x) + "px";
    ripple.style.top = Math.round(y) + "px";
    state.shadow.appendChild(ripple);
    setTimeout(() => ripple.remove(), 560);
  }

  state.timer = setTimeout(() => {
    state.spotlight.style.opacity = "0";
    state.cursor.style.opacity = "0";
    state.pill.style.opacity = "0";
  }, 1600);
})();`
}
