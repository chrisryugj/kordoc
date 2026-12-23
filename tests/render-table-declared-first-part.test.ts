import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/index.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"

describe("render: 표 sz 에 적힌 첫 쪽 조각", () => {
  /** 글마다 그려진 쪽. savedAnchor 면 표 문단에 저장 줄(앞 문단 36개 아래 57600)을 적는다 */
  const pages = async (savedAnchor: boolean) => {
    const md = Array.from({ length: 36 }, (_, i) => `문단 ${i + 1}`).join("\n\n") + "\n\n| 머리 |\n|---|\n| 둘째 |\n| 셋째 |"
    const zip = await JSZip.loadAsync(await markdownToHwpx(md))
    const name = Object.keys(zip.files).find(f => /section0\.xml$/.test(f))!
    let sec = await zip.file(name)!.async("string")
    // 셋째 행을 100pt 로 키워 표가 쪽을 넘게 하고, sz 는 첫 행 높이(한컴이 첫 쪽 조각만 적은 저장본)
    const k = sec.indexOf("셋째"), a = sec.lastIndexOf("<hp:tc ", k), b = sec.indexOf("</hp:tc>", k)
    sec = sec.slice(0, a) + sec.slice(a, b).replace(/(<hp:cellSz width="\d+" height=")\d+"/, '$110000"') + sec.slice(b)
    sec = sec.replace(/(<hp:sz width="\d+" widthRelTo="ABSOLUTE" height=")\d+"/, '$11500"')
    if (savedAnchor) sec = sec.replace("</hp:tbl></hp:run>", `$&<hp:linesegarray><hp:lineseg textpos="0" vertpos="57600" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>`)
    zip.file(name, sec)
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    return ["머리", "둘째", "셋째"].map(t => [...r.pageSvgs].find(([, s]) => s.includes(`>${t}<`))?.[0])
  }
  it("sz 가 첫 쪽 안쪽 행 경계와 맞으면 뒤 행이 이 쪽에 들어도 그 행부터 다음 쪽", async () => {
    assert.deepEqual(await pages(true), [1, 2, 2])
  })
  it("표 문단의 줄을 다시 짜면 표 자리가 저장 때와 달라 sz 를 첫 쪽 조각으로 보지 않는다", async () => {
    assert.deepEqual(await pages(false), [1, 1, 1])
  })
})
