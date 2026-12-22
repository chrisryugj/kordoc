/**
 * 50차 리뷰 렌더 자원 결함 재현(자식 프로세스 최대 RSS·시간):
 * - R1 표 칸 주소·병합 수를 칸 예산으로 묶지 않아 rowAddr 하나로 행 배열을 그만큼 잡았다(1KB 문서 RSS 2.6GB, 5,000만이면 프로세스가 죽음)
 * - R6 레이아웃 HTML·PDF 가 그림 data URL 을 쪽마다 다시 실었다(30MB 그림 20쪽이면 RangeError)
 * - R7 그림 선언 화소 수를 보지 않았다(20000×20000 1비트 PNG 48KB 하나로 PNG 렌더 RSS 3.6GB). 그림을 화소대로 푸는 PNG·JPEG·PDF 만 막는다
 * - R8 찾지 못한 그림 참조가 개수 상한에 안 세지고 참조마다 정규식으로 ZIP 항목을 다 훑었다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { hwpx, section, tbl, tc, pic, pagePara, fakePng, bigPng, renderInChild } from "./review50-render.js"
import { renderDocumentToScene } from "../src/render/document.js"
import { budget } from "./time-budget.js"

describe("R1 렌더 표 칸 주소 예산", () => {
  it("rowAddr 1,000만 칸 하나 표: 행 배열을 그만큼 잡지 않는다", async () => {
    const r = renderInChild("rowaddr-1e7.hwpx", await hwpx(section(tbl([[tc(0, 1e7, "가")]], 2000, 1000))), "scene")
    assert.ok(r.ok, JSON.stringify(r))
    assert.ok(r.maxRssMB - r.baseRssMB < 500, `최대 RSS ${r.maxRssMB}MB (시작 ${r.baseRssMB}MB)`)
  })

  it("rowAddr 5,000만 칸 하나 표: 프로세스가 죽지 않는다", async () => {
    const r = renderInChild("rowaddr-5e7.hwpx", await hwpx(section(tbl([[tc(0, 5e7, "가")]], 2000, 1000))), "scene")
    assert.ok(r.ok, JSON.stringify(r))
    assert.ok(r.maxRssMB - r.baseRssMB < 500, `최대 RSS ${r.maxRssMB}MB (시작 ${r.baseRssMB}MB)`)
  })

  it("colAddr 5,000만·rowSpan 5,000만 칸 하나 표: 열·행 배열을 그만큼 잡지 않는다", async () => {
    for (const [name, cell] of [["coladdr", tc(5e7, 0, "가")], ["rowspan", tc(0, 0, "가", 2000, 1000, 1, 5e7)]] as const) {
      const r = renderInChild(`${name}-5e7.hwpx`, await hwpx(section(tbl([[cell]], 2000, 1000))), "scene")
      assert.ok(r.ok, `${name}: ${JSON.stringify(r)}`)
      assert.ok(r.maxRssMB - r.baseRssMB < 500, `${name}: 최대 RSS ${r.maxRssMB}MB (시작 ${r.baseRssMB}MB)`)
    }
  })
})

describe("R6 레이아웃 HTML 그림 심볼", () => {
  it("30MB 그림을 20쪽에서 쓰는 문서의 HTML: 실패하지 않고 그림 자료를 한 번만 싣는다", async () => {
    const body = Array.from({ length: 19 }, () => pagePara(pic("img1"))).join("")
    const r = renderInChild("img-20p.hwpx", await hwpx(section(pic("img1"), body), { "BinData/img1.png": fakePng(30 * 1024 * 1024) }), "html")
    assert.ok(r.ok, JSON.stringify(r))
    assert.equal(r.pages, 20)
    assert.equal(r.dataUrls, 1)
    assert.ok(r.len! < 2 * 42 * 1024 * 1024, `HTML ${r.len} 자`)
  })
})

describe("R7 그림 선언 화소 수", () => {
  let png: Buffer | undefined
  const bomb = () => png ??= bigPng(20_000, 20_000)
  it("화소 4억 개를 적은 48KB PNG 가 든 HWPX 의 PNG 렌더: 그림을 빼고 경고, 최대 RSS 1GB 아래", async () => {
    const r = renderInChild("pngbomb.hwpx", await hwpx(section(pic("img1")), { "BinData/img1.png": bomb() }), "png")
    assert.ok(r.ok, JSON.stringify(r))
    assert.ok(r.warnings!.some(w => /화소 40000만/.test(w)), JSON.stringify(r.warnings))
    assert.ok(r.maxRssMB - r.baseRssMB < 1024, `최대 RSS ${r.maxRssMB}MB (시작 ${r.baseRssMB}MB)`)
  })

  it("그림을 풀지 않는 SVG(장면)는 그림을 그대로 싣는다(화소 상한은 PNG·JPEG·PDF 만)", async () => {
    const { scene, pageSvgs } = await renderDocumentToScene(await hwpx(section(pic("img1")), { "BinData/img1.png": bomb() }))
    assert.ok(!scene.warnings.some(w => /화소/.test(w)), JSON.stringify(scene.warnings))
    assert.match(pageSvgs.get(1)!, /data:image\/png;base64,/)
  })
})

describe("R8 찾지 못한 그림 참조", () => {
  it("찾지 못한 참조 20만 개: 시도한 참조를 개수 상한에 세고, ZIP 항목 490개여도 오래 걸리지 않는다", async () => {
    // 참조는 구역 XML 글에서 모은다. 주석 안에 두어 그리기 비용 없이 참조 찾기만 잰다
    const refs = `<!-- ${Array.from({ length: 200_000 }, (_, i) => `binaryItemIDRef="r${i}"`).join(" ")} -->`
    const pad = Object.fromEntries(Array.from({ length: 490 }, (_, i) => [`BinData/pad${i}.bin`, "x"]))
    const r = renderInChild("refs-490.hwpx", await hwpx(section("", refs), pad), "scene")
    assert.ok(r.ok, JSON.stringify(r))
    assert.ok(r.warnings!.some(w => /200000종 중 256종만/.test(w)), JSON.stringify(r.warnings))
    assert.ok(r.ms < budget(3000), `${r.ms}ms`)
  })
})
