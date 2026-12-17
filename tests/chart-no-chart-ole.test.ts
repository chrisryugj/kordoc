/**
 * chartImages: 차트가 아닌 OLE 개체(엑셀 개체 등)만 든 문서는 rhwp 문서 조판을 부르지 않는다.
 * 종전엔 OLE 개체가 하나라도 있으면 문서 전체를 조판해(차트 없는 문서 0.4초 → 2.5초) 그림 0개를 냈다.
 * rhwp 는 OLE 안 OOXMLChartContents 나 Contents 스트림이 있을 때만 차트로 그린다
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import CFB from "cfb"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { parseHwp5Document } from "../src/hwp5/parser.js"
import { parseHwpxDocument } from "../src/hwpx/parser.js"

const xls = readFileSync(new URL("./fixtures/xls/budget.xls", import.meta.url))
const excelOle = (() => { const head = Buffer.alloc(4); head.writeUInt32LE(xls.length); return Buffer.concat([head, xls]) })()
const legacy = readFileSync(new URL("./fixtures/chart-hwp5/legacy-show.hwp", import.meta.url))
const oleControl = readFileSync(new URL("./fixtures/hwpx-chart-render/ole-control.hwpx", import.meta.url))

/** HWP: BinData 의 OLE 개체를 모두 엑셀 개체로 바꾼다 */
function hwpWithExcelOle(input: Buffer): Buffer {
  const source = CFB.parse(input)
  const out = CFB.utils.cfb_new()
  const root = source.FullPaths[0]
  source.FullPaths.forEach((full: string, i: number) => {
    const entry = source.FileIndex[i]
    if (entry.type !== 2 || !entry.content || entry.name === "\x01Sh33tJ5") return
    const path = "/" + full.slice(root.length)
    CFB.utils.cfb_add(out, path, /^\/BinData\/.+\.OLE$/i.test(path) ? excelOle : Buffer.from(entry.content), { unsafe: true })
  })
  return CFB.write(out, { type: "buffer" })
}

/** HWPX: 차트 갈래를 빼고 OLE 개체만 남긴다. excel 이면 그 개체를 엑셀 개체로 */
async function hwpxOleOnly(excel: boolean): Promise<Buffer> {
  const zip = await JSZip.loadAsync(oleControl)
  const section = await zip.file("Contents/section0.xml")!.async("text")
  const oleOnly = section.replace(/<hp:switch>[\s\S]*?<hp:default>([\s\S]*?)<\/hp:default><\/hp:switch>/, "$1")
  assert.notEqual(oleOnly, section)
  zip.file("Contents/section0.xml", oleOnly)
  zip.remove("Chart/chart1.xml")
  if (excel) zip.file("BinData/ole1.ole", excelOle)
  return zip.generateAsync({ type: "nodebuffer" })
}

const arrayBuffer = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

test("HWP5: chart-free OLE objects skip document layout, chart OLE objects keep it", () => {
  assert.equal(parseHwp5Document(hwpWithExcelOle(legacy), { chartImages: true }).chartRenderBuffer, null)
  assert.notEqual(parseHwp5Document(legacy, { chartImages: true }).chartRenderBuffer, null)
})

test("HWPX: chart-free OLE objects skip document layout, chart OLE objects keep it", async () => {
  assert.equal((await parseHwpxDocument(arrayBuffer(await hwpxOleOnly(true)), { chartImages: true })).chartRenderBuffer, null)
  assert.notEqual((await parseHwpxDocument(arrayBuffer(await hwpxOleOnly(false)), { chartImages: true })).chartRenderBuffer, null)
})

test("chartImages on a chart-free OLE document gives the same result as without it", async () => {
  for (const input of [hwpWithExcelOle(legacy), await hwpxOleOnly(true)]) {
    const plain = await parse(input)
    assert.ok(plain.success)
    assert.deepEqual(await parse(input, { chartImages: true }), plain)
  }
})
