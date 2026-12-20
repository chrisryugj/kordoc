/**
 * 변경 추적 HWP 의 쪽: 기본 parse·reflowPages·렌더와 reflowPages 가 쓰는 렌더 쪽 탐침(레코드 어댑터 길 포함)이 모두 같은 쪽 수.
 *
 * rhwp issue6778 동물복지 사육관리 지침서 HWP(한컴 2024 PDF 12쪽): 4.25.106 은 기본 parse 가 섹션 근사(1쪽)라 reflowPages 가 렌더 탐침으로
 * 쪽을 셌는데, HWPX 변환본 탐침은 최상위 문단 수가 레코드와 달라 쓰지 못하고 레코드 어댑터 탐침이 숨긴 삭제 글까지 짜 13쪽이었다(렌더 12쪽).
 * ViewText 줄 캐시로 쪽을 세면서(track-viewtext) 기본 parse 가 12쪽이고, 어댑터 탐침도 12쪽이다.
 *
 * 코퍼스(bench/corpus, gitignore) 문서가 없으면 건너뛴다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse, layoutDocument } from "../src/index.js"
import { probeRenderedPages } from "../src/render/document.js"

const doc = fileURLToPath(new URL("../bench/corpus/rhwp/issue6778/156757920-animal-welfare-husbandry-guidelines.hwp", import.meta.url))

describe("변경 추적 HWP 쪽: issue6778", { skip: !existsSync(doc) }, () => {
  it("기본 parse·reflowPages·렌더 12쪽", async () => {
    const buf = readFileSync(doc)
    for (const opts of [{}, { reflowPages: true }]) {
      const r = await parse(buf, opts)
      assert.ok(r.success)
      if (r.success) assert.equal(r.metadata?.pageCount, 12)
    }
    assert.equal((await layoutDocument(buf)).scene.pages.length, 12)
  })
  it("렌더 쪽 탐침(HWPX 변환본·레코드 어댑터) 12쪽", async () => {
    const buf = readFileSync(doc)
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    for (const adapter of [false, true]) {
      const probe = await probeRenderedPages(ab, "hwp", undefined, adapter)
      assert.ok(probe && !probe.stopped)
      const secs = [...(probe as unknown as { secs: Map<string, { pages: number }> }).secs.values()]
      assert.equal(secs.reduce((n, s) => n + s.pages, 0), 12)
    }
  })
})
