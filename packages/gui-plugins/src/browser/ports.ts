import net from "node:net"

export const DEFAULT_DEV_PORTS = [3000, 3001, 4173, 4200, 4321, 5173, 5174, 5175, 6006, 8000, 8080, 8787, 9000] as const

export type LocalPortInfo = {
  readonly port: number
  readonly url: string
  readonly label: string
}

function labelForPort(port: number): string {
  if (port === 5173 || port === 5174 || port === 5175 || port === 4173) return "Vite"

  if (port === 6006) return "Storybook"

  if (port === 3000 || port === 3001) return "App"

  if (port === 4200) return "Angular"

  if (port === 4321) return "Astro"

  if (port === 8000 || port === 8080 || port === 9000) return "Server"

  if (port === 8787) return "Worker"

  return "Local"
}

function probePort(port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const socket = net.createConnection({ host: "127.0.0.1", port })

    const finish = (open: boolean) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(open)
    }

    socket.setTimeout(timeoutMs)
    socket.once("connect", () => finish(true))
    socket.once("timeout", () => finish(false))
    socket.once("error", () => finish(false))
  })
}

/** Scans common localhost development ports quickly and returns open HTTP origins for one-click preview. */
export async function scanLocalPorts(
  ports: readonly number[] = DEFAULT_DEV_PORTS,
  timeoutMs = 140,
): Promise<readonly LocalPortInfo[]> {
  const results = await Promise.all(
    ports.map(async (port) => {
      const open = await probePort(port, timeoutMs)

      if (!open) return undefined

      return {
        port,
        url: `http://localhost:${port}/`,
        label: labelForPort(port),
      }
    }),
  )

  return results.filter((item): item is LocalPortInfo => item !== undefined)
}
