import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import JSZip from "jszip"

process.env.KORDOC_MAX_UNZIP_MB = "0.5"
const { parse } = await import("../src/index.js")
const input = await readFile(new URL("./fixtures/hwpx-chart-render/ole-control.hwpx", import.meta.url))

test("chart discovery and the image sweep share a single OLE entry", async () => {
  const result = await parse(input, { charts: true })
  assert.ok(result.success, result.success ? undefined : result.error)
  assert.equal(result.blocks.filter(block => block.type === "table").length, 1)
})

test("a second distinct OLE entry still counts toward the ZIP limit", async () => {
  const zip = await JSZip.loadAsync(input)
  zip.file("BinData/ole2.ole", await zip.file("BinData/ole1.ole")!.async("uint8array"))
  const result = await parse(await zip.generateAsync({ type: "nodebuffer" }), { charts: true })
  assert.equal(result.success, false)
  assert.match(result.error, /ZIP/)
})
