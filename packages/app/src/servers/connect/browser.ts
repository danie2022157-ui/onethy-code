import { serverAddress } from "./pairing"

export function isMixedContent(page: string, address: string) {
  if (URL.parse(page)?.protocol !== "https:") return false
  const normalized = serverAddress(address)

  if (!normalized) return false
  const url = URL.parse(normalized)

  if (!url || url.protocol !== "http:") return false
  // Secure Contexts treats loopback HTTP origins as potentially trustworthy.
  const host = url.hostname.replace(/\.$/, "")

  return !(host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || /^127(?:\.\d+){3}$/.test(host))
}
