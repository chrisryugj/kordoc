/**
 * 칸 나눔 표의 쪽: 칸 줄 되돌림(조판 캐시)과 행 높이 흐름을 함께 본다. 2025 행정업무운영 편람(rhwp, 한컴 PDF 384쪽) HWP·HWPX.
 *
 * - 쪽보다 높은 행이 있어도 칸 줄이 되돌아간 행은 줄 사이에서 가르며 흘린다: 조문 대비표(103행)는 칸 되돌림 44번에 행 사이 쪽 나눔까지
 *   한컴 PDF 312~368쪽(56번)
 * - 글 없는 앵커 문단의 줄이 문단 위에서 표 높이만큼 내려가지 않았으면 표를 줄 위에 두지 않는다: 큰글자 서식 설계기준 표는 제목 아래 152쪽
 *   가운데에서 시작한다
 * - 흐름이 같은 쪽에 둔 칸 줄 되돌림은 옛 캐시다: 큰글자 서식 표 다섯째 행 칸의 셋째 문단 되돌림은 한컴 PDF 154쪽 안
 * - 줄 좌표가 단 기준인 2단 구역은 단을 쪽처럼 세어 표도 단 높이로 흘리고 단 수로 나눠 쪽으로 바꾼다: 별지 서식 구역(한컴 PDF 한 쪽에 단 둘)
 *
 * 기대값은 한컴 PDF 에서 잰 쪽이다. 코퍼스(bench/corpus, gitignore) 문서가 없으면 건너뛴다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse } from "../src/index.js"

const corpus = (rel: string): string => fileURLToPath(new URL(`../bench/corpus/${rel}`, import.meta.url))
const MANUAL = "rhwp/2025 행정업무운영 편람(최종)"

describe("편람: 칸 나눔 표 쪽은 칸 줄 되돌림과 행 높이 흐름을 함께 본다", () => {
  for (const ext of ["hwp", "hwpx"]) {
    const rel = `${MANUAL}.${ext}`
    it(`${ext}: 384쪽, 조문 대비표 312~368쪽, 큰글자 서식 표 152~156쪽, 별지 서식 쪽`, { skip: !existsSync(corpus(rel)) }, async () => {
      const r = await parse(readFileSync(corpus(rel)), { rowPages: true })
      assert.ok(r.success)
      if (!r.success) return
      assert.equal(r.metadata?.pageCount, 384)
      const pageOf = (head: string) => r.blocks.find(b => (b.text ?? "").startsWith(head))?.pageNumber
      const tables = r.blocks.filter(b => b.type === "table")
      // 조문 대비표: 제8조 행 317~322쪽, 마지막 행 368쪽, 뒤 별표 369쪽
      const law = tables.find(b => b.table?.cells[0]?.[0]?.text.startsWith("행정업무의 운영 및 혁신에 관한 규정"))
      const rows = law?.table?.rowPages
      const art8 = law?.table?.cells.findIndex(row => row.some(c => c?.text.startsWith("제8조(문서의 기안)"))) ?? -1
      assert.equal(law?.pageNumber, 312)
      assert.deepEqual([rows?.[art8]?.start, rows?.[art8]?.end], [317, 322])
      assert.equal(rows?.[rows.length - 1]?.end, 368)
      assert.equal(pageOf("관인의 규격(제35조 관련)"), 369)
      // 큰글자 서식 설계기준 표(설계기준 표 둘째): 넷째 행 153~154쪽, 다섯째 행 154쪽, 아홉째 행 155쪽, 뒤 "다. 서식 제원의 표시" 156쪽
      const design = tables.filter(b => b.table?.cells[1]?.[0]?.text.startsWith("1. 기본"))
      const big = design[1]?.table?.rowPages
      assert.equal(design[1]?.pageNumber, 152)
      assert.deepEqual([big?.[4]?.start, big?.[4]?.end], [153, 154])
      assert.deepEqual([big?.[5]?.start, big?.[5]?.end], [154, 154])
      assert.equal(big?.[8]?.start, 155)
      assert.equal(pageOf("다. 서식 제원의 표시"), 156)
      // 2단 별지 서식 구역: 둘째 설계기준 표 373~375쪽, 별지 제1호서식 376쪽, 제10호의2서식 381쪽
      assert.equal(design[3]?.pageNumber, 373)
      assert.equal(design[3]?.table?.rowPages?.at(-1)?.end, 375)
      assert.equal(pageOf("■ 행정업무의 운영 및 혁신에 관한 규정 시행규칙 [별지 제1호서식]"), 376)
      assert.equal(pageOf("■ 행정업무의 운영 및 혁신에 관한 규정 시행규칙[별지 제10호의2서식]"), 381)
      // 행째 다음 쪽으로 넘어간 행의 칸 블록은 그 행 쪽: 한글 맞춤법 표 셋째 행(49쪽 표, 행은 50쪽)
      const nested = (bs: typeof r.blocks, head: string): number | undefined => {
        for (const b of bs) {
          if ((b.text ?? "").startsWith(head)) return b.pageNumber
          for (const row of b.table?.cells ?? []) for (const c of row) {
            const p = c?.blocks ? nested(c.blocks, head) : undefined
            if (p !== undefined) return p
          }
        }
        return undefined
      }
      assert.equal(nested(r.blocks, "한자어로만 이루어진 합성어는"), 50)
      assert.equal(nested(r.blocks, "※ 한글 맞춤법 제4장 제4절 제30항"), 50)
    })
  }

  // 경찰복제 특수복식 별표(한컴 PDF 30쪽): 관광경찰대 표는 칸 되돌림 다섯이 모두 행 높이 흐름과 다른 자리라 되돌림대로 30쪽까지
  const POLICE = "licbyl-byl2/14177679_경찰복제에 관한 규칙_특수복식(제10조 관련)"
  for (const ext of ["hwp", "hwpx"]) {
    const rel = `${POLICE}.${ext}`
    it(`경찰복제 특수복식 별표 ${ext}: 30쪽`, { skip: !existsSync(corpus(rel)) }, async () => {
      const r = await parse(readFileSync(corpus(rel)))
      assert.ok(r.success)
      if (r.success) assert.equal(r.metadata?.pageCount, 30)
    })
  }

  // 출입국관리법 시행규칙 별표(체류자격 외 활동허가 첨부서류, 한컴 PDF 26쪽): 쪽보다 높은 행이 칸 줄 되돌림으로 갈린 표, 칸 되돌림만 세면 20쪽
  const IMMIGRATION = "licbyl-byl/17952519_출입국관리법 시행규칙_체류자격 외 활동허가 신청 등 첨부서류(제76조제2항 관련)"
  for (const ext of ["hwp", "hwpx"]) {
    const rel = `${IMMIGRATION}.${ext}`
    it(`출입국관리법 시행규칙 별표 ${ext}: 26쪽`, { skip: !existsSync(corpus(rel)) }, async () => {
      const r = await parse(readFileSync(corpus(rel)))
      assert.ok(r.success)
      if (r.success) assert.equal(r.metadata?.pageCount, 26)
    })
  }
})
