import { Schema } from "effect"

export const RecordedStep = Schema.Struct({
  id: Schema.String,
  timestamp: Schema.Finite,
  kind: Schema.Literals(["navigate", "click", "fill", "select", "check", "press"]),
  url: Schema.optionalKey(Schema.String),
  locator: Schema.optionalKey(Schema.String),
  value: Schema.optionalKey(Schema.String),
  checked: Schema.optionalKey(Schema.Boolean),
  key: Schema.optionalKey(Schema.String),
  label: Schema.String,
})

export type RecordedStep = typeof RecordedStep.Type

/** Returns a page script that captures click/fill/select/check/keydown events with Playwright locators. */
export function recorderInjectScript(bindingName: string): string {
  const encodedBinding = JSON.stringify(bindingName)

  return `(() => {
  const BINDING = ${encodedBinding};
  if (window.__onethyRecorderInstalled) {
    window.__onethyRecorderActive = true;
    return;
  }
  window.__onethyRecorderInstalled = true;
  window.__onethyRecorderActive = true;

  const isInsideOverlay = (el) => {
    if (!el || !(el instanceof Element)) return false;
    return Boolean(el.closest("#__onethy_agent_overlay__"));
  };

  const escapeStr = (value) => JSON.stringify(String(value));

  const accessibleName = (el) => {
    const aria = el.getAttribute("aria-label");
    if (aria && aria.trim()) return aria.trim().slice(0, 80);
    const labelText = el.labels && el.labels[0] ? el.labels[0].textContent : "";
    if (labelText && labelText.trim()) return labelText.trim().slice(0, 80);
    const text = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();
    return text.slice(0, 80);
  };

  const buildLocator = (el) => {
    const testId = el.getAttribute("data-testid") || el.getAttribute("data-test");
    if (testId) return "getByTestId(" + escapeStr(testId) + ")";

    const placeholder = el.getAttribute("placeholder");
    if (placeholder) return "getByPlaceholder(" + escapeStr(placeholder) + ")";

    const role = el.getAttribute("role") || (
      el.tagName === "BUTTON" || (el.tagName === "INPUT" && ["button", "submit", "reset"].includes(el.type))
        ? "button"
        : el.tagName === "A" && el.hasAttribute("href")
          ? "link"
          : el.tagName === "INPUT" && el.type === "checkbox"
            ? "checkbox"
            : el.tagName === "SELECT"
              ? "combobox"
              : el.tagName === "INPUT" || el.tagName === "TEXTAREA"
                ? "textbox"
                : ""
    );

    const name = accessibleName(el);
    if (role && name) return "getByRole(" + escapeStr(role) + ", { name: " + escapeStr(name) + " })";

    if (el.id) return "locator(" + escapeStr("#" + CSS.escape(el.id)) + ")";

    const tag = el.localName || "div";
    const nameAttr = el.getAttribute("name");
    if (nameAttr) return "locator(" + escapeStr(tag + '[name="' + nameAttr.replace(/"/g, '\\"') + '"]') + ")";

    return "locator(" + escapeStr(tag) + ")";
  };

  const emit = (payload) => {
    if (!window.__onethyRecorderActive) return;
    const fn = window[BINDING];
    if (typeof fn !== "function") return;
    fn(JSON.stringify({
      id: (crypto && crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random())),
      timestamp: Date.now(),
      ...payload,
    }));
  };

  const inputTimers = new WeakMap();

  document.addEventListener("click", (event) => {
    if (!window.__onethyRecorderActive) return;
    const raw = event.target;
    if (!(raw instanceof Element) || isInsideOverlay(raw)) return;
    const el = raw.closest("button, a, [role='button'], [role='link'], input, select, textarea, [data-testid]") || raw;
    if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) return;
    if (el instanceof HTMLSelectElement) return;
    if (el instanceof HTMLInputElement && !["button", "submit", "reset"].includes(el.type)) return;
    if (el instanceof HTMLTextAreaElement) return;
    const locator = buildLocator(el);
    const label = accessibleName(el) || locator;
    emit({ kind: "click", locator, label: "Click " + label });
  }, true);

  document.addEventListener("input", (event) => {
    if (!window.__onethyRecorderActive) return;
    const el = event.target;
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) || isInsideOverlay(el)) return;
    if (el instanceof HTMLInputElement && ["checkbox", "radio", "file", "button", "submit"].includes(el.type)) return;
    const prev = inputTimers.get(el);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      const locator = buildLocator(el);
      const value = el.value ?? "";
      emit({ kind: "fill", locator, value, label: "Fill " + (el.getAttribute("placeholder") || el.name || locator) });
    }, 320);
    inputTimers.set(el, timer);
  }, true);

  document.addEventListener("change", (event) => {
    if (!window.__onethyRecorderActive) return;
    const el = event.target;
    if (isInsideOverlay(el)) return;
    if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
      const locator = buildLocator(el);
      emit({
        kind: "check",
        locator,
        checked: Boolean(el.checked),
        label: (el.checked ? "Check " : "Uncheck ") + locator,
      });
      return;
    }
    if (el instanceof HTMLSelectElement) {
      const locator = buildLocator(el);
      emit({ kind: "select", locator, value: el.value, label: "Select " + el.value });
    }
  }, true);

  document.addEventListener("keydown", (event) => {
    if (!window.__onethyRecorderActive) return;
    if (!["Enter", "Escape", "Tab"].includes(event.key)) return;
    const el = event.target;
    if (!(el instanceof Element) || isInsideOverlay(el)) return;
    emit({ kind: "press", locator: buildLocator(el), key: event.key, label: "Press " + event.key });
  }, true);
})();`
}

/** Formats recorded steps into a standalone Playwright `@playwright/test` spec. */
export function generatePlaywrightTest(steps: readonly RecordedStep[], opts?: { readonly title?: string }): string {
  const title = JSON.stringify(opts?.title ?? "recorded user flow")
  const lines: string[] = [
    'import { test, expect } from "@playwright/test"',
    "",
    `test(${title}, async ({ page }) => {`,
  ]

  for (const step of steps) {
    if (step.kind === "navigate" && step.url) {
      lines.push(`  await page.goto(${JSON.stringify(step.url)})`)
      continue
    }

    const loc = step.locator ? `page.${step.locator}` : "page"

    if (step.kind === "click") {
      lines.push(`  await ${loc}.click()`)
      continue
    }

    if (step.kind === "fill") {
      lines.push(`  await ${loc}.fill(${JSON.stringify(step.value ?? "")})`)
      continue
    }

    if (step.kind === "select") {
      lines.push(`  await ${loc}.selectOption(${JSON.stringify(step.value ?? "")})`)
      continue
    }

    if (step.kind === "check") {
      lines.push(`  await ${loc}.${step.checked ? "check" : "uncheck"}()`)
      continue
    }

    if (step.kind === "press" && step.key) {
      lines.push(`  await ${loc}.press(${JSON.stringify(step.key)})`)
    }
  }

  lines.push("})")

  return lines.join("\n")
}

/** Builds a concise summary + Playwright snippet ready to attach to the AI composer. */
export function summarizeRecordedFlow(steps: readonly RecordedStep[]): string {
  const bulletSteps = steps.map((step, index) => `${index + 1}. ${step.label}`).join("\n")
  const code = generatePlaywrightTest(steps)

  return `Recorded browser flow (${steps.length} steps):\n${bulletSteps}\n\n\`\`\`ts\n${code}\n\`\`\``
}
