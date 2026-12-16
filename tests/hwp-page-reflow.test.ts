/**
 * HWP·HWPX 쪽 번호: 조판 캐시가 표 높이를 담지 않은 구간 다시 흘리기, 앞 표와 겹치는 표 자리, 칸 안 문단 쪽 (#373).
 *
 * 기대값은 한컴 인쇄본(같은 이름 PDF·rhwp 저장소 pdf/) 또는 rhwp 저장소 시험이 적은 한컴 오라클 쪽수에서 잰 값이다.
 * 코퍼스(bench/corpus, gitignore) 문서가 없으면 건너뛴다. 합성 문서 시험은 hwp-table-row-pages.test.ts
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse } from "../src/index.js"
import { flowTableRows, flowTop, type FlowTable } from "../src/hwp-table-page.js"
import { PageReflow } from "../src/hwp-page-reflow.js"

const corpus = (rel: string): string => fileURLToPath(new URL(`../bench/corpus/${rel}`, import.meta.url))

async function load(rel: string) {
  const r = await parse(readFileSync(corpus(rel)))
  assert.ok(r.success, rel)
  if (!r.success) throw new Error(rel)
  return r
}

type Doc = Awaited<ReturnType<typeof load>>
const pageOf = (r: Doc, needle: string, nth = 0) => r.blocks.filter(b => (b.text ?? "").includes(needle))[nth]?.pageNumber
const tablePage = (r: Doc, first: string) => r.blocks.find(b => b.table?.cells[0]?.some(c => c?.text === first))?.pageNumber
const approx = (r: Doc) => r.warnings?.filter(w => w.code === "PAGE_BOUNDARY_APPROXIMATE").map(w => w.page) ?? []

describe("조판 캐시가 표 높이를 담지 않은 구간은 표 행 높이로 다시 흘린다 (#373)", () => {
  // 한컴 2024 인쇄본(rhwp pdf/issue2439, 가로 10쪽): 의료기기코드 표 9개가 1~9쪽에 하나씩, 1쪽 표 뒤 서명 줄은 2쪽 맨 위
  const I2439 = "rhwp/issue2439/issue2439_repeat_table_overlap.hwp"
  it("issue2439 반복 점검표: 의료기기코드 표 1~9쪽, 10쪽, 경고 없음", { skip: !existsSync(corpus(I2439)) }, async () => {
    const r = await load(I2439)
    const codes = r.blocks.filter(b => b.table?.cells[0]?.[0]?.text === "의료기기코드")
    assert.deepEqual(codes.map(b => b.pageNumber), [1, 2, 3, 4, 5, 6, 7, 8, 9])
    assert.equal(r.metadata?.pageCount, 10)
    assert.equal(r.pages?.length, 10)
    assert.deepEqual(approx(r), [])
    assert.equal(pageOf(r, "의료장비안전관리팀장:"), 2)
    assert.equal(pageOf(r, "단 부서별 특수성"), 5)
    for (const b of codes) assert.ok(r.pages![b.pageNumber! - 1].markdown.includes(b.table!.cells[0][1].text), b.table!.cells[0][1].text)
  })

  // rhwp 시험 issue_2097·2105: 같은 입력의 한컴 2020 PDF 는 큰 행·중간 행을 1쪽, 저장 높이보다 내용이 큰 마지막 행과 뒤 문단을 2쪽에
  for (const rel of ["rhwp/task2097/rowbreak_midpage_declared_fits.hwpx", "rhwp/task2105/rowbreak_table_declared_fits.hwpx"]) {
    it(`${rel.split("/").pop()}: 2쪽, 뒤 문단 2쪽`, { skip: !existsSync(corpus(rel)) }, async () => {
      const r = await load(rel)
      assert.equal(r.metadata?.pageCount, 2)
      assert.equal(r.pages?.length, 2)
      assert.equal(pageOf(r, "AFTER TABLE"), 2)
      assert.match(r.pages![1].markdown, /TAIL ROW/)
      assert.doesNotMatch(r.pages![0].markdown, /TAIL ROW/)
      assert.deepEqual(approx(r), [])
    })
  }

  // rhwp task2070 사다리 표: 1쪽 문서. 쪽 번호를 바꾸지 않는 다시 흘리기에 경고를 내지 않는다
  const LADDER = "rhwp/task2070/hy_ladder4.hwpx"
  it("hy_ladder4: 1쪽, 경고 없음", { skip: !existsSync(corpus(LADDER)) }, async () => {
    const r = await load(LADDER)
    assert.equal(r.metadata?.pageCount, 1)
    assert.deepEqual(approx(r), [])
  })

  // 한컴 2020 PDF(rhwp pdf/issue7382-regression-review/issue1891_external_bindata_link-2020.pdf) 70쪽. 비용편익 표(칸 안 중첩 표를 캐시가
  // 담지 않음)가 38~41쪽, 둘째 보고서의 Ⅱ·Ⅲ·나. 절이 53·64·68쪽
  const I1891 = "rhwp/issue1891_external_bindata_link.hwpx"
  it("issue1891: 70쪽, 둘째 보고서 절 쪽", { skip: !existsSync(corpus(I1891)) }, async () => {
    const r = await load(I1891)
    assert.equal(r.metadata?.pageCount, 70)
    assert.equal(r.pages?.length, 70)
    assert.equal(pageOf(r, "Ⅱ. 규제의 적정성", 0), 17)
    assert.equal(pageOf(r, "Ⅱ. 규제의 적정성", 1), 53)
    assert.equal(pageOf(r, "Ⅲ. 규제의 실효성", 1), 64)
    assert.equal(pageOf(r, "나. 각 대안의 활동별", 1), 68)
    assert.deepEqual(approx(r), [])
  })

  // 한컴 PDF(같은 이름) 3쪽: 칸 안 틀 표 속 55행 표를 캐시가 담지 않았다. [주 1]·3. 국제입찰 대상 공사·2행 표는 3쪽
  const I4889 = "rhwp/issue4889/18098267_nested_fragment_origin.hwp"
  it("issue4889 중첩 표: 3쪽, 주·공사 표 3쪽, 55행 표는 1~3쪽에 걸침", { skip: !existsSync(corpus(I4889)) }, async () => {
    const r = await load(I4889)
    assert.equal(r.metadata?.pageCount, 3)
    assert.equal(r.pages?.length, 3)
    assert.equal(pageOf(r, "[주 1]"), 3)
    assert.equal(pageOf(r, "3. 국제입찰 대상 공사"), 3)
    assert.equal(tablePage(r, "UN표준산품분류(CPC)"), 3)
    assert.equal(tablePage(r, "WTO서비스분류\n(GNS/W/120)"), 1)
    assert.match(r.pages![1].markdown, /1\.F\.d\./)
  })
})

describe("앞 문단 표 아래로 다음 표를 놓는다 (#373)", () => {
  // 같은 이름 PDF: 27행 표 바로 뒤 쪽 바닥 앵커 줄의 10행 표는 7쪽 맨 위
  const TRANSFER = "korea-kr-pairs2/156775987_260831(조간)_환승센터_구축으로_전국을_더_편리하고_가깝게(광역환승과).hwpx"
  it("환승센터: 10행 표 7쪽, 27행 표 6쪽", { skip: !existsSync(corpus(TRANSFER)) }, async () => {
    const r = await load(TRANSFER)
    const tables = r.blocks.filter(b => b.table?.cells[0]?.[0]?.text === "구분")
    assert.deepEqual(tables.slice(0, 2).map(b => [b.table!.rows, b.pageNumber]), [[27, 6], [10, 7]])
    assert.equal(pageOf(r, "《 수도권 환승센터"), 7)
    assert.equal(pageOf(r, "ㅇ 부산·울산권"), 8)
    assert.equal(r.metadata?.pageCount, 10)
  })

  // rhwp 시험 issue_2322: 한글 오라클 2쪽, 2쪽은 둘째 서식 표로 시작(확장자만 .hwp 인 HWPX)
  const GOKSEONG = "rhwp/task2322/19439117_gokseong_voucher_form.hwp"
  it("곡성 서식: 2쪽, (뒤쪽) 2쪽", { skip: !existsSync(corpus(GOKSEONG)) }, async () => {
    const r = await load(GOKSEONG)
    assert.equal(r.metadata?.pageCount, 2)
    assert.equal(r.pages?.length, 2)
    assert.equal(pageOf(r, "곡성군수 귀하"), 1)
    assert.equal(pageOf(r, "(뒤쪽)"), 2)
  })

  // 같은 이름 PDF 61쪽은 HWPX 에 없는 통계표 26쪽을 끼운 배포본(Acrobat Distiller). HWPX 본문은 37쪽
  const HOUSEHOLD = "korea-kr-pairs2/156775700_(보도자료)2026년 2분기 가계동향조사 결과.hwpx"
  it("가계동향: 37쪽 그대로, 부록1 23쪽·부록6 37쪽", { skip: !existsSync(corpus(HOUSEHOLD)) }, async () => {
    const r = await load(HOUSEHOLD)
    assert.equal(r.metadata?.pageCount, 37)
    assert.equal(tablePage(r, "부록1"), 23)
    assert.equal(tablePage(r, "부록6"), 37)
  })
})

describe("칸 안에서 쪽을 넘는 칸의 문단은 제 쪽에 (#373)", () => {
  // 한컴 2020 PDF(rhwp pdf/pr_planet6897_open_ci_20260828/by_saved_version/pr6292_issue6269_public_sector_jobs_stats-2020.pdf) 57쪽
  const I6269 = "rhwp/issue6269/156739836_public_sector_jobs_stats.hwpx"
  it("issue6269: 칸 줄 되돌림으로 나뉜 기관 목록 문단 쪽", { skip: !existsSync(corpus(I6269)) }, async () => {
    const r = await load(I6269)
    assert.equal(r.metadata?.pageCount, 57)
    assert.equal(pageOf(r, "(방통위) 시청자미디어재단"), 43)
    assert.equal(pageOf(r, "(환경부) 국립공원공단"), 44)
    assert.equal(pageOf(r, "(광주) 광산장학회"), 47)
    assert.equal(pageOf(r, "(제주) 서귀포의료원"), 56)
  })
})

describe("쪽 흐름 규칙 (#373)", () => {
  const row = (h: number, text = "칸", contentH = 1000): FlowTable["cells"][number] =>
    ({ row: 0, rowSpan: 1, height: h, textWidth: 30000, marginT: 141, marginB: 141, header: false, paras: [{ text, segs: [{ v: 0, vs: contentH, th: contentH, sp: 600, hs: 20000 }] }] })
  const tableOf = (hs: number[], declared: number, contents?: number[]): FlowTable => ({
    rows: hs.length, cells: hs.map((h, r) => ({ ...row(h, "칸", contents?.[r] ?? 1000), row: r })), cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared,
  })

  it("아래 여백 안에서 끝나는 표는 가르지 않는다. 본문 바닥에 걸리는 행부터 칸 내용이 저장 행 높이보다 크면 가른다", () => {
    // 저장 높이 합이 본문을 조금 넘는 서식 표, 쪽 중간에서 시작해 아래 여백까지 가는 저장 높이째 행: 1쪽
    assert.equal(flowTableRows(tableOf([60000, 11000], 71000), 0, 70000, 7000)!.pages, 0)
    assert.equal(flowTableRows(tableOf([16425, 16425, 16425], 48016), 26094, 72852, 5668)!.pages, 0)
    // 저장 높이 69700 이 본문에 드는데 마지막 행 저장 500 에 내용 1200: 2쪽
    assert.equal(flowTableRows(tableOf([68000, 1200, 500], 69700, [1000, 1000, 1200]), 0, 70018, 7085)!.pages, 1)
    // 쪽 중간(8000)에서 시작해 마지막 행 칸 글(저장 3000 에 내용 5800)이 아래 여백으로 넘치는 표: 2쪽
    assert.equal(flowTableRows(tableOf([20000, 20000, 3000], 43000, [1000, 1000, 5800]), 8000, 53860, 2834)!.pages, 1)
  })

  it("앞 문단 표 바닥(floor)보다 위로 잡히는 자리는 앵커 줄이 표 아래라는 근거가 아니다", () => {
    const t = { declared: 23096, outTop: 0, outBottom: 0, vertOffset: 0 }
    assert.equal(flowTop(72749, 12495, false, t), 72749 - 23096)
    assert.equal(flowTop(72749, 12495, false, t, 72749), 72749)
    // 글 있는 문단도 앞 표 바닥 아래에서
    assert.equal(flowTop(65262, 2560, true, { declared: 64979, outTop: 141, outBottom: 142, vertOffset: 0 }, 67914), 67914 + 141)
  })

  it("다시 흘리기: 글 없는 앵커 문단의 표 뒤 글 문단은 앵커 줄 아래, 표 문단 앞에서는 틈이 없다", () => {
    const t = (h: number) => ({ ft: tableOf([h], h), pushes: true, declared: h, outTop: 283, outBottom: 283, vertOffset: 350 })
    const seg = (v: number, vs = 1000, sp = 600) => ({ v, vs, sp })
    const rf = new PageReflow(0, 0, 53860, 2834)
    assert.equal(rf.place({ segs: [seg(0, 1400, 840)], hasText: true, tables: [] }, false).page, 0)
    rf.place({ segs: [seg(2240)], hasText: false, tables: [t(3080)] }, false)
    assert.equal(rf.y, 2240 + 350 + 283 + 3080 + 283)
    rf.place({ segs: [seg(3840, 900, 540)], hasText: false, tables: [t(44492)] }, true)
    // 표 바닥 51644 + 앵커 줄 1440 → 서명 줄(1000)은 본문 53860 을 넘어 2쪽
    assert.equal(rf.place({ segs: [seg(5280)], hasText: true, tables: [] }, false).page, 1)
  })
})
