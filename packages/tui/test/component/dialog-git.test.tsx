/** @jsxImportSource @opentui/solid */
import { testRender } from "@opentui/solid"
import { expect, test } from "bun:test"
import { onMount } from "solid-js"
import { DialogGit } from "../../src/component/dialog-git"
import { ConfigProvider } from "../../src/config"
import { ClientProvider } from "../../src/context/client"
import { DataProvider } from "../../src/context/data"
import { Keymap } from "../../src/context/keymap"
import { LocationProvider } from "../../src/context/location"
import { RouteProvider } from "../../src/context/route"
import { ThemeProvider } from "../../src/context/theme"
import { DialogProvider, useDialog } from "../../src/ui/dialog"
import { ToastProvider } from "../../src/ui/toast"
import { emptyThemeSource, tmpdir } from "../fixture/fixture"
import { createApi, createEventStream, createFetch, json } from "../fixture/tui-client"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"

function createGitFixtureApi(opts?: {
  isRepo?: boolean
  onPost?: (pathname: string, body: unknown) => void
}) {
  const isRepo = opts?.isRepo ?? true
  return createApi(
    createFetch(async (url, request) => {
      if (request.method === "POST") {
        const body = await request.clone().json().catch(() => undefined)
        opts?.onPost?.(url.pathname, body)
        return json({ location: { directory: "/repo" }, data: { ok: true } })
      }
      if (url.pathname === "/api/experimental/git/summary") {
        return json({
          location: { directory: "/repo" },
          data: isRepo
            ? {
                isRepo: true,
                root: "/repo",
                branch: "main",
                detached: false,
                unborn: false,
                upstream: "origin/main",
                ahead: 2,
                behind: 1,
                staged: [{ path: "src/staged.ts", code: "A", staged: true, untracked: false, conflicted: false, additions: 5, deletions: 0 }],
                unstaged: [{ path: "src/app.ts", code: "M", staged: false, untracked: false, conflicted: false, additions: 3, deletions: 1 }],
                conflicted: [],
                stashCount: 1,
              }
            : {
                isRepo: false,
                branch: null,
                detached: false,
                unborn: false,
                ahead: 0,
                behind: 0,
                staged: [],
                unstaged: [],
                conflicted: [],
                stashCount: 0,
              },
        })
      }
      if (url.pathname === "/api/experimental/git/log") {
        return json({
          location: { directory: "/repo" },
          data: [
            {
              hash: "1111111111111111111111111111111111111111",
              shortHash: "1111111",
              parents: [],
              authorName: "Alice",
              authorEmail: "alice@example.com",
              date: 1730000000000,
              subject: "feat(git): initial commit",
              refs: ["HEAD -> main"],
            },
          ],
        })
      }
      if (url.pathname === "/api/experimental/git/branches") {
        return json({
          location: { directory: "/repo" },
          data: [
            {
              name: "main",
              current: true,
              remote: false,
              upstream: "origin/main",
              ahead: 2,
              behind: 1,
            },
            {
              name: "feat/demo",
              current: false,
              remote: false,
              ahead: 0,
              behind: 0,
            },
          ],
        })
      }
      if (url.pathname === "/api/experimental/git/stashes") {
        return json({
          location: { directory: "/repo" },
          data: [
            {
              index: 0,
              ref: "stash@{0}",
              branch: "main",
              message: "WIP local test",
              date: 1730000000000,
            },
          ],
        })
      }
      if (url.pathname === "/api/experimental/git/remotes") {
        return json({
          location: { directory: "/repo" },
          data: [
            {
              name: "origin",
              fetchUrl: "https://github.com/org/repo.git",
              pushUrl: "https://github.com/org/repo.git",
            },
          ],
        })
      }
      return undefined
    }, createEventStream()).fetch,
  )
}

async function renderGitDialog(width: number, opts?: { isRepo?: boolean; onPost?: (path: string, body: unknown) => void }) {
  const temporary = await tmpdir()
  const api = createGitFixtureApi(opts)

  function OpenDialog() {
    const dialog = useDialog()
    onMount(() => dialog.replace(() => <DialogGit />))
    return null
  }

  const app = await testRender(
    () => (
      <TestTuiContexts directory={temporary.path} paths={{ state: temporary.path }}>
        <ConfigProvider config={createTuiResolvedConfig()}>
          <RouteProvider initialRoute={{ type: "home" }}>
            <ClientProvider api={api}>
              <DataProvider directory={temporary.path}>
                <LocationProvider>
                  <ThemeProvider mode="dark" source={emptyThemeSource}>
                    <Keymap.Provider>
                      <ToastProvider>
                        <DialogProvider>
                          <OpenDialog />
                        </DialogProvider>
                      </ToastProvider>
                    </Keymap.Provider>
                  </ThemeProvider>
                </LocationProvider>
              </DataProvider>
            </ClientProvider>
          </RouteProvider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { width, height: 24, kittyKeyboard: true },
  )

  return { app, temporary }
}

for (const width of [44, 100]) {
  test(`renders Git status, switches tabs, and triggers stage/unstage at ${width} columns`, async () => {
    const posts: { path: string; body: unknown }[] = []
    const { app, temporary } = await renderGitDialog(width, {
      onPost: (path, body) => posts.push({ path, body }),
    })

    try {
      app.renderer.start()
      await app.waitForFrame((frame) => frame.includes("src/staged.ts") && frame.includes("src/app.ts"))
      const statusFrame = app.captureCharFrame()
      expect(statusFrame).toContain("main (↑2 ↓1)")

      app.mockInput.pressKey("s")
      await app.waitFor(() => posts.some((item) => item.path === "/api/experimental/git/unstage"))

      app.mockInput.pressKey("2")
      await app.waitForFrame((frame) => frame.includes("1111111") && frame.includes("feat(git): initial commit"))

      app.mockInput.pressKey("3")
      await app.waitForFrame((frame) => frame.includes("feat/demo"))

      app.mockInput.pressKey("4")
      await app.waitForFrame((frame) => frame.includes("stash@{0}") && frame.includes("WIP local test"))

      app.mockInput.pressKey("5")
      await app.waitForFrame((frame) => frame.includes("origin") && frame.includes("repo.git"))
      if (width >= 100) {
        expect(app.captureCharFrame()).toContain("https://github.com/org/repo.git")
      }
    } finally {
      app.renderer.destroy()
      await temporary[Symbol.asyncDispose]()
    }
  })
}

test("offers Git repository initialization when workspace has no repo", async () => {
  const posts: string[] = []
  const { app, temporary } = await renderGitDialog(80, {
    isRepo: false,
    onPost: (path) => posts.push(path),
  })

  try {
    app.renderer.start()
    await app.waitForFrame((frame) => frame.includes("not a Git repository"))
    app.mockInput.pressKey("i")
    await app.waitFor(() => posts.some((path) => path.endsWith("/vcs/init") || path.endsWith("/init")))
  } finally {
    app.renderer.destroy()
    await temporary[Symbol.asyncDispose]()
  }
})
