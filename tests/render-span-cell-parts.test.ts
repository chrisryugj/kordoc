/**
 * 쪽을 넘는 여러 행 칸의 저장 부분과 칸 안 나눔 표의 행 넘김 (rhwp issue10187 pps 한컴 2024 PDF 대조).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { renderHwpxPages } from "../src/render/index.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import { collectCells, measureTableRowHeights } from "../src/render/para-model.js"
import { cellLineBoxes, planTableRows, spanPartStarts } from "../src/render/table-pages.js"

const hp = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"'
const seg = (v: number, vs = 1000) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="${vs}" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray>`
const para = (v: number, text = "") => `<hp:p><hp:run>${text ? `<hp:t>${text}</hp:t>` : ""}</hp:run>${seg(v)}</hp:p>`
const cell = (row: number, col: number, rs: number, h: number, body = para(0)) =>
  `<hp:tc><hp:subList vertAlign="TOP">${body}</hp:subList><hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="1" rowSpan="${rs}"/><hp:cellSz width="10000" height="${h}"/><hp:cellMargin left="0" right="0" top="141" bottom="141"/></hp:tc>`
const tbl = (rows: string[], n: number) => createXmlParser().parseFromString(`<hp:tbl ${hp} pageBreak="CELL" rowCnt="${n}" colCnt="2"><hp:sz width="20000" height="70000"/><hp:outMargin left="0" right="0" top="283" bottom="283"/>${rows.map(r => `<hp:tr>${r}</hp:tr>`).join("")}</hp:tbl>`, "text/xml").documentElement as unknown as Element

describe("render: 쪽을 넘는 여러 행 칸의 저장 부분", () => {
  it("부분 줄에 앵커한 떠 있는 표가 쪽을 넘으면 다음 부분은 그 표가 끝난 다음 틀부터", () => {
    // 부분 0 "가", 부분 1 앵커 줄(떠 있는 표가 세 쪽 더), 부분 2 "다" — 다음 부분 첫 줄이 표 끝보다 위에 저장돼 표 끝 쪽의 다음 틀
    const t = tbl([cell(0, 0, 8, 400000, para(0, "가") + para(0) + para(0, "다")) + cell(0, 1, 1, 50000)], 1)
    const c = collectCells(t)[0]
    const bs = cellLineBoxes(c, 60000)
    const anchor = bs.find(b => b.part === 1)!.seg
    const tops = [40000, 9000, 9000, 9000, 9000, 9000, 9000, 9000]
    const floatSpan = (sg: Element, _top: number, contMT?: number) => (sg === anchor ? { pages: 3, endY: (contMT ?? 0) + 20000 } : undefined)
    assert.deepEqual(spanPartStarts(c, bs, tops, floatSpan), [0, 1, 5])
    // 쪽을 넘는 표가 없으면 부분 k 는 k 번째 틀(종전과 같다)
    assert.deepEqual(spanPartStarts(c, bs, tops, () => undefined), [0, 1, 2])
  })
})

describe("render: 칸 안 나눔 표의 여러 행 칸만 걸친 행", () => {
  it("한 행 칸이 없는 행은 행 바닥 + 바깥 아래 여백이 본문 바닥을 넘으면 다음 쪽", () => {
    // 행 0(60000) 뒤 565 행은 두 행 병합 칸 둘만 걸친다 — 60565 는 본문 60600 에 들어도 바깥 아래 283 을 더하면 넘는다
    const t = tbl([cell(0, 0, 1, 60000, para(0, "가")) + cell(0, 1, 2, 60565), cell(1, 0, 2, 1565), cell(2, 1, 1, 1000)], 3)
    const plan = planTableRows(t, collectCells(t), measureTableRowHeights(t), 0, 0, 60600)
    assert.deepEqual(plan.map(ps => ps.map(p => p.page)), [[0], [1], [1]])
  })
})

describe("render: 칸 안 줄이 연달아 같은 vertpos 인 캐시", () => {
  it("본문 절반을 넘는 줄 뒤의 같은 vertpos 는 쪽 나눔이라 칸을 다시 짜지 않는다", async () => {
    // rhwp issue10187 pps: 쪽 높이 인라인 표 줄 0·떠 있는 표 앵커 줄 0·다음 별표 줄 0 이 각자 다른 쪽
    const zip = await JSZip.loadAsync(await markdownToHwpx("| 머리 |\n|---|\n| 자리 |"))
    const name = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(name)!.async("string")
    const k = sec.indexOf("자리"), a = sec.lastIndexOf("<hp:p ", k), b = sec.indexOf("</hp:p>", k) + "</hp:p>".length
    const p = sec.slice(a, b).replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/, "")
    const one = (t: string, vs: number) => p.replace("자리", t).replace("</hp:p>", `${seg(0, vs).replace('horzsize="9000"', 'horzsize="40000"')}</hp:p>`)
    sec = sec.slice(0, a) + one("첫째", 40000) + one("둘째", 40000) + one("셋째", 1000) + sec.slice(b).replace(/<hp:cellSz width="(\d+)" height="\d+"/, `<hp:cellSz width="$1" height="120000"`)
    zip.file(name, sec)
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    assert.deepEqual([...r.pageSvgs.entries()].map(([pg, s]) => [pg, ["첫째", "둘째", "셋째"].filter(t => s.includes(t))]), [[1, ["첫째"]], [2, ["둘째"]], [3, ["셋째"]]])
  })
})

describe("render: 행으로 나누는 표의 첫 쪽 바닥 여유", () => {
  // 행 높이 10000·10000·9800·5000, 본문 30000. 셋째 행까지 29800(+바깥 아래 0) — 바닥까지 200 남는다
  const t = createXmlParser().parseFromString(`<hp:tbl ${hp} pageBreak="TABLE" rowCnt="4" colCnt="1"><hp:sz width="10000" height="34800"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
    [10000, 10000, 9800, 5000].map((h, r) => `<hp:tr><hp:tc><hp:subList vertAlign="TOP">${para(0, "칸")}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="${h}"/><hp:cellMargin left="0" right="0" top="141" bottom="141"/></hp:tc></hp:tr>`).join("") +
    `</hp:tbl>`, "text/xml").documentElement as unknown as Element
  const pages = (ty: number, bodyH: number) => planTableRows(t, collectCells(t), measureTableRowHeights(t), ty, 0, bodyH).map(ps => ps[0].page)
  it("쪽 맨 위에서 시작한 표는 이어진 쪽처럼 100 넘게 남아야 그 행을 둔다", () => {
    // rhwp issue10413 firstfrag_reserve_boundary 한컴 2020 PDF: 쪽 맨 위 표의 셋째 행이 93 남으면 다음 쪽, 103 남으면 그 쪽
    assert.deepEqual(pages(0, 29893), [0, 0, 1, 1])
    assert.deepEqual(pages(0, 29903), [0, 0, 0, 1])
  })
  it("쪽 중간에서 시작한 표의 첫 쪽은 종전대로 20", () => {
    assert.deepEqual(pages(5000, 34893), [0, 0, 0, 1])
  })
})
