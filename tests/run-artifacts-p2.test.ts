import { describe, expect, test } from "bun:test"
import { renderMarkdown } from "../src/renderer/state/markdown.ts"
import { BlobCache, BlobHandles, serveBlob } from "../src/main/blob-handles.ts"
import { blobUrl } from "../src/shared/attachments.ts"

// 1x1 valid PNG bytes
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
  0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
])

describe("controlled markdown artifact images", () => {
  test("renders artifact: references for published images and blocks external URLs", () => {
    const handle = "handle000000000000000001"
    const map = new Map([["chart.png", { handle, name: "chart.png" }]])
    const html = renderMarkdown(
      "Look:\n\n![Sales Chart](artifact:chart.png)\n\n![External](https://evil.example/pixel.png)\n\n<script>alert(1)</script>",
      map,
    )
    expect(html).toContain(`src="${blobUrl(handle)}"`)
    expect(html).toContain(`data-artifact-handle="${handle}"`)
    expect(html).toContain(`alt="Sales Chart"`)
    expect(html).not.toContain("https://evil.example/pixel.png")
    expect(html).toContain("[image: External]")
    expect(html).not.toContain("<script>")
  })
})

describe("serveBlob for run artifacts and safe SVG rasterization", () => {
  test("serves sniffed PNG artifacts and rasterizes SVG without ever returning raw SVG", async () => {
    const handles = new BlobHandles()
    const cache = new BlobCache()
    const owner = {}
    const pngHandle = handles.mintArtifact(owner, {
      botId: "voxloom", runId: "run-1", revisionId: "rev-png",
      name: "out.png", size: PNG.length, mediaType: "image/png", sha256: "a".repeat(64),
    })
    const svgHandle = handles.mintArtifact(owner, {
      botId: "voxloom", runId: "run-1", revisionId: "rev-svg",
      name: "diagram.svg", size: 64, mediaType: "image/svg+xml", sha256: "b".repeat(64),
    })
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    let rasterCalls = 0
    const deps = {
      handles,
      cache,
      fetch: async () => new Uint8Array(),
      fetchArtifact: async (ref: { revisionId: string }) => (ref.revisionId === "rev-png" ? PNG : svgBytes),
      rasterizeSvg: async () => { rasterCalls += 1; return PNG },
    }
    const rPng = await serveBlob({ url: blobUrl(pngHandle), method: "GET" }, deps)
    expect(rPng.status).toBe(200)
    expect(rPng.headers.get("content-type")).toBe("image/png")

    const rSvg = await serveBlob({ url: blobUrl(svgHandle), method: "GET" }, deps)
    expect(rSvg.status).toBe(200)
    expect(rSvg.headers.get("content-type")).toBe("image/png")
    expect(rasterCalls).toBe(1)

    // Without a rasterizer, raw SVG is strictly refused with 415
    const { rasterizeSvg: _drop, ...noRasterDeps } = deps
    const rSvgRefused = await serveBlob({ url: blobUrl(svgHandle), method: "GET" }, { ...noRasterDeps, cache: new BlobCache() })
    expect(rSvgRefused.status).toBe(415)
  })
})
