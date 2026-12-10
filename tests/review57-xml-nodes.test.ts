/**
 * 57차 리뷰: XML DOM 노드 수 상한이 없어 빈 <hp:p/> 500만 개를 넣은 55KB HWPX 가 DOM 을 다 지어 RSS 2.3GB 였다.
 * 상한(MAX_XML_NODES)을 넘으면 DOM 을 짓기 전에 던진다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { DOMParser, MAX_XML_NODES } from "../src/xml/dom.js"

test("DOMParser: 노드 수가 상한을 넘는 XML 은 DOM 을 짓지 않고 던진다", () => {
  const xml = "<r>" + "<a/>".repeat(MAX_XML_NODES) + "</r>"
  const before = process.resourceUsage().maxRSS
  assert.throws(() => new DOMParser().parseFromString(xml, "text/xml"), /XML 노드 수 초과/)
  // DOM 파싱은 동기라 최고 RSS(maxRSS, KB)로 본다. 고치기 전: 노드 200만 개를 다 지어 수백 MB 가 올랐다
  const grew = (process.resourceUsage().maxRSS - before) / 1024
  assert.ok(grew < 200, `최고 RSS +${Math.round(grew)}MB`)
})

test("DOMParser: 상한 아래 문서는 그대로 짓는다", () => {
  const doc = new DOMParser().parseFromString("<r>" + "<a>글</a>".repeat(1000) + "<!--c--></r>", "text/xml")
  assert.equal(doc.getElementsByTagName("a").length, 1000)
})

test("HWPX: 빈 hp:p 를 상한보다 많이 넣은 섹션은 DOM 을 짓지 않고 섹션 파싱 실패로 알린다", async () => {
  const zip = await JSZip.loadAsync(await markdownToHwpx("가\n\n나"))
  let sec = await zip.file("Contents/section0.xml")!.async("string")
  const at = sec.indexOf("</hp:p>") + "</hp:p>".length
  sec = sec.slice(0, at) + "<hp:p/>".repeat(MAX_XML_NODES) + sec.slice(at)
  zip.file("Contents/section0.xml", sec)
  const buf = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE", compressionOptions: { level: 9 } })
  assert.ok(buf.byteLength < 60_000)
  const before = process.resourceUsage().maxRSS
  const r = await parse(buf)
  const grew = (process.resourceUsage().maxRSS - before) / 1024
  // 섹션 하나가 깨진 문서처럼 그 섹션만 PARTIAL_PARSE 로 빼고 나머지를 읽는다
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(r.warnings?.some(w => w.code === "PARTIAL_PARSE" && /XML 노드 수 초과/.test(w.message)), JSON.stringify(r.warnings))
  // 고치기 전: 노드 200만 개를 DOM 으로 다 지었다(500만 개 55KB 면 RSS 2.3GB)
  assert.ok(grew < 400, `최고 RSS +${Math.round(grew)}MB`)
})
