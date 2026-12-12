/**
 * 61차 리뷰: HWP·HWPX 안 OLE 엑셀 개체는 개체마다 자기 통합 문서의 표 칸 예산을 새로 써서 바깥 문서의 표 칸 예산(claimTableCells,
 * 문서 하나 200만 칸)에 들지 않았다. 엑셀 개체가 여럿이면 표 칸이 개체 수만큼 곱해졌다. 바깥 문서 예산을 OLE 엑셀 파싱에 넘겨 같이 쓴다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { oleObjectBlocks } from "../src/hwp5/ole-chart.js"
import { MAX_TABLE_CELLS } from "../src/table/builder.js"
import type { IRBlock } from "../src/types.js"
import { xls, label } from "./review56-amp-build.js"
import { packHwp5, para, utf16, rec, ctrlChar, ctrlIdBytes } from "./review52-h2x.js"

/** 시트 하나든 BIFF8 통합 문서 → OLE 개체 바이트(4바이트 길이 머리 + 복합 문서). 칸은 [행, 열, 글] */
function oleBook(cells: Array<[number, number, string]>): Buffer {
  const book = Buffer.from(xls({ sheet: cells.map(([r, c, t]) => label(r, c, t)) }))
  const len = Buffer.alloc(4)
  len.writeUInt32LE(book.length)
  return Buffer.concat([len, book])
}

/** 4,000행 × 256열 격자(행마다 칸 4개, 글 있는 칸 16,000개 = 격자의 1/64): 개체 하나로는 예산 안, 둘이면 200만 칸을 넘는다 */
function wideBook(tag: string): Buffer {
  const cells: Array<[number, number, string]> = []
  for (let r = 0; r < 4000; r++) for (let k = 0; k < 4; k++) cells.push([r, (r + k * 64) % 256, `${tag}${r}`])
  return oleBook(cells)
}

const tableCells = (blocks: IRBlock[]): number => blocks.reduce((n, b) => n + (b.type === "table" && b.table ? b.table.rows * b.table.cols : 0), 0)

test("oleObjectBlocks: 엑셀 개체 시트 표가 바깥 문서의 표 칸 예산을 함께 쓴다", () => {
  const ole = oleBook([[0, 0, "가"], [0, 1, "나"], [1, 0, "다"], [1, 1, "라"]])
  const fresh = { used: 10, refused: 0 }
  const ok = oleObjectBlocks(ole, [], fresh)
  assert.equal(ok[0]?.type, "table")
  assert.equal(fresh.used, 14, "세운 표 칸(2 × 2)을 바깥 누계에 더한다")
  // 바깥 문서가 예산을 거의 다 썼으면 개체 시트도 표 대신 칸 글(캡션 줄 + 칸 글 줄 문단 하나)
  const full = { used: MAX_TABLE_CELLS - 3, refused: 0 }
  const refused = oleObjectBlocks(ole, [], full)
  assert.deepEqual(refused.map(b => b.type), ["paragraph"])
  assert.deepEqual(refused[0].text?.split("\n"), ["엑셀 개체: SS", "가", "나", "다", "라"])
  assert.deepEqual(full, { used: MAX_TABLE_CELLS - 3, refused: 1 })
})

async function hwpxWithOles(oles: Buffer[]): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("가"))
  let sec = await zip.file("Contents/section0.xml")!.async("string")
  sec = sec.replace("<hp:t>가</hp:t>", "<hp:t>가</hp:t>" + oles.map((_, i) => `<hp:ole binaryItemIDRef="ole${i + 1}"/>`).join(""))
  zip.file("Contents/section0.xml", Buffer.from(sec, "utf8"))
  oles.forEach((o, i) => zip.file(`BinData/ole${i + 1}.ole`, o))
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}

function hwpWithOles(oles: Buffer[]): Uint8Array {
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

for (const [name, make] of [["HWPX", hwpxWithOles], ["HWP5", async (o: Buffer[]) => hwpWithOles(o)]] as const) {
  test(`${name}: 엑셀 개체 둘의 시트 표 칸 합이 문서 예산(200만)을 넘으면 뒤 개체는 칸 글 문단으로 낸다`, { timeout: 120_000 }, async () => {
    const r = await parse(await make([wideBook("갑"), wideBook("을")]), { charts: true })
    assert.ok(r.success)
    if (!r.success) return
    const cells = tableCells(r.blocks)
    // 고치기 전: 개체마다 102만 4천 칸 표, 합 204만 8천 칸
    assert.ok(cells <= MAX_TABLE_CELLS, `표 칸 합 ${cells.toLocaleString("en-US")}`)
    assert.equal(r.blocks.filter(b => b.type === "table").length, 1)
    const text = r.blocks.find(b => b.type === "paragraph" && b.text?.startsWith("엑셀 개체: SS\n"))?.text ?? ""
    assert.equal(text.split("\n").length, 1 + 16000, "뒤 개체 칸 글은 하나도 빠지지 않는다")
    assert.ok(text.endsWith("\n을3999"))
    assert.ok(r.warnings?.some(w => w.code === "TRUNCATED_TABLE" && /표 1개는/.test(w.message)), JSON.stringify(r.warnings))
  })
}
