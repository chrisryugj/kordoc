/**
 * 조판 캐시 쪽: 마지막 구역 끝의 쪽 나누기 빈 문단만 든 쪽은 앞 쪽 내용이 본문 위 40% 밖까지 찼으면 세지 않는다(렌더 trimTrailingBlankPages 와 같다).
 *
 * licbyl 후천성면역결핍증검사확인서 HWP·HWPX(한컴 PDF 1쪽): 서식 표 뒤 쪽 나누기 빈 문단 하나가 캐시로 둘째 쪽 맨 위라 parse 가 2쪽이었다.
 * 렌더는 1쪽. 앞 쪽 내용이 위 40% 안에서 끝나거나 개체 없는 글 문단으로 끝나면 그 쪽을 찍는다(렌더와 같은 판정, 아래 합성 시험).
 *
 * 코퍼스(bench/corpus, gitignore) 문서가 없으면 건너뛴다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse } from "../src/index.js"
import { trailBreakPages, type TrailPara } from "../src/page-trail-break.js"

const corpus = (p: string) => fileURLToPath(new URL(`../bench/corpus/${p}`, import.meta.url))

describe("끝 쪽 나누기 빈 문단 쪽", () => {
  for (const ext of ["hwp", "hwpx"]) {
    const doc = corpus(`licbyl/17106141_후천성면역결핍증 예방법 시행규칙_후천성면역결핍증검사확인서.${ext}`)
    for (const opts of [{}, { reflowPages: true }]) {
      it(`후천성면역결핍증검사확인서 ${ext} ${JSON.stringify(opts)}: 1쪽`, { skip: !existsSync(doc) }, async () => {
        const r = await parse(readFileSync(doc), opts)
        assert.ok(r.success)
        if (r.success) {
          assert.equal(r.metadata?.pageCount, 1)
          assert.ok(r.blocks.every(b => (b.pageNumber ?? 1) === 1))
        }
      })
    }
  }

  // 본문 10000: 앞 쪽 내용 바닥이 4000(40%) 안이면 빈 쪽을 찍고, 넘으면 세지 않는다
  const para = (page: number, bottom: number, extra: Partial<TrailPara> = {}): TrailPara =>
    ({ blank: false, pageBreak: false, page, segs: [{ v: bottom - 1000, h: 1000 }], objs: [], ...extra })
  const blank = (page: number): TrailPara => ({ blank: true, pageBreak: true, page, segs: [{ v: 0, h: 1000 }], objs: [] })
  it("앞 쪽 내용이 위 40% 안이면 빈 쪽을 센다", () => {
    assert.equal(trailBreakPages([para(0, 3500), blank(1)], 2, 10000, -1), 0)
  })
  it("앞 쪽 내용이 위 40% 를 넘으면 빈 쪽을 세지 않는다", () => {
    assert.equal(trailBreakPages([para(0, 4500), blank(1)], 2, 10000, -1), 1)
  })
  it("글 문단으로 끝난 쪽은 40% 를 넘어도 빈 쪽을 센다(개체가 든 글 문단은 종전대로)", () => {
    // rhwp 80250_regulatory_analysis(66%)·docs1198 fund-forms(93%) 한컴 2024 PDF: 글 뒤 쪽 나누기 빈 문단의 쪽을 찍는다
    assert.equal(trailBreakPages([para(0, 9000, { text: true }), blank(1)], 2, 10000, -1), 0)
    const withTable = para(0, 9000, { text: true, objs: [{ inline: true, rel: "PARA", align: "TOP", offset: 0, height: 1000 }] })
    assert.equal(trailBreakPages([withTable, blank(1)], 2, 10000, -1), 1)
  })
  it("떠 있는 개체 바닥도 본다(문단 기준은 줄 자리 + 세로 오프셋 + 높이)", () => {
    const p = para(0, 1000, { objs: [{ inline: false, rel: "PARA", align: "TOP", offset: 2000, height: 3000 }] })
    assert.equal(trailBreakPages([p, blank(1)], 2, 10000, -1), 1)
  })
  it("앞 쪽 표가 빈 문단 쪽까지 이어지면 그대로 둔다", () => {
    assert.equal(trailBreakPages([para(0, 9000), blank(1)], 2, 10000, 1), 0)
  })
  it("끝 빈 문단이 쪽 나누기가 아니면 그대로 둔다", () => {
    assert.equal(trailBreakPages([para(0, 9000), { ...blank(1), pageBreak: false }], 2, 10000, -1), 0)
  })
})
