import { expect, test } from "bun:test"
import { agentOverlayScript } from "./agent-overlay"

test("agentOverlayScript builds isolated shadow-DOM cursor, ripple and clear scripts safely", () => {
  const clickScript = agentOverlayScript({
    kind: "click",
    x: 120,
    y: 240,
    rect: { x: 100, y: 220, width: 80, height: 32 },
    label: 'Click </script> "Save"',
  })

  expect(clickScript).toContain("__onethy_agent_overlay__")
  expect(clickScript).toContain('attachShadow({ mode: "closed" })')
  expect(clickScript).toContain('"kind":"click"')
  expect(clickScript).toContain('Click </script> \\"Save\\"')

  const typeScript = agentOverlayScript({
    kind: "type",
    x: 50,
    y: 90,
    label: "Typing query...",
  })

  expect(typeScript).toContain('"kind":"type"')
  expect(typeScript).toContain('"Typing query..."')

  const clearScript = agentOverlayScript({ kind: "clear" })

  expect(clearScript).toContain('"kind":"clear"')
  expect(clearScript).toContain("if (existing) existing.remove();")
})
