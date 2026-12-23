/**
 * 낡은 칸 줄 캐시 (렌더). rhwp task2287 교육과정 지도(한컴 2022 PDF 415쪽).
 *
 * - 갈라 저장한 병합 칸이라도 칸 글 전체(이은 줄 바닥)가 칸 첫 행 자리부터 그 쪽에 다 들면 저장 갈림은 다른 조판의 값이다: 153쪽 세 행 병합 칸의
 *   끝 줄 "점 설명하기" 를 다음 쪽 0 에 저장했지만 칸 높이 11782 가 여덟 줄을 품고 PDF 는 153쪽에 찍었다(가르면 416쪽).
 * - 칸 저장 높이보다 긴 번호 문단 칸 캐시는 다시 짠 줄이 캐시보다 적고 저장 높이 안이면 다시 짠다: 151쪽 칸(높이 3265)의 "…순서에 맞게 시연하" / "기"
 *   캐시 두 줄을 PDF 는 한 줄로 찍었다.
 *
 * 코퍼스(bench/corpus, gitignore) 문서가 없으면 건너뛴다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { layoutDocument } from "../src/index.js"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { parseRenderStyles } from "../src/render/head-styles.js"
import { staleNumberCellCache } from "../src/render/stale-cell-cache.js"
import { NS, HEAD } from "./helpers/reflow-hancom.js"

const decode = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&")
const texts = (svg: string) => [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map(m => decode(m[1]))

describe("번호 문단 칸의 낡은 줄 캐시", () => {
  it("다시 짠 줄 수가 드는지는 그 행의 저장 높이로 본다. 옆 칸이 더 크면 옆 칸 높이다", () => {
    const head = HEAD.replace('<hh:align horizontal="LEFT"/>', '<hh:align horizontal="LEFT"/><hh:heading type="NUMBER" idRef="1" level="0"/>')
      .replace("</hh:refList>", '<hh:numberings itemCnt="1"><hh:numbering id="1" start="0"><hh:paraHead start="1" level="1" align="LEFT" useInstWidth="1" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT">^1.</hh:paraHead></hh:numbering></hh:numberings></hh:refList>')
    const styles = parseRenderStyles(head)
    const p = (tops: number[], text: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run><hp:linesegarray>${tops.map((v, i) => `<hp:lineseg textpos="${i * 2}" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="200" horzpos="0" horzsize="9000"/>`).join("")}</hp:linesegarray></hp:p>`
    const tc = (col: number, h: number, sub: string) => `<hp:tc><hp:subList>${sub}</hp:subList><hp:cellAddr colAddr="${col}" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="9282" height="${h}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`
    // 첫 문단은 캐시 두 줄, 다시 짜면 한 줄: 여섯 줄이 다섯 줄이 된다. 다섯 줄은 5800 + 282
    const cell = p([0, 1200], "가나다") + [2400, 3600, 4800, 6000].map(v => p([v], "가")).join("")
    const stale = (beside: number) => {
      const doc = createXmlParser().parseFromString(`<hp:tbl ${NS}><hp:inMargin left="141" right="141" top="141" bottom="141"/><hp:tr>${tc(0, 5633, cell)}${tc(1, beside, p([0], "옆"))}</hp:tr></hp:tbl>`, "text/xml")
      return staleNumberCellCache(doc.getElementsByTagName("hp:tc")[0] as unknown as Element, doc as unknown as Document, styles, "keep")
    }
    assert.deepEqual([stale(5633), stale(6482)], [false, true])
  })
})

describe("rhwp task2287 교육과정 지도 (한컴 2022 PDF 415쪽)", () => {
  const doc = fileURLToPath(new URL("../bench/corpus/rhwp/task2287/1342000_edu_curriculum_map.hwp", import.meta.url))
  it("415쪽, 병합 칸 끝 줄은 153쪽, 번호 문단은 한 줄", { skip: !existsSync(doc) }, async () => {
    const laid = await layoutDocument(readFileSync(doc))
    assert.equal(laid.scene.pages.length, 415)
    const p153 = texts(laid.pageSvg(laid.scene.pages[152].page) ?? "")
    assert.ok(p153.includes("점 설명하기"))
    const p151 = texts(laid.pageSvg(laid.scene.pages[150].page) ?? "")
    assert.ok(p151.some(t => t.includes("순서에 맞게 시연하기")))
  })
})
