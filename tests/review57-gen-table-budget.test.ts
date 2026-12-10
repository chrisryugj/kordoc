/**
 * 57차 리뷰 H3: 마크다운→HWPX GFM 표가 모든 행을 가장 넓은 행의 열 수로 채우는데 열 상한·칸 예산이 없었다.
 * 첫 행만 1천 열인 6KB 원고가 "Invalid string length", 100만 자 표가 섹션 XML 2.57억 자, 계단꼴 700행은 다시 열면 ZIP_BOMB.
 * 열은 파서와 같은 200, 칸은 문서 전체 GEN_TABLE_CELLS 까지 깔고 넘는 칸 글은 마지막 칸에 합친다(경고).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { GEN_TABLE_CELLS, claimTableRows, fitGfmRows, resetTableBudget, takeTableFoldWarning } from "../src/hwpx/gen-table-budget.js"
import { budget } from "./time-budget.js"

const section = async (buf: ArrayBuffer) => (await JSZip.loadAsync(buf)).file("Contents/section0.xml")!.async("string")

test("생성: 첫 행 1천 열·나머지 한 칸 표(2행)는 200열로 내고 넘는 칸 글을 200번째 칸에 합친다", async () => {
  const md = "|" + Array.from({ length: 1000 }, (_, i) => ` h${i} |`).join("") + "\n|---|\n| 끝 |"
  const warnings: string[] = []
  const sec = await section(await markdownToHwpx(md, { warnings }))
  // 고치기 전: colCnt="1000", 빈 칸 999개를 채운다
  assert.match(sec, /colCnt="200"/)
  assert.ok(sec.includes("h199 h200") && sec.includes("h999"), "넘는 칸 글이 마지막 칸에 있다")
  assert.ok(warnings.some((w) => /생성 표 상한\(열 200/.test(w) && /칸 800개/.test(w)), JSON.stringify(warnings))
})

test("생성: 상한 안 표는 경고도 없고 그대로다", async () => {
  const warnings: string[] = []
  const sec = await section(await markdownToHwpx("| a | b |\n|---|---|\n| 1 |\n| 2 | 3 |", { warnings }))
  assert.match(sec, /rowCnt="3" colCnt="2"/)
  assert.deepEqual(warnings, [])
})

test("칸 예산: 넘는 행 글은 남은 마지막 행의 마지막 칸에 줄을 바꿔 합치고, 예산이 다 하면 null(문단으로)", () => {
  resetTableBudget()
  const rows = Array.from({ length: 1000 }, (_, i) => Array.from({ length: 200 }, (_, j) => (j === 0 ? `r${i}` : "")))
  const fitted = fitGfmRows(rows)!
  // 표 머리 몫 2칸을 빼고 200열 행이 들어갈 만큼
  const keep = Math.floor((GEN_TABLE_CELLS - 2) / 200)
  assert.equal(fitted.length, keep)
  assert.equal(fitted[keep - 1][199].split("<br>").length, 1000 - keep)
  assert.ok(fitted[keep - 1][199].startsWith(`r${keep}<br>`))
  // 남은 예산(198칸)에 200열 행 하나도 못 깔면 null
  assert.equal(fitGfmRows([Array(200).fill("a")]), null)
  assert.match(takeTableFoldWarning() ?? "", /칸 \d+개는 마지막 칸에 글을 합쳤습니다, 표 1개는 칸 글을 문단으로 냈습니다/)
  resetTableBudget()
  assert.equal(claimTableRows(200, 10), 10)
})

test("생성: 첫 행만 1천 열인 6KB 원고가 문자열 상한을 넘지 않고, 생성물을 kordoc 이 다시 연다", async () => {
  const md = "|" + "a|".repeat(1000) + "\n" + "|a|\n".repeat(1000)
  assert.ok(md.length < 7_000)
  const warnings: string[] = []
  const t0 = performance.now()
  // 고치기 전: 1,000 × 1,001 칸을 모두 써서 "Invalid string length" 로 던졌다(1.2초·RSS 711MB). 18KB 면 RSS 3GB 를 넘었다
  const buf = await markdownToHwpx(md, { warnings })
  assert.ok(performance.now() - t0 < budget(10_000))
  const sec = await section(buf)
  // kordoc 파서는 섹션 글을 글자 수 × 2 로 세어 256MB 까지 연다
  assert.ok(sec.length * 2 < 256 * 1024 * 1024, `섹션 ${sec.length}자`)
  assert.ok(warnings.some((w) => /생성 표 상한/.test(w)))
  const r = await parse(buf)
  assert.ok(r.success, r.success ? "" : r.error)
})

test("생성: 작은 표 수만 개는 예산을 다 쓴 뒤 칸 글을 문단으로 낸다", async () => {
  const warnings: string[] = []
  const buf = await markdownToHwpx("|a|\nx\n".repeat(60_000) + "|끝칸|", { warnings })
  const sec = await section(buf)
  // 표 하나는 칸 1개 + 머리 몫 2칸: 5만 개까지 표, 나머지는 문단
  assert.equal((sec.match(/<hp:tbl /g) ?? []).length, GEN_TABLE_CELLS / 3)
  assert.ok(sec.includes("끝칸"))
  assert.ok(warnings.some((w) => /표 10001개는 칸 글을 문단으로 냈습니다/.test(w)), JSON.stringify(warnings))
})
