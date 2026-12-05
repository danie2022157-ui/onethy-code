import net from "node:net"
import { expect, test } from "bun:test"
import { scanLocalPorts } from "./ports"

test("scanLocalPorts detects an active TCP server on 127.0.0.1", async () => {
  const server = net.createServer()

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })

  try {
    const address = server.address()

    if (!address || typeof address === "string") throw new Error("Expected numeric port")

    const found = await scanLocalPorts([address.port], 300)

    expect(found.length).toBe(1)
    expect(found[0]?.port).toBe(address.port)
    expect(found[0]?.url).toBe(`http://localhost:${address.port}/`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
