/**
 * 구간 줄: 쪽 위아래 띠에서 되풀이되지만 문서의 일부 쪽에만 나오고 본문에는 없는 글. 예산서의 "부서: 감사담당관"·세출 과목, 업무계획의 사업 담당자,
 * 쪽마다 다른 표의 작은 제목을 머리글로 모두 지워, 어느 부서나 사업의 쪽인지 알 수 없었다
 */
import { it } from "node:test"
import assert from "node:assert/strict"
import { removeHeaderFooterBlocks } from "../src/pdf/block-detect.js"
import type { IRBlock } from "../src/types.js"

const PAGES = 40
const heights = (n = PAGES): Map<number, number> => new Map(Array.from({ length: n }, (_, i) => [i + 1, 842]))
const at = (page: number, text: string, y: number): IRBlock => ({ type: "paragraph", text, pageNumber: page, bbox: { page, x: 60, y, width: 200, height: 12 } })
const TOP = 790, LOW = 40
/** 쪽마다 본문 한 문단을 두고 줄을 더한다. 지우고 남은 줄을 쪽 차례로 낸다 */
function left(lines: IRBlock[], pages = PAGES, extra: IRBlock[] = [], context: IRBlock[] = []): string[] {
  const body = Array.from({ length: pages }, (_, i) => at(i + 1, `본문 ${"가나다라마바사아자차"[i % 10]}${i} 문단`, 400))
  const blocks = [...body, ...extra, ...lines].sort((a, b) => a.pageNumber! - b.pageNumber! || b.bbox!.y - a.bbox!.y)
  const removed = new Set(removeHeaderFooterBlocks(blocks, heights(pages + context.length), [], undefined, false, context))
  return blocks.filter((b, i) => !removed.has(i) && lines.includes(b)).map(b => `${b.pageNumber} ${b.text}`)
}
const run = (from: number, to: number, text: string, y: number, step = 1): IRBlock[] =>
  Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => at(from + i * step, text, y))

it("일부 쪽에만 이어진 머리 줄은 첫 쪽에 남긴다", () => {
  assert.deepEqual(left([...run(5, 8, "부서: 감사담당관", TOP), ...run(9, 12, "부서: 복지정책과", TOP)]), ["5 부서: 감사담당관", "9 부서: 복지정책과"])
  // 떨어진 구간에서 다시 시작하면 그 첫 쪽에도 남긴다
  assert.deepEqual(left([...run(5, 7, "장: 210 세외수입", TOP), ...run(10, 12, "장: 210 세외수입", TOP)]), ["5 장: 210 세외수입", "10 장: 210 세외수입"])
  // 홀수 쪽에만 찍은 장 제목은 한 구간이다
  assert.deepEqual(left(run(5, 13, "보도자료의 형식", TOP, 2)), ["5 보도자료의 형식"])
})

it("일부 쪽에만 이어진 바닥 줄은 마지막 쪽에 남긴다", () => {
  const code = "☞ : 064-3100-3118-300-210 : 유물연구-운영비"
  assert.deepEqual(left(run(5, 8, code, LOW)), [`8 ${code}`])
  // 숫자만 다른 다른 과목이 있어 꼴이 같은 줄도 마찬가지다
  const other = code.replace("3118", "3120")
  assert.deepEqual(left([...run(5, 8, code, LOW), ...run(20, 22, other, LOW)]), [`8 ${code}`, `22 ${other}`])
  // 위아래에 다 있어도 서로를 본문으로 보지 않는다
  assert.deepEqual(left([...run(5, 8, "부서: 감사담당관", TOP), ...run(5, 8, code, LOW)]), ["5 부서: 감사담당관", `8 ${code}`])
})

it("문서 전체의 머리글은 첫 쪽에, 바닥글은 마지막 쪽에 한 번만 남긴다", () => {
  // 부서마다 나눈 예산서는 쪽마다 "부서: 문화체육과" 를 찍는다. 모두 지우면 어느 부서의 문서인지 알 수 없다
  assert.deepEqual(left(run(1, 40, "부서: 문화체육과", TOP)), ["1 부서: 문화체육과"])
  assert.deepEqual(left([...run(2, 15, "가온시 업무계획", TOP), ...run(20, 40, "가온시 업무계획", TOP, 2)]), ["2 가온시 업무계획"])
  assert.deepEqual(left([...run(1, 15, "가온시 기획예산과", LOW), ...run(19, 38, "가온시 기획예산과", LOW)]), ["38 가온시 기획예산과"])
})

it("본문에 있는 글, 글자가 없는 줄, 쪽 번호는 모두 지운다", () => {
  assert.deepEqual(left(run(1, 40, "가온시 업무계획", TOP), PAGES, [at(1, "가온시 업무계획", 600)]), [])
  assert.deepEqual(left(Array.from({ length: 40 }, (_, i) => at(i + 1, `가온시 업무계획 ${i + 1}`, LOW))), [])
  assert.deepEqual(left(run(5, 11, "제2장  사업 개요", TOP), PAGES, [at(5, "제2장 <u>사업 개요</u>", 600)]), [])
  assert.deepEqual(left(run(5, 8, "* * *", TOP)), [])
  // 본문 줄은 문단 안의 한 줄이나 표의 칸이어도 된다
  const table: IRBlock = { type: "table", pageNumber: 5, bbox: { page: 5, x: 60, y: 300, width: 400, height: 60 },
    table: { rows: 1, cols: 1, hasHeader: false, cells: [[{ text: "앞줄\n사업 개요", colSpan: 1, rowSpan: 1 }]] } }
  assert.deepEqual(left(run(5, 8, "사업 개요", TOP), PAGES, [table]), [])
  assert.deepEqual(left(run(5, 8, "사업 개요", TOP), PAGES, [at(5, "앞줄\n사업 개요", 600)]), [])
})

it("위에 그 쪽의 제목이 따로 있는 줄은 쪽마다 남긴다", () => {
  const titles = [at(5, "산업별 생산지수", 815), at(6, "산업별 출하지수", 815), at(7, "산업별 재고지수", 815)]
  assert.deepEqual(left(run(5, 7, "원지수, 증감률", TOP), PAGES, titles), ["5 원지수, 증감률", "6 원지수, 증감률", "7 원지수, 증감률"])
})

it("쪽마다 다른 담당자를 적는 문서에서는 같은 담당자가 이어져도 쪽마다 남긴다", () => {
  const line = (dept: string) => `${dept}\t담당자 홍길동(☏1234)`
  const same = run(5, 8, line("체육과"), LOW)
  assert.equal(left([...same, at(9, line("문화과"), LOW)]).length, 5)
  // 한 줄이 부서와 담당자 두 블록으로 나뉘어도 같다. 다른 높이의 줄은 연락처가 아니다
  const split = (dept: string, page: number): IRBlock[] => {
    const right = at(page, "담당자 홍길동(☏1234)", LOW)
    right.bbox!.x = 400
    return [at(page, `${dept} 체육팀장 김하늘`, LOW), right]
  }
  const depts = [5, 6, 7].flatMap(page => split("체육과", page)), others = at(9, line("문화과"), LOW), body = at(20, "체육과 체육팀장 김하늘", 600)
  assert.equal(left([...depts, others], PAGES, [body]).length, 7)
  assert.deepEqual(left([...depts, others, ...run(5, 7, "체육과 체육팀장 김하늘", LOW + 30)], PAGES, [body]).length, 7)
  // 고른 쪽만 읽을 때는 이웃 쪽의 담당자를 본다
  assert.equal(left(run(1, 3, line("체육과"), LOW), 3, [], [at(4, line("문화과"), LOW)]).length, 3)
  // 문서 전체에 같은 연락처를 찍은 바닥글은 한 번만 남긴다
  assert.deepEqual(left(run(1, 40, "문의: 가온시청 ☎ 02-000-0000", LOW)), ["40 문의: 가온시청 ☎ 02-000-0000"])
})
