/**
 * 57차 리뷰: 엑셀 OLE 개체·차트 파트 하나를 본문이 여러 번 가리키면(charts 옵션) 개체 표를 참조마다 다시 냈다.
 * 시험 크기는 고치기 전 코드에서도 1GB 안에서 끝나도록 작게 잡았다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { xls, label } from "./review56-amp-build.js"
import { packHwp5, para, utf16, rec, ctrlChar, ctrlIdBytes } from "./review52-h2x.js"

/** 칸 2,000개(행마다 20칸) 시트 하나든 BIFF8 통합 문서 → OLE 개체 바이트(4바이트 길이 머리 + 복합 문서) */
function oleBytes(): Buffer {
  const book = Buffer.from(xls({ sheet: Array.from({ length: 2000 }, (_, i) => label(Math.floor(i / 20), i % 20, `v${i}`)) }))
  const len = Buffer.alloc(4)
  len.writeUInt32LE(book.length)
  return Buffer.concat([len, book])
}

async function hwpxWithOleRefs(refs: number): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("가"))
  let sec = await zip.file("Contents/section0.xml")!.async("string")
  sec = sec.replace("<hp:t>가</hp:t>", "<hp:t>가</hp:t>" + '<hp:ole binaryItemIDRef="ole1"/>'.repeat(refs))
  zip.file("Contents/section0.xml", Buffer.from(sec, "utf8"))
  zip.file("BinData/ole1.ole", oleBytes())
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}

function hwpWithOleRefs(refs: number): Buffer {
  const gso = () => {
    const ctrl = Buffer.concat([ctrlIdBytes("gso "), Buffer.alloc(42)])
    ctrl.writeUInt32LE(1, 4)
    const comp = Buffer.alloc(100)
    comp.write("elo$elo$", 0, "latin1")
    const ole = Buffer.alloc(20)
    ole.writeUInt16LE(1, 12) // BinData id 1
    return para(ctrlChar(11, "gso "), 0, [rec(0x47, 1, ctrl), rec(0x4c, 2, comp), rec(0x54, 2, ole)], [[0, 0]], 1 << 11)
  }
  const body = Buffer.concat([para(utf16("앞 글")), ...Array.from({ length: refs }, gso), para(utf16("뒤 글"))])
  return packHwp5([body], { compressed: false, extra: { "/BinData/BIN0001.OLE": oleBytes() } })
}

const partial = (r: { warnings?: Array<{ code: string; message: string }> }) => (r.warnings ?? []).filter(w => w.code === "PARTIAL_PARSE" && /여러 곳이 가리켜/.test(w.message))

for (const [name, make] of [["HWPX", hwpxWithOleRefs], ["HWP5", async (n: number) => new Uint8Array(hwpWithOleRefs(n))]] as const) {
  test(`${name}: 같은 엑셀 OLE 개체를 200번 가리켜도 개체 표는 한 번만 내고 한 번 알린다`, async () => {
    const one = await parse(await make(1), { charts: true })
    const many = await parse(await make(200), { charts: true })
    assert.ok(one.success && many.success)
    if (!one.success || !many.success) return
    // 고치기 전: 200배(시트 글 1,000만 자짜리 OLE 를 200번 가리킨 8KB HWPX 는 32초·RSS 2.8GB, HWP5 88KB 도 31초·2.8GB)
    assert.ok(many.markdown.length < one.markdown.length * 1.1, `1번 ${one.markdown.length}자, 200번 ${many.markdown.length}자`)
    assert.ok(many.markdown.includes("v1999"))
    assert.ok(many.markdown.includes("뒤 글") || name === "HWPX")
    assert.equal(partial(one).length, 0)
    assert.equal(partial(many).length, 1, JSON.stringify(many.warnings))
  })
}

test("HWPX: 차트 파트 하나를 hp:chart 여럿이 가리켜도 차트 표는 한 번만 낸다", async () => {
  const md = "# 보고\n\n```chart\ntype: column\ncat: 1분기, 2분기, 3분기\n예산: 100, 120, 110\n집행: 80, 95, 105\n```\n"
  const zip = await JSZip.loadAsync(await markdownToHwpx(md))
  let sec = await zip.file("Contents/section0.xml")!.async("string")
  const chart = sec.match(/<hp:chart [\s\S]*?<\/hp:chart>/)?.[0]
  assert.ok(chart, "생성 문서에 hp:chart")
  // 한글이 저장한 문서처럼 hp:switch > hp:case 갈래로 감싼다
  const sw = `<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/ooxmlchart">${chart}</hp:case></hp:switch>`
  sec = sec.replace(chart!, sw.repeat(50))
  zip.file("Contents/section0.xml", sec)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }), { charts: true })
  assert.ok(r.success)
  if (!r.success) return
  assert.equal(r.markdown.split("1분기").length - 1, 1, r.markdown)
  assert.equal(partial(r).length, 1, JSON.stringify(r.warnings))
})
