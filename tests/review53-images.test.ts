/**
 * 53차 리뷰 재현 H1: 그림 디코더 화소 폭탄 (src/image/transcode.ts bmpToRgba·decodeRle, pcx.ts, format.ts convertImages, blank.ts, inline).
 * - RLE BMP 는 행 크기 × 높이가 파일 안인지 보는 검사를 건너뛰어 60바이트 헤더(6000×6000) + EOB 하나가 RGBA 144MB 와 deflate 로 풀렸다
 *   (한 장 0.4초, 20장 8.7초·1.59GB). WMF 속 DIB 도 같은 디코더를 지난다
 * - PCX 는 1.1MB 반복 바이트(deflate 하면 1KB 남짓)가 3,600만 화소라 10KB HWPX 에 30장이면 기본 parse 가 12.9초·767MB 였다
 * 문서마다 그림 화소 합계 예산(2억)을 두고, RLE BMP 는 압축 바이트 대비 화소 상한을 둔다. 넘는 그림은 풀지 않고 원본 그대로 두고 경고한다.
 * 폭탄은 자식 프로세스에서만 풀고, 자식 RSS 는 ps 로 0.2초마다 보아 3GB 를 넘으면 끊는다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
// 이름공간으로 읽는다: 고치기 전 코드에 없는 이름이 있어도 파일은 열리고 그 시험만 실패한다
import * as transcode from "../src/image/transcode.js"
import { pcxToRgba } from "../src/image/pcx.js"
import { childScript, pcxBomb, rleBmp, runGuarded, type Guarded } from "./review53-input.js"
import { budget } from "./time-budget.js"

const child = childScript("review53-images-child.ts")
const run = (mode: string, kind: string, count: number, w: number, h: number, opts: object = {}): Promise<Guarded> =>
  runGuarded(child, [mode, kind, String(count), String(w), String(h), JSON.stringify(opts)])
const out = (g: Guarded) => {
  assert.ok(g.out?.ok, `자식 실패: ${JSON.stringify({ ...g, stderr: g.stderr.slice(-400) })}`)
  return g.out as { images?: [string, string, number][]; warnings?: string[]; uris?: string[]; ms: number; baseRssMB: number; maxRssMB: number }
}
const SKIP = /^SKIPPED_IMAGE 그림 (\d+)개는 화소 상한/

describe("RLE BMP 화소 폭탄", () => {
  it("압축 바이트 대비 화소가 상한을 넘는 RLE BMP 는 풀지 않는다(2000×2000 + EOB 하나)", () => {
    // 결과 객체를 assert 에 그대로 넘기면 실패 문구가 화소 배열 전체를 펼친다: 크기만 본다
    const px = transcode.bmpToRgba(rleBmp(2000, 2000))
    assert.ok(px === null, `풀었다: ${px?.width}×${px?.height}`)
    // 작은 그림은 화소가 적어 그대로 푼다(빈 아이콘을 EOB 하나로 적는 인코더)
    assert.equal(transcode.bmpToRgba(rleBmp(64, 64))?.data.length, 64 * 64 * 4)
  })

  it("60바이트 RLE BMP 8장 든 HWPX 기본 parse: 원본 BMP 로 두고 경고 하나, 1초 안", async () => {
    const r = out(await run("parse", "bmp", 8, 6000, 6000))
    assert.deepEqual(r.images!.map(i => i[1]), Array(8).fill("image/bmp"), JSON.stringify(r.images))
    assert.equal(r.warnings!.filter(w => SKIP.test(w)).length, 1, JSON.stringify(r.warnings))
    assert.equal(SKIP.exec(r.warnings!.find(w => SKIP.test(w))!)![1], "8")
    assert.ok(r.ms < budget(1000) && r.maxRssMB - r.baseRssMB < 200, `${r.ms}ms, 최대 RSS ${r.maxRssMB}MB(시작 ${r.baseRssMB}MB)`)
  })

  it("빈 그림 빼기(dropBlankImages)도 폭탄을 풀지 않고 남긴다", async () => {
    const r = out(await run("parse", "bmp", 8, 6000, 6000, { dropBlankImages: true }))
    assert.equal(r.images!.length, 8)
    assert.equal(r.warnings!.filter(w => SKIP.test(w)).length, 1, JSON.stringify(r.warnings))
    assert.ok(r.ms < budget(1000), `${r.ms}ms`)
  })

  it("WMF 속 RLE DIB 도 같은 상한(비트맵 하나만 그리는 WMF 는 BMP 디코더로 간다)", async () => {
    const r = out(await run("parse", "wmf", 4, 6000, 6000))
    assert.deepEqual(r.images!.map(i => i[1]), Array(4).fill("image/wmf"), JSON.stringify(r.images))
    assert.ok(r.warnings!.some(w => SKIP.test(w)), JSON.stringify(r.warnings))
    assert.ok(r.ms < budget(1000), `${r.ms}ms`)
  })

  it("그림 인라인(inlineImagesIntoMarkdown, HWP·HWP3 inlineImages)은 폭탄을 원본 BMP 로 싣는다", async () => {
    const r = out(await run("inline", "bmp", 8, 6000, 6000))
    assert.deepEqual(r.uris, Array(8).fill("image/bmp"))
    assert.ok(r.ms < budget(1000), `${r.ms}ms`)
  })
})

describe("문서 그림 화소 합계 예산", () => {
  it("예산은 디코더가 RGBA 를 잡기 전에 쓴다: 남은 예산보다 큰 그림은 풀지 않는다", () => {
    const budget = transcode.newPixelBudget()
    budget.left = 1000 * 1000
    const over = pcxToRgba(pcxBomb(1000, 1001), budget)
    assert.ok(over === null, `풀었다: ${over?.width}×${over?.height}`)
    assert.equal(budget.over, true)
    assert.equal(budget.left, 1000 * 1000)
    budget.over = false
    assert.equal(pcxToRgba(pcxBomb(1000, 1000), budget)?.width, 1000)
    assert.equal(budget.left, 0)
    assert.equal(budget.over, false)
  })

  it("PCX 6000×6000(1.1MB) 8장 든 HWPX: 예산(2억 화소) 안 5장만 PNG, 나머지 3장은 원본 PCX 와 경고", async () => {
    const r = out(await run("parse", "pcx", 8, 6000, 6000))
    const mimes = r.images!.map(i => i[1])
    assert.equal(mimes.filter(m => m === "image/png").length, 5, JSON.stringify(r.images))
    assert.equal(mimes.filter(m => m === "application/octet-stream").length, 3, JSON.stringify(r.images))
    assert.ok(r.warnings!.some(w => SKIP.exec(w)?.[1] === "3"), JSON.stringify(r.warnings))
    assert.equal(transcode.MAX_DOC_PIXELS, 200_000_000)
  })
})
