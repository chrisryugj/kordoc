/**
 * 칸 영역(cellzone) 테두리: 한/글은 영역 테두리를 영역 둘레 변에만 긋는다(안쪽 칸 사이 변은 칸 테두리 그대로).
 * 156782521 모기 그림 표: 칸 테두리엔 바깥 변이 없고 영역(전체 3×3)이 점선 바깥 틀을 준다. 영역을 안 읽으면 글만 든
 * 첫 행이 "보이는 변 없는 행"으로 표 밖 문단으로 풀렸다(같은 문서 한/글 PDF 는 바깥 틀 안의 행)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { applyZoneEdges } from "../src/table/cell-zones.js"
import { parse } from "../src/index.js"
import { parseHwpxDocument } from "../src/hwpx/parser.js"
import { extractRef } from "../bench/ref/hwpx-ref.mjs"

const none = { t: false, b: false, l: false, r: false }
const all = { t: true, b: true, l: true, r: true }

describe("applyZoneEdges", () => {
  it("영역 둘레 변만 보이게 하고 안쪽 변은 칸 테두리 그대로", () => {
    // 2×2 영역, 칸 테두리 없음
    const cells = [0, 1].flatMap(r => [0, 1].map(c => ({ rowAddr: r, colAddr: c, rowSpan: 1, colSpan: 1, edges: { ...none } })))
    applyZoneEdges(cells, [{ sr: 0, sc: 0, er: 1, ec: 1, edges: all }])
    assert.deepEqual(cells.map(c => c.edges), [
      { t: true, b: false, l: true, r: false }, { t: true, b: false, l: false, r: true },
      { t: false, b: true, l: true, r: false }, { t: false, b: true, l: false, r: true },
    ])
  })
  it("끝 칸이 병합이면 span 끝까지가 영역이고, 영역 밖 칸은 그대로", () => {
    const cells = [
      { rowAddr: 0, colAddr: 0, rowSpan: 1, colSpan: 2, edges: undefined as typeof none | undefined },
      { rowAddr: 0, colAddr: 2, rowSpan: 1, colSpan: 1, edges: undefined as typeof none | undefined },
    ]
    applyZoneEdges(cells, [{ sr: 0, sc: 0, er: 0, ec: 0, edges: all }])
    assert.deepEqual(cells[0].edges, all)
    assert.equal(cells[1].edges, undefined)
  })
})

const KKP = join(dirname(fileURLToPath(import.meta.url)), "..", "bench", "corpus", "korea-kr-pairs")
const doc = existsSync(KKP) ? readdirSync(KKP).find(f => f.startsWith("156782521_") && f.endsWith(".hwpx")) : undefined
describe("HWPX 칸 영역 바깥 틀(실문서)", { skip: !doc }, () => {
  it("영역 틀 안의 글 행은 표에 남는다", async () => {
    const r = await parse(readFileSync(join(KKP, doc!)))
    const t = r.blocks?.find(b => b.type === "table" && b.table?.cells.flat().some(c => c.text.includes("얼룩날개모기")))?.table
    assert.ok(t, "모기 그림 표")
    assert.equal(t!.rows, 3)
    assert.ok(t!.cells[0].some(c => c.text.includes("말라리아 매개모기")), JSON.stringify(t!.cells[0].map(c => c.text)))
  })
})

/** 칸 테두리가 모두 없는 2×2 표: zone 이면 표 전체에 실선 영역 */
async function zonedTable(zone: boolean): Promise<ArrayBuffer> {
  const zip = new JSZip()
  const sides = ["left", "right", "top", "bottom"]
  const fill = (id: number, type: string) => '<hh:borderFill id="' + id + '">' + sides.map(s => '<hh:' + s + 'Border type="' + type + '" color="#000000"/>').join("") + '</hh:borderFill>'
  zip.file("Contents/header.xml", '<hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"><hh:refList><hh:borderFills>' + fill(1, "NONE") + fill(2, "SOLID") + '</hh:borderFills></hh:refList></hh:head>')
  const tc = (r: number, c: number, text: string) => '<hp:tc borderFillIDRef="1"><hp:subList><hp:p><hp:run><hp:t>' + text + '</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr rowAddr="' + r + '" colAddr="' + c + '"/><hp:cellSpan rowSpan="1" colSpan="1"/></hp:tc>'
  const zones = zone ? '<hp:cellzoneList><hp:cellzone startRowAddr="0" startColAddr="0" endRowAddr="1" endColAddr="1" borderFillIDRef="2"/></hp:cellzoneList>' : ""
  zip.file("Contents/section0.xml", '<hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"><hp:p><hp:run><hp:tbl rowCnt="2" colCnt="2">' + zones
    + '<hp:tr>' + tc(0, 0, "가") + tc(0, 1, "나") + '</hp:tr><hp:tr>' + tc(1, 0, "다") + tc(1, 1, "라") + '</hp:tr></hp:tbl></hp:run></hp:p></hs:sec>')
  return zip.generateAsync({ type: "arraybuffer" })
}

describe("칸 영역 바깥 틀: 파서와 정답(bench/ref)이 같게 본다", () => {
  for (const zone of [false, true]) {
    it(zone ? "영역 실선 틀이면 보이는 표" : "영역이 없으면 틀 표(글)", async () => {
      const buf = await zonedTable(zone)
      const r = await parseHwpxDocument(buf)
      assert.equal(r.blocks.filter(b => b.type === "table").length, zone ? 1 : 0, r.markdown)
      const ref = await extractRef(Buffer.from(buf))
      assert.equal(ref.tables.length, zone ? 1 : 0)
    })
  }
})
