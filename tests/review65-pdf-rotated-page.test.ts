/** 65차 pdf-rotate-1: /Rotate 90·180·270 쪽의 글 순서와 표 열이 뒤섞이던 것 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { grid, makePdf, text, width, type PageSpec } from "./review65-pdf-helpers.js"

const W = 842, H = 595
const body = ["2026년 하반기 점검은 본청과 사업소 및 읍면동을 대상으로 하였다.", "지적 사항은 모두 52건이며 이 가운데 49건은 현장에서 바로 고쳤다.", "나머지 3건은 예산이 필요하여 2027년 1월까지 조치할 계획이다."]
/** 낱말마다 따로 찍은 줄 (양쪽 맞춤 글을 낸 편집기의 꼴) */
const para = (y: number, s: string) => { let x = 60, out = ""; for (const w of s.split(" ")) { out += text(x, y, w, 11, false); x += width(w, 11) + 7.5 } return out }
const rows = [["구분", "점검 대상", "지적 건수", "처리율(%)"], ["본청", "125", "12", "95.8"], ["사업소", "48", "9", "87.6"], ["읍면동", "210", "31", "99.1"]]
const view = text(60, 540, "행정업무 점검 결과", 18) + body.map((s, i) => para(500 - i * 20, s)).join("") +
  grid(60, 420, [140, 120, 120, 120], rows.map((r, i) => r.map((t, k) => ({ t: [t], al: i && k ? "r" as const : "l" as const }))))[0] + text(60, 300, "위 건수는 2026. 12. 1. 기준이다.", 11)
const link = (r: number[]) => `<< /Type /Annot /Subtype /Link /Rect [${r.join(" ")}] /Border [0 0 0] /A << /S /URI /URI (https://example.org/a) >> >>`
// 화면에 똑바로 보이도록 본문을 반대로 돌려 담는다. 원점을 (ox, oy) 로 옮긴 쪽도 본다
const page = (rot: number, ox = 0, oy = 0): PageSpec => {
  const [w, h] = rot % 180 ? [H, W] : [W, H]
  const [a, b, c, d, e, f] = rot === 90 ? [0, 1, -1, 0, H, 0] : rot === 180 ? [-1, 0, 0, -1, W, H] : rot === 270 ? [0, -1, 1, 0, 0, W] : [1, 0, 0, 1, 0, 0]
  const at = (x: number, y: number) => [a * x + c * y + e + ox, b * x + d * y + f + oy]
  return { box: [ox, oy, ox + w, oy + h], rotate: rot || undefined, content: `q ${a} ${b} ${c} ${d} ${e + ox} ${f + oy} cm\n${view}Q`, annots: [link([...at(58, 296), ...at(270, 313)])] }
}

describe("/Rotate 쪽은 보이는 방향으로 읽는다", () => {
  for (const [ox, oy] of [[0, 0], [200, 300]]) for (const rot of [90, 180, 270]) it(`/Rotate ${rot}, 원점 (${ox}, ${oy})`, async () => {
    const flat = await parse(makePdf([page(0)]), { ocr: false }), turned = await parse(makePdf([page(rot, ox, oy)]), { ocr: false })
    assert.ok(flat.success && turned.success)
    assert.deepEqual(turned.blocks.find(b => b.table)!.table!.cells.map(r => r.map(c => c.text)), rows)
    assert.match(turned.markdown, /\[위 건수는 2026\. 12\. 1\. 기준이다\.\]\(https:\/\/example\.org\/a\)/)
    assert.equal(turned.markdown, flat.markdown)
  })

  it("똑바로 쓴 글을 일부러 눕혀 둔 쪽은 종전 방향으로 읽는다", async () => {
    const r = await parse(makePdf([{ w: W, h: H, rotate: 90, content: view }]), { ocr: false })
    assert.ok(r.success)
    assert.deepEqual(r.blocks.find(b => b.table)!.table!.cells.map(x => x.map(c => c.text)), rows)
  })
})
