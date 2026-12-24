/**
 * 다시 짜는(본문 줄 캐시 없는) 문서의 긴 각주: 참조 줄은 그 쪽에 두고 각주를 쪽 바닥에서 줄 단위로 갈라 다음 쪽 각주 자리로 잇는다.
 *
 * rhwp issue9014 footnote-30·45·60·100-lines 한컴 2020 PDF: 본문 65763 의 26번째 줄에 단 각주가 그 쪽에 15줄, 나머지는 다음 쪽부터
 * (45줄 문서 2쪽). 각주가 통째로 들 때까지 참조 줄을 다음 쪽으로 넘겨 45줄 문서가 3쪽이었다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/index.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"

const pad = (n: number) => String(n).padStart(2, "0")

/** 본문 문단 bodies 개(줄 캐시 없음)의 host 번째 문단에 줄 lines 개짜리 각주(줄 간격 1600 으로 저장). 쪽마다 든 글 */
async function pagesWith(bodies: number, host: number, lines: number): Promise<string[]> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(Array.from({ length: bodies }, (_, k) => `본문${pad(k)}`).join("\n\n")))
  const name = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
  let sec = await zip.file(name)!.async("string")
  const note = `<hp:ctrl><hp:footNote number="1" suffixChar="41" instId="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP">` +
    Array.from({ length: lines }, (_, i) => `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>각주줄${pad(i)}</hp:t></hp:run><hp:linesegarray>` +
      `<hp:lineseg textpos="0" vertpos="${1600 * i}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray></hp:p>`).join("") +
    `</hp:subList></hp:footNote></hp:ctrl>`
  // 본문 줄 캐시를 떼어 다시 짜게 한다(각주 줄은 그 뒤에 넣어 남긴다)
  sec = sec.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "").replace(`<hp:t>본문${pad(host)}</hp:t>`, `<hp:t>본문${pad(host)}</hp:t>${note}`)
  zip.file(name, sec)
  const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
  return [...r.pageSvgs.keys()].sort((a, b) => a - b).map(n => r.pageSvgs.get(n)!)
}
const pageOf = (pages: string[], text: string): number => pages.findIndex(svg => svg.includes(`>${text}<`)) + 1

describe("render: 다시 짜는 문서의 긴 각주", () => {
  it("빈 쪽에는 다 드는 각주도 참조 줄 아래 남은 자리에 드는 줄까지 그 쪽에 두고 나머지는 다음 쪽", async () => {
    // 본문 65762 에 줄 간격 1600 이면 한 쪽 41줄. 20번째 문단 아래 21줄 자리에 30줄 각주: 참조 줄은 1쪽, 각주는 1쪽과 2쪽에 나뉜다
    const pages = await pagesWith(30, 19, 30)
    assert.equal(pages.length, 2)
    assert.equal(pageOf(pages, "본문19"), 1)
    assert.equal(pageOf(pages, "각주줄00"), 1)
    assert.equal(pageOf(pages, "각주줄29"), 2)
    // 각주가 1쪽 바닥까지 차므로 뒤 문단은 2쪽
    assert.equal(pageOf(pages, "본문20"), 2)
    // 1쪽에 든 각주 줄은 이어진 앞쪽 줄들이다
    const on1 = Array.from({ length: 30 }, (_, i) => pageOf(pages, `각주줄${pad(i)}`)).filter(p => p === 1).length
    assert.ok(on1 >= 15 && on1 < 30, `1쪽 각주 줄 ${on1}`)
    for (let i = 0; i < on1; i++) assert.equal(pageOf(pages, `각주줄${pad(i)}`), 1)
  })

  it("한 쪽보다 긴 각주도 참조 줄은 제자리, 뒤 문단은 각주가 끝나는 쪽", async () => {
    // 45줄 각주: 1쪽에 참조 줄과 각주 앞부분, 2쪽에 뒤 문단과 나머지(rhwp issue9014 footnote-45-lines 한컴 2020 PDF 2쪽. 3쪽이었다)
    const pages = await pagesWith(30, 25, 45)
    assert.equal(pages.length, 2)
    assert.equal(pageOf(pages, "본문25"), 1)
    assert.equal(pageOf(pages, "각주줄00"), 1)
    assert.equal(pageOf(pages, "본문26"), 2)
    assert.equal(pageOf(pages, "각주줄44"), 2)
  })

  it("넘어온 각주가 한 쪽을 다 채우면 그 쪽은 각주만 든 쪽이고 뒤 문단은 그다음 쪽 맨 위다", async () => {
    // rhwp issue9014 footnote-60-lines 한컴 2020 PDF: 26번째 줄에 단 60줄 각주가 1쪽 15줄 · 2쪽 41줄(각주만) · 3쪽 4줄과 뒤 본문.
    // 2쪽 맨 위에 본문 한 줄을 두어 각주가 한 줄씩 밀렸다
    const pages = await pagesWith(30, 25, 60)
    assert.equal(pages.length, 3)
    assert.equal(pageOf(pages, "본문25"), 1)
    assert.equal(pageOf(pages, "본문26"), 3)
    assert.equal(pageOf(pages, "본문29"), 3)
    assert.ok(!/>본문\d\d</.test(pages[1]), "2쪽은 각주만")
    assert.equal(pageOf(pages, "각주줄59"), 3)
    const on2 = Array.from({ length: 60 }, (_, i) => pageOf(pages, `각주줄${pad(i)}`)).filter(p => p === 2).length
    assert.ok(on2 >= 40, `2쪽 각주 줄 ${on2}`)
  })

  it("각주만 든 쪽이 둘이면 뒤 문단은 두 쪽을 건너뛴다", async () => {
    // rhwp issue9014 footnote-100-lines 한컴 2020 PDF 4쪽: 2 · 3쪽이 각주만, 4쪽에 각주 끝 3줄과 뒤 본문
    const pages = await pagesWith(30, 25, 100)
    assert.equal(pages.length, 4)
    assert.equal(pageOf(pages, "본문26"), 4)
    assert.ok(!/>본문\d\d</.test(pages[1]) && !/>본문\d\d</.test(pages[2]), "2 · 3쪽은 각주만")
    assert.equal(pageOf(pages, "각주줄99"), 4)
  })

  it("통째로 드는 각주는 가르지 않는다", async () => {
    const pages = await pagesWith(30, 19, 10)
    assert.equal(pages.length, 1)
    assert.equal(pageOf(pages, "각주줄09"), 1)
  })
})
