import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { solveRowHeights } from "../src/render/layout.js"
import { measureTableRowHeights } from "../src/render/para-model.js"
import { createXmlParser } from "../src/hwpx/parser-shared.js"

describe("render: 여러 행 칸이 행들보다 높으면 행이 자란다", () => {
  it("저장 높이가 한 행 칸으로 정해진 그 행들 합보다 크면 모자란 만큼 마지막 행이 자란다", () => {
    // 법령 서식 제목: 5행 병합 칸 4406, 그 행들은 한 행 칸 666 씩(합 3330) — 한컴 표 sz 는 키운 합과 같다(+1076)
    const h = solveRowHeights([
      { rowAddr: 0, rowSpan: 5, height: 4406 },
      { rowAddr: 0, rowSpan: 5, height: 2995 },
      ...[0, 1, 2, 3, 4].map(r => ({ rowAddr: r, rowSpan: 1, height: 666 })),
    ], 5)
    assert.deepEqual(h, [666, 666, 666, 666, 1742])
  })
  it("끝 행이 위인 칸부터 채워 겹친 칸이 같은 모자람을 두 번 키우지 않는다", () => {
    // 행 0~3 칸 5000 이 먼저 나와도 행 0~1 칸 3000 이 행 1 을 키운 뒤면 이미 찬다 — 합 5000(문서 순서로 키우면 6000)
    const h = solveRowHeights([
      { rowAddr: 0, rowSpan: 4, height: 5000 },
      { rowAddr: 0, rowSpan: 2, height: 3000 },
      ...[0, 1, 2, 3].map(r => ({ rowAddr: r, rowSpan: 1, height: 1000 })),
    ], 4)
    assert.deepEqual(h, [1000, 2000, 1000, 1000])
  })
  it("칸 내용이 저장 높이보다 크면 내용만큼, 아니면 저장 높이만큼 자란다. 쪽을 넘는 표의 저장 높이(sz)는 첫 쪽 조각이라 상한이 아니다", () => {
    const rows = [{ rowAddr: 0, rowSpan: 1, height: 1000 }, { rowAddr: 1, rowSpan: 1, height: 1000 }]
    // rhwp issue9817 81734_reason.hwpx 한컴 2020 PDF: 4행 칸 17906 이 sz 11856 보다 큰데도 끝 행을 4282 → 4882 로 키워 표가 1쪽에서 갈린다
    assert.deepEqual(solveRowHeights([{ rowAddr: 0, rowSpan: 2, height: 3000, contentH: 1500 }, ...rows], 2, 1800), [1000, 2000])
    assert.deepEqual(solveRowHeights([{ rowAddr: 0, rowSpan: 2, height: 2200, contentH: 3000 }, ...rows], 2, 1800), [1000, 2000])
  })
  it("한 행 칸이 없는 행은 그 행에서 끝나는 병합 칸이 정한다. 위에서 시작한 큰 병합 칸이 문서 순서로 먼저 나와도 같다", () => {
    // 같은 판 서식(PDF 칸 틀 16.5pt·22.1pt): 28행은 2행 칸 1666 − 27행 1382 = 284, 29행은 3행 칸 3866 에 맞춰 2200
    const h = solveRowHeights([
      { rowAddr: 0, rowSpan: 4, height: 4866 },
      { rowAddr: 0, rowSpan: 1, height: 1000 },
      { rowAddr: 1, rowSpan: 1, height: 1382 },
      { rowAddr: 1, rowSpan: 2, height: 1666 },
      { rowAddr: 1, rowSpan: 3, height: 3866 },
      { rowAddr: 3, rowSpan: 1, height: 1666 },
    ], 4)
    assert.deepEqual(h, [1000, 1382, 284, 2200])
  })
  it("위 병합 칸이 끝 행을 키운 만큼 아래 병합 칸의 한 행 칸 없는 끝 행이 준다", () => {
    // rhwp task2287 1342000 한컴 2022 PDF 209쪽: 네 행 칸 11352 가 끝 행을 886 키워, 그 아래까지 걸친 열 행 칸 26063 의 끝 행(한 행 칸 없음)은 1.
    // 키우기 전 행 합에서 빼면 887 이 되어 뒤 행이 다 886 아래로 밀렸다
    const h = solveRowHeights([
      { rowAddr: 0, rowSpan: 5, height: 11353 },
      { rowAddr: 0, rowSpan: 4, height: 11352 },
      { rowAddr: 0, rowSpan: 1, height: 2616 },
      { rowAddr: 1, rowSpan: 1, height: 2616 },
      { rowAddr: 2, rowSpan: 1, height: 2616 },
      { rowAddr: 3, rowSpan: 1, height: 2618 },
    ], 5)
    assert.deepEqual(h, [2616, 2616, 2616, 3504, 1])
  })
  it("몫이 없는 행도 100 은 선다. 칸 높이 고정(noAdjust) 표는 1 이다", () => {
    // 고용노동부 직종별사업체노동력조사 표: 두 행 칸 880 이 첫 행 880 과 같아 둘째 행 몫이 0 인데 표 저장 높이 14599 는 880 + 100 + 880 + 12739
    const heights = (noAdjust: string, sz = 14599) => measureTableRowHeights(createXmlParser().parseFromString(
      `<hp:tbl xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" rowCnt="4" colCnt="3" noAdjust="${noAdjust}"><hp:sz width="9000" height="${sz}"/><hp:pos treatAsChar="1"/>` +
      [[0, 0, 1, 880], [0, 1, 3, 1680], [0, 2, 2, 880], [1, 0, 2, 880], [2, 2, 1, 880], [3, 0, 1, 12739]].map(([r, c, rs, h]) =>
        `<hp:tr><hp:tc><hp:subList/><hp:cellAddr colAddr="${c}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="${rs}"/><hp:cellSz width="3000" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`).join("") +
      `</hp:tbl>`, "text/xml").documentElement as unknown as Element)
    assert.deepEqual(heights("0"), [880, 100, 880, 12739])
    assert.deepEqual(heights("1"), [880, 1, 880, 12739])
  })
})
