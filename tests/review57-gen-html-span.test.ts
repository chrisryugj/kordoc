/**
 * 57차 리뷰 H4: HTML 표 rowspan·colspan 점유 집합이 칸마다 rowspan × colspan 개("행,열" 문자열)였다.
 * 505바이트 원고(칸 10개 rowspan 10000·colspan 200)가 7초·1.6GB 뒤 "Set maximum size exceeded". rowspan 을 실제 행 수로 먼저 줄이고
 * 점유는 행마다 200칸 배열에 구간으로 칠한다. 열 상한(200) 밖 칸과 문서 표 칸 예산 밖 행의 글은 앞 칸에 합친다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { budget } from "./time-budget.js"

const section = async (buf: ArrayBuffer) => (await JSZip.loadAsync(buf)).file("Contents/section0.xml")!.async("string")

test("생성: rowspan 10000·colspan 200 HTML 칸 두 개가 격자 점유 집합을 400만 칸 채우지 않는다", async () => {
  const row = '<tr><td colspan="200" rowspan="10000">가</td></tr>'
  const t0 = performance.now()
  await markdownToHwpx(`<table>${row}${row}</table>`)
  // 고치기 전: 1.3초·RSS 445MB
  assert.ok(performance.now() - t0 < budget(400), `${Math.round(performance.now() - t0)}ms`)
})

test("생성: 같은 칸 10개(505바이트)도 금방 끝나고, 덮인 행의 칸 글은 앞 칸에 합친다", async () => {
  const md = "<table>" + Array.from({ length: 10 }, (_, i) => `<tr><td colspan="200" rowspan="10000">칸${i}</td></tr>`).join("") + "</table>"
  const warnings: string[] = []
  const t0 = performance.now()
  // 고치기 전: 7초·1.6GB 뒤 "Set maximum size exceeded" 로 생성 실패
  const sec = await section(await markdownToHwpx(md, { warnings }))
  assert.ok(performance.now() - t0 < budget(400), `${Math.round(performance.now() - t0)}ms`)
  assert.match(sec, /rowCnt="10" colCnt="200"/)
  for (let i = 0; i < 10; i++) assert.ok(sec.includes(`칸${i}`), `칸${i}`)
  assert.ok(warnings.some((w) => /칸 9개는 마지막 칸에 글을 합쳤습니다/.test(w)), JSON.stringify(warnings))
})

test("생성: 계단꼴 rowspan(행마다 앞 행들에 덮여 한 칸씩 밀림) 3천 행이 200열에서 멈추고 다시 열린다", async () => {
  const md = "<table>" + '<tr><td rowspan="10000">가</td></tr>'.repeat(3000) + "</table>"
  const t0 = performance.now()
  const buf = await markdownToHwpx(md)
  assert.ok(performance.now() - t0 < budget(3000), `${Math.round(performance.now() - t0)}ms`)
  assert.match(await section(buf), /colCnt="200"/)
  assert.ok((await parse(buf)).success)
})

test("생성: 1열 HTML 표 4만 행이 행마다 칸 전체를 거르지 않는다", async () => {
  const md = "<table>" + "<tr><td>가</td></tr>".repeat(40_000) + "</table>"
  const t0 = performance.now()
  await markdownToHwpx(md)
  // 고치기 전: 2만 행 0.98초, 행 수 × 칸 수로 늘었다
  assert.ok(performance.now() - t0 < budget(2000), `${Math.round(performance.now() - t0)}ms`)
})

test("생성: 병합 표는 종전과 같은 격자다", async () => {
  const md = '<table><tr><th colspan="2">머리</th><th>셋</th></tr><tr><td rowspan="2">가</td><td>나</td><td>다</td></tr><tr><td>라</td></tr></table>'
  const sec = await section(await markdownToHwpx(md))
  assert.match(sec, /rowCnt="3" colCnt="3"/)
  // 셋째 행: (2,0) 은 위 칸이 덮고 "라" 는 (2,1), 빈 자리 (2,2) 는 빈 칸으로 채운다
  assert.match(sec, /<hp:t>라<\/hp:t>.{0,600}?<hp:cellAddr colAddr="1" rowAddr="2"\/>/s)
  assert.match(sec, /<hp:cellAddr colAddr="2" rowAddr="2"\/>/)
})
