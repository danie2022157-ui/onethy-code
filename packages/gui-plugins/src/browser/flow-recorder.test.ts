import { expect, test } from "bun:test"
import { generatePlaywrightTest, recorderInjectScript, summarizeRecordedFlow, type RecordedStep } from "./flow-recorder"

test("flow recorder builds safe injection script and generates valid Playwright test output", () => {
  const script = recorderInjectScript("__onethyRecordStep")

  expect(script).toContain("__onethyRecorderInstalled")
  expect(script).toContain('"__onethyRecordStep"')
  expect(script).toContain("getByTestId(")
  expect(script).toContain("getByRole(")

  const steps: RecordedStep[] = [
    { id: "1", timestamp: 1, kind: "navigate", url: "http://localhost:5173/login", label: "Navigate /login" },
    { id: "2", timestamp: 2, kind: "fill", locator: 'getByPlaceholder("Email")', value: "dev@example.com", label: "Fill Email" },
    { id: "3", timestamp: 3, kind: "check", locator: 'getByRole("checkbox", { name: "Remember" })', checked: true, label: "Check Remember" },
    { id: "4", timestamp: 4, kind: "select", locator: 'locator("#role")', value: "admin", label: "Select admin" },
    { id: "5", timestamp: 5, kind: "click", locator: 'getByRole("button", { name: "Sign in" })', label: "Click Sign in" },
    { id: "6", timestamp: 6, kind: "press", locator: 'getByRole("button", { name: "Sign in" })', key: "Enter", label: "Press Enter" },
  ]

  const code = generatePlaywrightTest(steps, { title: "login flow" })

  expect(code).toContain('import { test, expect } from "@playwright/test"')
  expect(code).toContain('test("login flow", async ({ page }) => {')
  expect(code).toContain('await page.goto("http://localhost:5173/login")')
  expect(code).toContain('await page.getByPlaceholder("Email").fill("dev@example.com")')
  expect(code).toContain('await page.getByRole("checkbox", { name: "Remember" }).check()')
  expect(code).toContain('await page.locator("#role").selectOption("admin")')
  expect(code).toContain('await page.getByRole("button", { name: "Sign in" }).click()')
  expect(code).toContain('await page.getByRole("button", { name: "Sign in" }).press("Enter")')

  const summary = summarizeRecordedFlow(steps)

  expect(summary).toContain("Recorded browser flow (6 steps):")
  expect(summary).toContain("```ts")
})
