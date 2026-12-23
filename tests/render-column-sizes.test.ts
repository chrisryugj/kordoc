/** 너비를 따로 적은 단(sameSz="0")의 단 폭·간격: colSz 값은 본문 폭 ÷ 32768 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { DOMParser } from "../src/xml/dom.js"
import { columnGeom } from "../src/render/para-model.js"

const colPr = (xml: string): Element => new DOMParser().parseFromString(`<r xmlns:hp="h">${xml}</r>`, "text/xml").documentElement!.firstChild as unknown as Element

test("너비가 같은 단은 본문 폭에서 간격을 뺀 몫", () => {
  const g = columnGeom(colPr(`<hp:colPr colCount="2" sameSz="1" sameGap="2836"/>`), 66612)
  assert.deepEqual(g, { n: 2, w: 31888, gap: 2836 })
})

test("너비를 따로 적은 단은 colSz 의 폭·간격을 본문 폭 ÷ 32768 로 읽는다", () => {
  // 종전에는 sameGap 0 만 보고 단 폭을 본문 반(33272.5)으로 잡아 오른쪽 단이 14pt 왼쪽에 놓였다
  const g = columnGeom(colPr(`<hp:colPr colCount="2" sameSz="0" sameGap="0"><hp:colSz width="15685" gap="1397"/><hp:colSz width="15686" gap="0"/></hp:colPr>`), 66545)
  assert.equal(g.n, 2)
  assert.ok(Math.abs(g.w - 31853) < 1, String(g.w))
  assert.ok(Math.abs(g.gap - 2837) < 1, String(g.gap))
  // 둘째 단이 시작하는 자리
  assert.ok(Math.abs(g.w + g.gap - 34690.4) < 1)
})

test("colSz 합이 32768 이 아니면 HWPUNIT 로 읽는다", () => {
  const g = columnGeom(colPr(`<hp:colPr colCount="2" sameSz="0" sameGap="0"><hp:colSz width="20000" gap="2000"/><hp:colSz width="26000" gap="0"/></hp:colPr>`), 48000)
  assert.deepEqual(g, { n: 2, w: 20000, gap: 2000 })
})

test("colSz 가 없는 sameSz 0 과 한 단은 종전대로", () => {
  assert.deepEqual(columnGeom(colPr(`<hp:colPr colCount="2" sameSz="0" sameGap="1000"/>`), 50000), { n: 2, w: 24500, gap: 1000 })
  assert.deepEqual(columnGeom(colPr(`<hp:colPr colCount="1" sameSz="1" sameGap="0"/>`), 50000), { n: 1, w: 50000, gap: 0 })
  assert.deepEqual(columnGeom(null, 50000), { n: 1, w: 50000, gap: 0 })
})
