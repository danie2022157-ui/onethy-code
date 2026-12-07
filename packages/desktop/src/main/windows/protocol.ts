import { net, protocol } from "electron"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { documentPolicyHeader, jsCallStacksDocumentPolicy } from "./headers"
import { rendererHost, rendererProtocol, resolveRendererRoot } from "./scheme"

/** What a renderer protocol problem is about: the request, and the file or failure behind it. */
export type ProtocolDetails = {
  readonly url: string
  readonly file?: string
  readonly status?: number
  readonly statusText?: string
  readonly error?: Error | string
}

export type ProtocolReport = (level: "warning" | "error", message: string, data: ProtocolDetails) => void

// The entry module registers the handler the moment the first window exists, before logging is up,
// so problems go to the console until the logging layer installs a reporter.
let report: ProtocolReport = (level, message, data) => console[level === "error" ? "error" : "warn"](message, data)

export function setProtocolReporter(reporter: ProtocolReport) {
  report = reporter
}

// Requests in flight and when the last one arrived. The entry module holds the main bundle back
// until the renderer's initial burst of asset requests has been answered, because this handler
// runs on the main thread and a 100 ms module evaluation would otherwise sit between the renderer
// and its HTML.
let inflight = 0

let served = 0

let lastRequest = 0

export function rendererAssetsServed(options: { quietMs: number; capMs: number }) {
  const start = Date.now()

  return new Promise<void>((resolve) => {
    const check = () => {
      const now = Date.now()

      if (now - start >= options.capMs) return resolve()

      if (served > 0 && inflight === 0 && now - lastRequest >= options.quietMs) return resolve()
      setTimeout(check, 5)
    }

    check()
  })
}

export function registerRendererProtocol(rendererRoot: string) {
  if (protocol.isProtocolHandled(rendererProtocol)) return

  const target = resolveRendererRoot(rendererRoot)
  if (target.overlayCommit) {
    report("warning", "renderer commit overlay enabled", {
      url: `${rendererProtocol}://${rendererHost}/`,
      file: target.root,
      statusText: target.overlayCommit,
    })
  }

  protocol.handle(rendererProtocol, async (request) => {
    inflight++
    lastRequest = Date.now()

    try {
      return await serve(request, target.root, target.fallbackRoot)
    } finally {
      inflight--
      served++
    }
  })
}

async function fetchFromRoot(request: Request, root: string, pathname: string) {
  const file = path.resolve(root, `.${pathname}`)
  const rel = path.relative(root, file)

  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    report("warning", "rejected path", { url: request.url, file })
    return { file, response: new Response("Not found", { status: 404 }), error: undefined as unknown }
  }

  try {
    const range = request.headers.get("range")
    const response = await net.fetch(pathToFileURL(file).toString(), { headers: range ? { range } : undefined })
    return { file, response, error: undefined as unknown }
  } catch (error) {
    return { file, response: undefined, error }
  }
}

async function serve(request: Request, rendererRoot: string, fallbackRoot?: string) {
  const url = new URL(request.url)

  if (url.host !== rendererHost) {
    report("warning", "rejected host", { url: request.url })

    return new Response("Not found", { status: 404 })
  }

  const pathname = decodeURIComponent(url.pathname)
  const primary = await fetchFromRoot(request, rendererRoot, pathname)

  if (primary.response && primary.response.status < 400) {
    return addDocumentPolicy(primary.response, primary.file)
  }

  if (fallbackRoot && fallbackRoot !== rendererRoot) {
    report("warning", "renderer overlay fallback to bundled app.asar", {
      url: request.url,
      file: primary.file,
      status: primary.response?.status,
      statusText: primary.response?.statusText,
      error: primary.error instanceof Error ? primary.error : primary.error ? String(primary.error) : undefined,
    })

    const fallback = await fetchFromRoot(request, fallbackRoot, pathname)
    if (fallback.response) {
      if (fallback.response.status >= 400) {
        report("error", "fetch failed", {
          url: request.url,
          file: fallback.file,
          status: fallback.response.status,
          statusText: fallback.response.statusText,
        })
      }
      return addDocumentPolicy(fallback.response, fallback.file)
    }

    report("error", "fetch error", {
      url: request.url,
      file: fallback.file,
      error: fallback.error instanceof Error ? fallback.error : String(fallback.error),
    })
    return new Response("Not found", { status: 404 })
  }

  if (primary.response) {
    report("error", "fetch failed", {
      url: request.url,
      file: primary.file,
      status: primary.response.status,
      statusText: primary.response.statusText,
    })
    return addDocumentPolicy(primary.response, primary.file)
  }

  report("error", "fetch error", {
    url: request.url,
    file: primary.file,
    error: primary.error instanceof Error ? primary.error : String(primary.error),
  })

  return new Response("Not found", { status: 404 })
}

function addDocumentPolicy(response: Response, file: string) {
  if (!file.toLowerCase().endsWith(".html")) return response
  const headers = new Headers(response.headers)
  headers.set(documentPolicyHeader, jsCallStacksDocumentPolicy)

  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}
