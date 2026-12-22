import type { OcrLine } from "../types.js"
import type { OcrItem } from "./engine.js"
import { grayCrop, inkStats } from "./ink.js"
import { leadingRingPair, ringBoxes, ringBullet } from "./glyph-shapes.js"

/** 보정한 쪽에서 잉크 상단이 흔들려도 같은 행의 칸은 왼쪽부터 읽는다. 원래 좌표는 유지한다. */
export function orderWatermarkRows(lines: OcrLine[]): void {
  for (let start = 0; start < lines.length;) {
    const first = lines[start].box
    let end = start + 1
    // 이웃끼리만 비교하면 계단식으로 다음 행까지 이어진다.
    while (end < lines.length) {
      const b = lines[end].box
      const overlap = Math.min(first.y + first.h, b.y + b.h) - b.y
      const smaller = Math.min(first.h, b.h)
      if (overlap < smaller * 0.72 || Math.max(first.h, b.h) > smaller * 1.85) break
      end++
    }
    if (end > start + 1) {
      const row = lines.slice(start, end).sort((a, b) => a.box.x - b.box.x)
      if (row.every((line, i) => !i || row[i - 1].box.x + row[i - 1].box.w <= line.box.x)) {
        for (let i = 0; i < row.length; i++) lines[start + i] = row[i]
      }
    }
    start = end
  }
}

/** 보정으로 흐려진 줄 머리 기호는 원본 잉크에서 모양이 확인될 때만 복원한다. */
export function restoreWatermarkLeads(items: OcrItem[], original: Uint8Array, width: number): void {
  for (const item of items) {
    const number = /^(1\d|20)\)(?=\s*[가-힣])/.exec(item.text)
    const pair = /^○0[가-힣]/.test(item.text)
    if (!number && !pair && !/^ㅇ\s*[가-힣]/.test(item.text)) continue
    const { x, y, h } = item
    const w = Math.min(item.w, h * 3)
    const gray = grayCrop(original, width, { x, y, w, h })
    const ink = inkStats(gray)
    if (!ink.darkInk) continue
    if (number) {
      // ① 바로 뒤의 숫자까지 묶지 않도록 고리 안에도 두 자리 폭이 있어야 한다.
      const rings = ringBoxes(gray, w, h, ink)
      if (!rings.some(r => r.x0 < h * 0.2 && r.x1 <= h * 1.2 && r.inner.x1 - r.inner.x0 >= (r.x1 - r.x0) * 0.45)) continue
      item.text = String.fromCharCode(0x245f + Number(number[1])) + item.text.slice(number[0].length)
    } else if (pair) {
      if (!leadingRingPair(gray, w, h, ink)) continue
      item.text = "○○" + item.text.slice(2)
    } else {
      // 가는 원이 끊긴 경우 배경 쪽으로 문턱을 늦춰 본다. 자모 ㅇ과 다른 큰 빈 고리만 허용한다.
      const loose = { ...ink, threshold: (ink.threshold + 255) / 2 }
      if (ringBullet(gray, w, h, loose, h * 0.4) !== "○") continue
      item.text = "○" + item.text.slice(1)
    }
    delete item.chars
  }
}
