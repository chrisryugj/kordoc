/** OCR 표 이름·값 열 가르기 — 세로선 없이 빈칸으로 가른 "국적 | 입국자" 가 한 칸에 붙은 순위표 열을 두 열로 나눈다 (src/ocr/ocr-table-repair.ts) */

import { it } from "node:test"
import assert from "node:assert/strict"
import { splitOcrNameValueColumns } from "../src/ocr/ocr-table-repair.js"
import type { IRBlock, IRCell } from "../src/types.js"

const c = (text: string, colSpan = 1, rowSpan = 1): IRCell => ({ text, colSpan, rowSpan })
const table = (cells: IRCell[][]): IRBlock => ({ type: "table", table: { rows: cells.length, cols: cells[0].length, cells, hasHeader: true } })
const texts = (b: IRBlock) => b.table!.cells.map(r => r.map(x => x.text))

it("splits name+value columns of a rank table and their header cells (국적별 입국자 상위 10개국)", () => {
  const rank = c("순위", 1, 2)
  const b = table([
    [rank, c("2000"), c("2005")],
    [c(""), c("국 적입국자"), c("국적 입국자")],
    [c("1"), c("중국64,822"), c("중 국115,811")],
    [c("2"), c("미 국13,294"), c("베트남18,046")],
    [c("3"), c("필리핀12,745"), c("미 국 813")],
    [c("4"), c("인도네 7,827\n시아"), c("필리핀16,529")],
    [c("5"), c("러시아 6,492\n(연방)"), c("태 국13,671")],
  ])
  splitOcrNameValueColumns([b])
  assert.equal(b.table!.cols, 5)
  assert.deepEqual(texts(b).map(r => r.length), [5, 5, 5, 5, 5, 5, 5])
  // 묶음 머리는 두 열에 걸친다
  assert.deepEqual([b.table!.cells[0][1].colSpan, b.table!.cells[0][3].colSpan], [2, 2])
  // 글자 띄운 머리 "국 적입국자" 는 다른 머리 칸이 보인 갈림을 따른다
  assert.deepEqual(texts(b)[1].slice(1), ["국 적", "입국자", "국적", "입국자"])
  assert.deepEqual(texts(b)[2], ["1", "중국", "64,822", "중 국", "115,811"])
  assert.deepEqual(texts(b)[5].slice(1, 3), ["인도네 시아", "7,827"])
  assert.deepEqual(texts(b)[4].slice(3), ["미 국", "813"])
})

it("leaves numbered labels and ordinary value columns alone", () => {
  const b = table([
    [c("구분"), c("내용")],
    [c("가"), c("제 1")], [c("나"), c("제 2")], [c("다"), c("제 3")], [c("라"), c("제 4")], [c("마"), c("제 5")],
  ])
  splitOcrNameValueColumns([b])
  assert.equal(b.table!.cols, 2)
  const v = table([[c("지역"), c("인구")], ...["서울", "부산", "대구", "인천", "광주"].map(n => [c(n), c("1,234")])])
  splitOcrNameValueColumns([v])
  assert.equal(v.table!.cols, 2)
})

it("날짜가 붙은 글은 값 열이 아니다: 괄호 안에서 가르지 않고, 날짜뿐인 값도 세지 않는다 (경조휴가 표, #485)", () => {
  const rows = (texts: string[]) => table([[c("구분"), c("대 상"), c("일수")], ...texts.map((t, i) => [c(`${i + 1}`), c(t), c("1")])])
  for (const dated of [
    ["본인(개정2015.4.29)", "자녀(개정2015.4.29.)", "(삭제2015.4.29.)", "배우자 (개정 2011.11.08.,2019.11.01.)", "본인(신설 2012.12.7)", "형제자매(개정 2015.4.29.,2025.08.19.)"],
    ["위원 위촉 2015.4.29", "정관 개정 2016.12.7", "이사 선임 2017.1.3", "감사 선임 2018.11.8", "규정 폐지 2019.11.1"],
  ]) {
    const b = rows(dated)
    splitOcrNameValueColumns([b])
    assert.deepEqual(texts(b).slice(1).map(r => r[1]), dated)
  }
})
