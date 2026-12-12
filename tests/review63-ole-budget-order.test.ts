/**
 * 63차: HWP·HWPX 안 OLE 엑셀 개체(charts 옵션)
 * (1) 시트 글자 예산(1,600만 자)을 개체마다 자기 통합 문서 것으로 새로 잡아 개체 수만큼 곱해졌다 → 바깥 문서 하나에 예산 하나
 * (2) HWPX 는 ZIP 의 모든 OLE·차트를 본문보다 먼저 읽어, 본문이 가리키지 않는 개체와 ZIP 앞쪽 개체가 표 칸 예산을 먼저 썼다
 *     → 본문이 개체를 만난 차례로 예산을 쓰고, 가리키지 않는 개체는 읽지 않는다(차트 파트도 같다)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { MAX_SHEET_TEXT } from "../src/xlsx/sheet-blocks.js"
import type { IRBlock } from "../src/types.js"
import { xls, label, labelSst, sstOne } from "./review56-amp-build.js"
import { packHwp5, para, utf16, rec, ctrlChar, ctrlIdBytes } from "./review52-h2x.js"

const withLen = (book: ArrayBuffer): Buffer => {
  const b = Buffer.from(book), len = Buffer.alloc(4)
  len.writeUInt32LE(b.length)
  return Buffer.concat([len, b])
}

/** 공유 문자열 하나(6만 자)를 칸 rows 개가 가리키는 시트: 입력은 60KB 남짓, 칸 글은 rows × 6만 자 */
const textBook = (rows: number): Buffer => withLen(xls({ globals: sstOne(60000, rows), sheet: Array.from({ length: rows }, (_, r) => labelSst(r, 0, 0)) }))

/** 4,000행 × 256열 격자(글 있는 칸 16,000개): 개체 하나는 표 칸 예산(200만) 안, 둘이면 넘는다 */
function wideBook(tag: string): Buffer {
  const cells: Buffer[] = []
  for (let r = 0; r < 4000; r++) for (let k = 0; k < 4; k++) cells.push(label(r, (r + k * 64) % 256, `${tag}${r}`))
  return withLen(xls({ sheet: cells }))
}

/** 본문 문단 "가" 뒤에 refs 차례로 hp:ole 를 두고, files 를 그 차례로 ZIP 에 넣는다 */
async function hwpxWith(refs: string[], files: Array<[string, Buffer | string]>): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("가"))
  let sec = await zip.file("Contents/section0.xml")!.async("string")
  const objs = refs.map(r => r.startsWith("Chart/")
    ? `<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/ooxmlchart"><hp:chart id="1" chartIDRef="${r}"><hp:sz width="30000" height="18000"/><hp:pos treatAsChar="1"/></hp:chart></hp:case></hp:switch>`
    : `<hp:ole binaryItemIDRef="${r}"/>`)
  sec = sec.replace("<hp:t>가</hp:t>", "<hp:t>가</hp:t>" + objs.join(""))
  zip.file("Contents/section0.xml", Buffer.from(sec, "utf8"))
  for (const [name, data] of files) zip.file(name, data)
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}

function hwpWith(oles: Buffer[]): Uint8Array {
  const gso = (binId: number) => {
    const ctrl = Buffer.concat([ctrlIdBytes("gso "), Buffer.alloc(42)])
    ctrl.writeUInt32LE(1, 4)
    const comp = Buffer.alloc(100)
    comp.write("elo$elo$", 0, "latin1")
    const ole = Buffer.alloc(20)
    ole.writeUInt16LE(binId, 12)
    return para(ctrlChar(11, "gso "), 0, [rec(0x47, 1, ctrl), rec(0x4c, 2, comp), rec(0x54, 2, ole)], [[0, 0]], 1 << 11)
  }
  const body = Buffer.concat([para(utf16("앞 글")), ...oles.map((_, i) => gso(i + 1)), para(utf16("뒤 글"))])
  const extra = Object.fromEntries(oles.map((o, i) => [`/BinData/BIN000${i + 1}.OLE`, o]))
  return new Uint8Array(packHwp5([body], { compressed: false, extra }))
}

/** 엑셀 개체 표들의 칸 글 글자 수 합과 표마다 행 수 */
const sheetText = (blocks: IRBlock[]) => {
  const tables = blocks.filter(b => b.type === "table" && b.table?.caption?.startsWith("엑셀 개체"))
  let chars = 0
  for (const t of tables) for (const row of t.table!.cells) for (const c of row) chars += c?.text?.length ?? 0
  return { chars, rows: tables.map(t => t.table!.rows) }
}

for (const [name, make] of [
  ["HWPX", (o: Buffer[]) => hwpxWith(o.map((_, i) => `ole${i + 1}`), o.map((b, i) => [`BinData/ole${i + 1}.ole`, b]))],
  ["HWP5", async (o: Buffer[]) => hwpWith(o)],
] as const) {
  test(`${name}: 엑셀 개체 둘의 시트 글이 문서 하나의 글자 예산(1,600만 자)을 함께 쓴다`, { timeout: 120_000 }, async () => {
    // 개체마다 150행 × 6만 자 = 900만 자: 둘이면 1,800만 자
    const r = await parse(await make([textBook(150), textBook(150)]), { charts: true })
    assert.ok(r.success)
    if (!r.success) return
    const { chars, rows } = sheetText(r.blocks)
    // 고치기 전: 표 둘 모두 150행, 글 1,800만 자
    assert.ok(chars <= MAX_SHEET_TEXT, `시트 글 ${chars.toLocaleString("en-US")}자`)
    assert.deepEqual(rows, [150, Math.floor((MAX_SHEET_TEXT - 150 * 60000) / 60000)])
    assert.ok(r.warnings?.some(w => w.code === "PARTIAL_PARSE" && w.message.startsWith("엑셀 개체 시트 \"SS\": 통합 문서 표 글자 예산")), JSON.stringify(r.warnings?.map(w => w.message)))
  })
}

test("HWPX: 표 칸 예산은 본문이 개체를 만난 차례대로, 본문이 가리키지 않는 개체는 쓰지 않는다", { timeout: 120_000 }, async () => {
  // ZIP 차례: ole1(본문이 안 가리킴) · ole2 · ole3. 본문 차례: ole3 → ole2
  const doc = await hwpxWith(["ole3", "ole2"], [["BinData/ole1.ole", wideBook("갑")], ["BinData/ole2.ole", wideBook("을")], ["BinData/ole3.ole", wideBook("병")]])
  const r = await parse(doc, { charts: true })
  assert.ok(r.success)
  if (!r.success) return
  const objs = r.blocks.filter(b => b.type === "table" || b.text?.startsWith("엑셀 개체"))
  // 고치기 전: ole1 이 표 칸 102만 4천 칸을 먼저 써 본문 두 개체 모두 칸 글 문단이었다
  assert.deepEqual(objs.map(b => b.type), ["table", "paragraph"])
  assert.equal(objs[0].table!.cells[0].find(c => c.text)?.text.slice(0, 1), "병")
  assert.ok(objs[1].text!.endsWith("\n을3999"))
  assert.ok(!r.blocks.some(b => (b.text ?? "").includes("갑0")))
})

test("HWPX: 본문이 가리키지 않는 차트 파트는 읽지 않는다(경고도 없다)", async () => {
  const C = `xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"`
  // 계열 250개(표 열 상한 넘음 → 읽으면 TRUNCATED_TABLE "차트 계열" 경고)
  const wide = `<?xml version="1.0" encoding="UTF-8"?><c:chartSpace ${C}><c:chart><c:plotArea><c:barChart><c:barDir val="col"/>`
    + `<c:ser><c:cat><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>가</c:v></c:pt></c:strCache></c:strRef></c:cat></c:ser>` + "<c:ser/>".repeat(250)
    + `</c:barChart></c:plotArea></c:chart></c:chartSpace>`
  const doc = await hwpxWith(["Chart/chart2.xml"], [["Chart/chart1.xml", wide], ["Chart/chart2.xml", wide.replace(/(<c:ser\/>)+/, "<c:ser/>")]])
  const r = await parse(doc, { charts: true })
  assert.ok(r.success)
  assert.ok(!r.warnings?.some(w => /차트 계열/.test(w.message)), JSON.stringify(r.warnings))
  assert.equal(r.blocks.filter(b => b.type === "table").length, 1)
})
