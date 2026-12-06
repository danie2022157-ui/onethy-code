import { Marked, type MarkedExtension } from "marked"

const localImageExtensionPattern = /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)(?:[?#][^\s]*)?$/i
const localImageMarkdownPattern = /^!\[([^\]\n]*)\]\(([^)\r\n]+)\)/

function escapeHtmlAttr(value: string) {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

const localImageWithSpacesExtension: MarkedExtension = {
  extensions: [
    {
      name: "localImageWithSpaces",
      level: "inline",
      start(src) {
        const index = src.indexOf("![")
        return index === -1 ? undefined : index
      },
      tokenizer(src) {
        const match = localImageMarkdownPattern.exec(src)
        if (!match) return
        const trimmed = match[2].trim()
        if (trimmed.startsWith("<")) return
        if (!/[ \t]/.test(trimmed)) return
        if (/\s+["'(]/.test(trimmed)) return
        if (!/^file:/i.test(trimmed) && /^[a-z][a-z\d+.-]*:/i.test(trimmed) && !/^[a-z]:[\\/]/i.test(trimmed)) {
          return
        }
        if (!localImageExtensionPattern.test(trimmed)) return
        return {
          type: "localImageWithSpaces",
          raw: match[0],
          alt: match[1],
          href: trimmed.replace(/\\/g, "/").replace(/ /g, "%20"),
        }
      },
      renderer(token) {
        const alt = typeof token.alt === "string" ? token.alt : ""
        const href = typeof token.href === "string" ? token.href : ""
        return `<img src="${escapeHtmlAttr(href)}" alt="${escapeHtmlAttr(alt)}">`
      },
    },
  ],
}

export function createMarkdownBase() {
  return new Marked(localImageWithSpacesExtension, {
    renderer: {
      link({ href, title, tokens }) {
        const titleAttr = title ? ` title="${title}"` : ""
        const text = this.parser.parseInline(tokens)

        // A fragment link points within the document, so it stays in the page.
        if (href.startsWith("#")) return `<a href="${href}"${titleAttr}>${text}</a>`

        return `<a href="${href}"${titleAttr} class="external-link" target="_blank" rel="noopener noreferrer">${text}</a>`
      },
    },
  })
}

let smallParser: Marked | undefined

export function parseSmallMarkdown(text: string) {
  // Any possible KaTeX delimiter stays on the worker, including escaped ones.
  // Dollar math needs a pair, so a lone price such as `$5` can stay on this path.
  if (text.length > 1024 || text.includes("\\(") || text.indexOf("$") !== text.lastIndexOf("$")) return

  // Ordinary prose does not need the block/inline lexer's cold regular expressions.
  // Keep every possible Markdown construct, autolink, and hard break on that lexer.
  if (
    /^[\p{L}\p{N} \t\r\n,.;:!?'"’“”()\-–—…$%]+$/u.test(text) &&
    !/(?:^|[\r\n])(?:[ \t]|\d|[-])| {2}(?:\r\n?|\n)|www\./.test(text)
  ) {
    return text
      .replace(/\r\n?/g, "\n")
      .replace(/^\n+|\n+$/g, "")
      .split(/\n{2,}/)
      .filter(Boolean)
      .map((paragraph) => `<p>${paragraph.replace(/["']/g, (value) => (value === '"' ? "&quot;" : "&#39;"))}</p>\n`)
      .join("")
  }

  const parser = (smallParser ??= createMarkdownBase())
  const paragraphs = text.replace(/\r\n?/g, "\n")

  // Inline formatting in ordinary paragraphs does not need the block lexer.
  // Any possible block opener, HTML, table, or reference definition stays on it.
  if (
    !/[<|]/.test(paragraphs) &&
    !/^(?:[ \t>\d\[\-=]|#{1,6}(?:[ \t]|$)|[`~]{3}|[+*](?:[ \t]|$)|(?:[*_][ \t]*){3,}$)/m.test(paragraphs)
  ) {
    return paragraphs
      .replace(/^\n+|\n+$/g, "")
      .split(/\n{2,}/)
      .filter(Boolean)
      .map((paragraph) => `<p>${parser.parseInline(paragraph, { async: false })}</p>\n`)
      .join("")
  }

  const tokens = parser.lexer(text)
  let code = false
  parser.walkTokens(tokens, (token) => {
    if (token.type === "code") code = true
  })

  if (code) return

  return parser.parser(tokens)
}
