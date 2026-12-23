/**
 * 50차 리뷰 렌더 출력 안전 결함 재현:
 * - R4 문서 색 값을 SVG 칠 속성에 그대로 실었다(수식 글색·각주/미주 구분선색·단 구분선색의 url(…) → 쪽 SVG 를 연 브라우저가 바깥 주소를 받아 감)
 * - R5 쪽 SVG 글 이스케이프가 U+FFFE·U+FFFF·짝 없는 대리 쌍을 남겨 XML 오류
 * - R9 렌더 호출 스택 넘침(묶음 개체·표·글상자 수만 겹, 칸 문단 run 20만 개, 저장 줄 20만 개가 모두 새 쪽인 문단)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { renderDocumentToScene } from "../src/render/document.js"
import { escapeXml } from "../src/render/svg-render.js"
import { staleTopCache } from "../src/render/section-prep.js"
import { maxOf, minOf } from "../src/render/layout.js"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { hwpx, section, SECPR, para, tbl, tc } from "./review50-render.js"
import { budget } from "./time-budget.js"

const U = "url(http://127.0.0.1:9/track.svg#p)"
const eq = (script: string, color: string) => `<hp:equation id="9" textColor="${color}" baseUnit="1000" baseLine="85"><hp:sz width="6000" height="1200"/><hp:pos treatAsChar="1" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:script>${script}</hp:script></hp:equation>`
const fnote = `<hp:ctrl><hp:footNote><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>각주</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl>`
const enote = `<hp:ctrl><hp:endNote><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>미주</hp:t></hp:run></hp:p></hp:subList></hp:endNote></hp:ctrl>`
const notePr = (c: string) => `<hp:footNotePr><hp:noteLine length="-1" type="SOLID" width="0.12 mm" color="${c}"/><hp:noteSpacing betweenNotes="283" belowLine="567" aboveLine="850"/></hp:footNotePr>` +
  `<hp:endNotePr><hp:noteLine length="-1" type="SOLID" width="0.12 mm" color="${c}"/><hp:noteSpacing betweenNotes="283" belowLine="567" aboveLine="850"/></hp:endNotePr>`
const cols = (c: string) => `<hp:ctrl><hp:colPr type="NEWSPAPER" layout="LEFT" colCount="2" sameSz="1" sameGap="1134"><hp:colLine type="SOLID" width="0.12 mm" color="${c}"/></hp:colPr></hp:ctrl>`
const colorDoc = (c: string) => hwpx(section(cols(c) + eq("a+b", c) + fnote + enote,
  `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${eq("{a} over {b}", c)}<hp:t>${"가나다라 ".repeat(400)}</hp:t></hp:run></hp:p>`, SECPR(notePr(c))))

describe("R4 문서 색 값", () => {
  it("수식 글색·각주/미주 구분선색·단 구분선색의 url(…) 이 쪽 SVG 칠 속성에 나가지 않는다", async () => {
    const { pageSvgs } = await renderDocumentToScene(await colorDoc(U))
    const all = [...pageSvgs.values()].join("\n")
    assert.deepEqual(all.match(/\b(fill|stroke)="[^"#]*url\([^"]*"/g) ?? [], [])
    assert.doesNotMatch(all, /127\.0\.0\.1/)
  })

  it("#RRGGBB 색은 그대로 칠한다", async () => {
    const { pageSvgs } = await renderDocumentToScene(await colorDoc("#FF0000"))
    const all = [...pageSvgs.values()].join("\n")
    // 수식 두 개(분수 막대 포함)·각주/미주 구분선·단 구분선
    assert.ok((all.match(/fill="#FF0000"/g) ?? []).length >= 2, "수식 글색")
    assert.ok((all.match(/stroke="#FF0000"/g) ?? []).length >= 3, "구분선·분수 막대")
  })
})

describe("R5 쪽 SVG 의 XML 금지 글자", () => {
  it("HWPX 글의 U+FFFF·U+FFFE 가 쪽 SVG 에 남지 않는다", async () => {
    for (const t of ["가&#xFFFF;나", "가&#xFFFE;나"]) {
      const { pageSvgs } = await renderDocumentToScene(await hwpx(section("", para(t))))
      const svg = pageSvgs.get(1)!
      assert.ok(!/[\uFFFE\uFFFF]/.test(svg), `${t}: ${JSON.stringify(svg.match(/<text[^>]*>[^<]*<\/text>/)?.[0])}`)
      assert.match(svg, />가나</)
    }
  })

  it("짝 없는 대리 쌍은 지우고 짝 맞은 대리 쌍(𝐀)은 그대로 둔다", async () => {
    // HWPX 글의 짝 없는 대리 쌍은 UTF-8 에서 U+FFFD 가 되어 들어오지 않는다(HWP5 글은 UTF-16 이라 실을 수 있다). 그래서 이스케이프를 바로 본다
    assert.equal(escapeXml("가\uD800나\uDC00다\uDBFF"), "가나다")
    assert.equal(escapeXml("가\u{1D400}<나>"), "가\u{1D400}&lt;나&gt;")
    const { pageSvgs } = await renderDocumentToScene(await hwpx(section("", para("가\u{1D400}나"))))
    assert.match(pageSvgs.get(1)!, /\u{1D400}/u)
  })
})

describe("R9 렌더 호출 스택 넘침", () => {
  const ok = async (buf: Uint8Array): Promise<string[]> => {
    try { return (await renderDocumentToScene(buf)).scene.warnings } catch (e) { assert.fail(`${(e as Error).name}: ${(e as Error).message}`) }
  }
  const m = `<hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>`
  const rect = (withMatrix: boolean) => `<hp:rect>${withMatrix ? m : ""}<hp:orgSz width="100" height="100"/><hp:curSz width="100" height="100"/><hp:sz width="100" height="100"/></hp:rect>`

  it("묶음 개체 5만 겹(행렬 있음·없음): 깊이 상한에서 자르고 경고", async () => {
    for (const withMatrix of [true, false]) {
      let x = rect(withMatrix)
      for (let i = 0; i < 50_000; i++) x = `<hp:container>${withMatrix ? m : ""}<hp:orgSz width="100" height="100"/><hp:sz width="100" height="100"/>${x}</hp:container>`
      const w = await ok(await hwpx(section(x)))
      assert.ok(w.some(s => /요소 깊이 200/.test(s)), JSON.stringify(w))
    }
  })

  it("표·글상자 5만 겹", async () => {
    // 칸 글 자리에 다음 겹 표를 넣는다(앞뒤 조각을 겹 수만큼 되풀이)
    const [head, tail] = tbl([[tc(0, 0, "")]], 2000, 1000).split("<hp:t></hp:t>")
    await ok(await hwpx(section(`${head}<hp:t/></hp:run><hp:run charPrIDRef="0">`.repeat(50_000) + "가" + tail.repeat(50_000))))
    let d = "가"
    for (let i = 0; i < 50_000; i++) d = `<hp:rect><hp:sz width="100" height="100"/><hp:pos treatAsChar="1"/><hp:drawText><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${d}</hp:run></hp:p></hp:subList></hp:drawText></hp:rect>`
    await ok(await hwpx(section(d)))
  })

  it("칸 문단 run 20만 개", async () => {
    const runs = `<hp:run charPrIDRef="0"><hp:t>가</hp:t></hp:run>`.repeat(200_000)
    const cell = `<hp:tc><hp:subList vertAlign="TOP"><hp:p paraPrIDRef="0">${runs}<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="1800" flags="393216"/></hp:linesegarray></hp:p></hp:subList>` +
      `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="2000" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
    await ok(await hwpx(section(tbl([[cell]], 2000, 1000))))
  })

  it("글자처럼 놓은 개체 20만 개 문단의 낡은 캐시 판정·펼침 대신 쓰는 최대·최소", () => {
    const pic = `<hp:pic><hp:sz width="10" height="10"/><hp:pos treatAsChar="1"/></hp:pic>`
    const seg = `<hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/>`
    const root = createXmlParser().parseFromString(section("", `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${pic.repeat(200_000)}</hp:run><hp:linesegarray>${seg}</hp:linesegarray></hp:p>`), "text/xml").documentElement as unknown as Element
    assert.equal(staleTopCache(root, 70_000), false)
    const many = Array.from({ length: 300_000 }, (_, i) => i % 1000)
    assert.equal(maxOf(many), 999)
    assert.equal(minOf(many), 0)
    assert.equal(maxOf([], 7), 7)
    assert.ok(Number.isNaN(maxOf([1, Number.NaN, 2])))
  })

  it("저장 줄 20만 개가 모두 vertpos 0(줄마다 새 쪽)인 문단: 쪽 수에 비례한 시간", async () => {
    const run = async (n: number) => {
      const segs = Array.from({ length: n }, (_, i) => `<hp:lineseg textpos="${i}" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/>`).join("")
      const buf = await hwpx(section("", `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(n)}</hp:t></hp:run><hp:linesegarray>${segs}</hp:linesegarray></hp:p>`))
      const t0 = performance.now()
      await ok(buf)
      return performance.now() - t0
    }
    // 쪽마다 문단 영역 조각을 더할 때 영역 목록·조각 목록을 다 훑어 쪽 수의 제곱이었다(20만 쪽 24초).
    // 절대 시간 상한은 느린 CI(특히 gVisor)에서 넘쳐 쪽 4배에 시간이 늘어나는 비율로 본다: 선형이면 약 4배, 제곱이면 약 16배
    const a = Math.max(await run(50_000), 50)
    const b = await run(200_000)
    assert.ok(b / a < 10, `5만 쪽 ${Math.round(a)}ms → 20만 쪽 ${Math.round(b)}ms (${(b / a).toFixed(1)}배)`)
    assert.ok(b < budget(60_000), `${Math.round(b)}ms`)
  })

  it("글 없는 문단의 저장 줄이 많아도 줄 수에 비례한 시간", async () => {
    // 빈 문단인지를 줄마다 다시 재면 줄 수의 제곱이다(공백뿐인 4천 줄 문단 10초). 문단마다 한 번만 잰다
    const run = async (n: number) => {
      const segs = Array.from({ length: n }, (_, i) => `<hp:lineseg textpos="${i}" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/>`).join("")
      const buf = await hwpx(section("", `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${" ".repeat(n)}</hp:t></hp:run><hp:linesegarray>${segs}</hp:linesegarray></hp:p>`))
      const t0 = performance.now()
      await ok(buf)
      return performance.now() - t0
    }
    const a = Math.max(await run(2_000), 50)
    const b = await run(8_000)
    assert.ok(b / a < 10, `2천 줄 ${Math.round(a)}ms → 8천 줄 ${Math.round(b)}ms (${(b / a).toFixed(1)}배)`)
  })
})
