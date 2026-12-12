import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { MobileAgentMarkdown, mobilePngSource } from "../src/qca-ui/MobileAgentMarkdown.tsx"
import { renderMarkdown } from "../src/renderer/state/markdown.ts"

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII="

test("mobile Markdown displays PNG data and leaves hosted image addresses to an explicit external link", () => {
  const markup = renderToStaticMarkup(<MobileAgentMarkdown text={`![Pixel](${png})\n\n![Chart](https://images.example/chart.svg)`} />)
  expect(markup).toContain(`src="${png}"`)
  expect(markup).toContain('data-preview="0" aria-label="View Pixel"')
  expect(markup).not.toContain('data-preview="1"')
  expect(markup).toContain('href="https://images.example/chart.svg" target="_blank" rel="noopener noreferrer"')
  expect(markup).toContain("Open image · Chart")
  expect(markup).not.toContain('src="https://')
  expect(renderMarkdown(`![Pixel](${png})`)).not.toContain("<img")
})

test("mobile zoom controls keep linked pictures as links and escape author labels", () => {
  const linked = renderToStaticMarkup(<MobileAgentMarkdown text={`[![Pixel](${png})](https://images.example/article)`} />)
  expect(linked).toContain('href="https://images.example/article"')
  expect(linked).toContain(`src="${png}"`)
  expect(linked).not.toContain("data-preview")
  const labelled = renderToStaticMarkup(<MobileAgentMarkdown text={`![A" onload="not-code](${png})`} />)
  expect(labelled).toContain('aria-label="View A&quot; onload=&quot;not-code"')
  expect(labelled).not.toContain(' onload="')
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
