/**
 * 53차 리뷰 M4: 글이 바뀐 문단의 줄 배치 캐시를 고르는 changedLinesegRemovalSplices 가 지울 캐시마다 편집 목록 전체를 훑어
 * 편집 수 제곱이었다(편집 8,000개 0.3초, 32,000개 3.1초). 세션·patchHwpx 가 같은 함수를 쓴다. 큰 입력은 자식 프로세스(RSS 감시)로
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { changedLinesegRemovalSplices, type SpliceEdit } from "../src/roundtrip/source-map.js"
import { runWatched } from "./review53-watch.js"
import { budget } from "./time-budget.js"

/** 결정적 난수 (시드 고정) */
function rng(seed: number): () => number {
  let x = seed
  return () => ((x = (Math.imul(x, 1103515245) + 12345) >>> 0) / 2 ** 32)
}

describe("줄 배치 캐시 지우기는 편집 수에 거의 선형 (53차 M4)", () => {
  it("문단 32,000개를 고친 편집의 캐시 고르기가 1초 안 (종전 3.1초)", { timeout: 180_000 }, async () => {
    const r = await runWatched(["lineseg", "32000"])
    assert.ok(!r.killed, `RSS ${r.maxRssMB}MB 에서 멈춤`)
    assert.equal(r.out.removed, 32_000)
    assert.ok((r.out.ms as number) < budget(1_000), `${r.out.ms}ms`)
  })

  it("편집 범위에 통째로 든 캐시만 빼고 글이 바뀐 문단 캐시는 모두 고른다 (무작위 대조)", () => {
    const rand = rng(53)
    for (let round = 0; round < 200; round++) {
      // 문단마다 글·캐시 자리를 기록한다
      const paras: Array<{ text: [number, number]; seg: [number, number]; start: number; end: number }> = []
      let xml = "<hs:sec>"
      const n = 1 + Math.floor(rand() * 12)
      for (let k = 0; k < n; k++) {
        const start = xml.length
        const head = `<hp:p><hp:run><hp:t>`
        const t0 = xml.length + head.length
        xml += `${head}글${k}</hp:t></hp:run>`
        const s0 = xml.length
        xml += `<hp:linesegarray><hp:lineseg/></hp:linesegarray>`
        const s1 = xml.length
        xml += "</hp:p>"
        paras.push({ text: [t0, t0 + `글${k}`.length], seg: [s0, s1], start, end: xml.length })
      }
      xml += "</hs:sec>"
      // 편집: 글 고침, 문단 통째 지우기(캐시를 품음), 글 앞 끼우기(빈 범위), 글부터 캐시까지 바꾸기(제 캐시를 품음),
      // 여러 문단에 걸친 긴 편집(뒤에 시작하는 짧은 편집보다 끝이 멀다: 끝 최댓값을 봐야 하는 자리)
      const edits: SpliceEdit[] = []
      for (let k = 0; k < n; k++) {
        const p = paras[k], roll = rand()
        if (roll < 0.3) edits.push({ start: p.text[0], end: p.text[1], replacement: "x" })
        else if (roll < 0.45) edits.push({ start: p.start, end: p.end, replacement: "" })
        else if (roll < 0.6) edits.push({ start: p.text[0], end: p.text[0], replacement: "y" })
        else if (roll < 0.7) edits.push({ start: p.text[0], end: p.seg[1], replacement: "z" })
        else if (roll < 0.75) edits.push({ start: p.start, end: paras[Math.min(n - 1, k + 3)].end, replacement: "" })
      }
      // 기대: 편집 시작점이 문단 안(여는 태그 뒤 ~ 닫는 태그 자리)인 문단의 캐시 가운데 빈 범위 아닌 편집에 통째로 들지 않은 것
      const want = paras.filter(p => edits.some(e => e.start > p.start && e.start <= p.seg[1]))
        .filter(p => !edits.some(e => e.end > e.start && e.start <= p.seg[0] && p.seg[1] <= e.end))
        .map(p => `${p.seg[0]}-${p.seg[1]}`)
      const got = changedLinesegRemovalSplices(xml, [...edits].reverse()).map(s => `${s.start}-${s.end}`).sort()
      assert.deepEqual(got, want.sort(), `round ${round}`)
    }
  })
})
