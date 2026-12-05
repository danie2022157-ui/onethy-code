import { describe, expect, test } from "bun:test"
import {
  appendAuxTab,
  clampAuxWidth,
  clampLeftSidebarWidth,
  CUSTOMIZATION_SECTION_IDS,
  filePathFromAuxTab,
  isCustomizationSection,
  isFileAuxTab,
  normalizeAuxTab,
  removeAuxTab,
} from "./state"

describe("agents-window state helpers", () => {
  test("clamps sidebar and auxiliary panel widths to safe bounds", () => {
    expect(clampLeftSidebarWidth(100)).toBe(220)
    expect(clampLeftSidebarWidth(260.4)).toBe(260)
    expect(clampLeftSidebarWidth(900)).toBe(420)

    expect(clampAuxWidth(100)).toBe(320)
    expect(clampAuxWidth(450.6)).toBe(451)
    expect(clampAuxWidth(1400)).toBe(760)
  })

  test("validates all 10 customization section identifiers", () => {
    expect(CUSTOMIZATION_SECTION_IDS).toHaveLength(10)

    for (const id of CUSTOMIZATION_SECTION_IDS) {
      expect(isCustomizationSection(id)).toBe(true)
    }

    expect(isCustomizationSection("unknown")).toBe(false)
    expect(isCustomizationSection(undefined)).toBe(false)
  })

  test("normalizes built-in and file auxiliary tabs", () => {
    expect(normalizeAuxTab("changes")).toBe("files")
    expect(normalizeAuxTab("files")).toBe("files")
    expect(normalizeAuxTab("browser")).toBe("browser")
    expect(normalizeAuxTab("file:src/app.tsx")).toBe("file:src/app.tsx")
    expect(normalizeAuxTab("file:")).toBe("files")
    expect(normalizeAuxTab("invalid")).toBe("files")

    expect(isFileAuxTab("file:README.md")).toBe(true)
    expect(isFileAuxTab("files")).toBe(false)
    expect(filePathFromAuxTab("file:README.md")).toBe("README.md")
    expect(filePathFromAuxTab("files")).toBeUndefined()
  })

  test("appends and removes auxiliary tabs cleanly", () => {
    expect(appendAuxTab(["files"], "terminal")).toEqual(["files", "terminal"])
    expect(appendAuxTab(["files", "terminal"], "terminal")).toEqual(["files", "terminal"])

    expect(removeAuxTab(["files", "terminal", "browser"], "terminal", "terminal")).toEqual({
      tabs: ["files", "browser"],
      active: "browser",
      open: true,
    })

    expect(removeAuxTab(["files"], "files", "files")).toEqual({
      tabs: ["files"],
      active: "files",
      open: false,
    })
  })
})
