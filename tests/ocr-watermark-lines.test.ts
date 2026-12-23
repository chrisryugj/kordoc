import assert from "node:assert/strict"
import { it } from "node:test"
import { pageLines } from "../src/ocr/pdf-ocr.js"
import { restoreWatermarkLeads } from "../src/ocr/watermark-lines.js"
import type { OcrItem } from "../src/ocr/engine.js"

const item = (text: string, x: number, y: number, h = 30): OcrItem => ({ text, x, y, w: 100, h, confidence: 0.98 })
const read = (items: OcrItem[], filtered = true, dropped: OcrItem[] = []) =>
  pageLines(1, 600, 800, 1, 0, items, dropped, false, undefined, filtered).lines.map(l => l.text)

it("보정 후 높이가 다른 같은 행의 선택지는 왼쪽부터 읽고, 원래 상자와 기본 순서는 보존한다", () => {
  const items = [item("(D)", 300, 50, 43), item("(C)", 10, 64), item("(B)", 300, 12), item("(A)", 10, 13)]
  const before = structuredClone(items)
  assert.deepEqual(read(items, false), ["(B)", "(A)", "(D)", "(C)"])
  assert.deepEqual(read(items), ["(A)", "(B)", "(C)", "(D)"])
  assert.deepEqual(items, before)
})

it("줄이 겹치거나 높이 차이가 크면 묶지 않고 이웃 행까지 이어 붙이지 않는다", () => {
  assert.deepEqual(read([item("a", 80, 0), item("b", 10, 4)]), ["a", "b"])
  assert.deepEqual(read([item("a", 300, 0, 80), item("b", 10, 5)]), ["a", "b"])
  assert.deepEqual(read([item("a", 400, 0), item("b", 200, 7), item("c", 10, 14)]), ["b", "a", "c"])
  assert.deepEqual(read([item("a", 300, 0), item("b", 10, 20)]), ["a", "b"])
})

it("원본에 고리가 있어야 글머리와 두 자리 원문자를 복원하며 바뀐 글의 문자별 좌표는 빼 둔다", () => {
  const data = new Uint8Array(100 * 32 * 4).fill(255)
  const mark = (x: number, y: number) => data.fill(0, (100 * y + x) * 4, (100 * y + x) * 4 + 3)
  const readLead = (text: string) => {
    const line = { ...item(text, 0, 0, 32), chars: [] }
    restoreWatermarkLeads([line], data, 100)
    return [line.text, line.chars]
  }
  assert.deepEqual(readLead("11)본문"), ["11)본문", []])
  assert.deepEqual(readLead("ㅇ본문"), ["ㅇ본문", []])
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    if (Math.abs(Math.hypot(x - 14, y - 16) - 13) < 0.65) mark(x, y)
  }
  assert.deepEqual(readLead("ㅇ본문"), ["○본문", undefined])
  assert.deepEqual(readLead("11)본문"), ["11)본문", []])
  for (let y = 9; y < 24; y++) mark(8, y)
  assert.deepEqual(readLead("11)본문"), ["11)본문", []])
  for (let y = 9; y < 24; y++) mark(20, y)
  assert.deepEqual(readLead("11)본문"), ["⑪본문", undefined])
  assert.deepEqual(readLead("21)본문"), ["21)본문", []])
})

it("한글 앞 ○0은 원본의 두 고리가 모두 ○일 때만 ○○로 복원한다", () => {
  const lead = (text: string, left: number, right: number) => {
    const data = new Uint8Array(100 * 25 * 4).fill(255)
    for (const [cx, rx] of [[12, left], [39, right]]) {
      if (!rx) continue
      for (let y = 0; y < 25; y++) for (let x = cx - rx; x <= cx + rx; x++) {
        if (Math.abs(Math.hypot(x - cx, (y - 12) * rx / 11) - rx) < 0.7) {
          data.fill(0, (100 * y + x) * 4, (100 * y + x) * 4 + 3)
        }
      }
    }
    const line = { ...item(text, 0, 0, 25), chars: [] }
    restoreWatermarkLeads([line], data, 100)
    return [line.text, line.chars]
  }
  assert.deepEqual(lead("○0원", 11, 6), ["○0원", []])
  assert.deepEqual(lead("○0시", 6, 11), ["○0시", []])
  assert.deepEqual(lead("○0시", 11, 0), ["○0시", []])
  assert.deepEqual(lead("○00명", 11, 11), ["○00명", []])
  assert.deepEqual(lead("○0시", 11, 11), ["○○시", undefined])
})
