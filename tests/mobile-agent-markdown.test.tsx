import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { MobileAgentMarkdown, mobilePngSource } from "../src/qca-ui/MobileAgentMarkdown.tsx"
import { renderMarkdown } from "../src/renderer/state/markdown.ts"

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII="

test("mobile Markdown displays PNG data and leaves hosted image addresses to an explicit external link", () => {
  const markup = renderToStaticMarkup(<MobileAgentMarkdown text={`![Pixel](${png})\n\n![Chart](https://images.example/chart.svg)`} />)
  expect(markup).toContain(`src="${png}"`)
  expect(markup).toContain('href="https://images.example/chart.svg" target="_blank" rel="noopener noreferrer"')
  expect(markup).toContain("Open image · Chart")
  expect(markup).not.toContain('src="https://')
  expect(renderMarkdown(`![Pixel](${png})`)).not.toContain("<img")
})

test("mobile Markdown escapes raw HTML and rejects unsupported media sources", () => {
  const markup = renderToStaticMarkup(<MobileAgentMarkdown text={[
    '<img src="https://images.example/raw.png" onerror="alert(1)">',
    "![Relative](./raw.png)",
    "![Insecure](http://images.example/raw.png)",
    "![Local](flybots-preview://arbitrary-handle)",
    "[Other scheme](mailto:user@example.org)",
  ].join("\n\n")} />)
  expect(markup).toContain("&lt;img")
  expect(markup).not.toContain("<img")
  expect(markup).not.toContain("href=")
  expect(mobilePngSource("data:image/png;base64,iVBORw0KGgoAAAA")).toBeUndefined()
})
