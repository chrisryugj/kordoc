import type { OcrLine } from "../types.js"
import type { OcrItem } from "./engine.js"
import { forgetInk, grayCrop, inkStats } from "./ink.js"
import { leadingRingPair, ringBoxes, ringBullet } from "./glyph-shapes.js"

/** 보정한 쪽에서 잉크 상단이 흔들려도 같은 행의 칸은 왼쪽부터 읽는다. 원래 좌표는 유지한다. */
export function orderWatermarkRows(lines: OcrLine[]): void {
  const apart = ({ box: a }: OcrLine, { box: b }: OcrLine) =>
    Math.min(a.y + a.h, b.y + b.h) - b.y < Math.min(a.h, b.h) * 0.72 || Math.max(a.h, b.h) > Math.min(a.h, b.h) * 1.85
  for (let start = 0, end = 1; start < lines.length; start = end++) {
    // 이웃끼리만 비교하면 계단식으로 다음 행까지 이어진다.
    while (end < lines.length && !apart(lines[start], lines[end])) end++
    const row = lines.slice(start, end).sort((a, b) => a.box.x - b.box.x)
    if (row.every(({ box }, i) => !i || row[i - 1].box.x + row[i - 1].box.w <= box.x)) lines.splice(start, row.length, ...row)
  }
}

/** 보정으로 흐려진 줄 머리 기호는 원본 잉크에서 모양이 확인될 때만 복원한다. */
export function restoreWatermarkLeads(items: OcrItem[], original: Uint8Array, width: number): void {
  forgetInk(original)
  for (const item of items) {
    const [lead, digits] = /^(1\d|20)\)(?=\s*[가-힣])|^○0(?=[가-힣])|^ㅇ(?=\s*[가-힣])/.exec(item.text) ?? []
    if (!lead) continue
    const { x, y, h } = item, w = Math.min(item.w, h * 3), gray = grayCrop(original, width, { x, y, w, h }), ink = inkStats(gray)
    if (!ink.darkInk) continue
    const mark = digits
      // ① 바로 뒤의 숫자까지 묶지 않도록 고리 안에도 두 자리 폭이 있어야 한다.
      ? ringBoxes(gray, w, h, ink).some(r => r.x0 < h * 0.2 && r.x1 <= h * 1.2 && r.inner.x1 - r.inner.x0 >= (r.x1 - r.x0) * 0.45) &&
        String.fromCharCode(0x245f + Number(digits))
      : lead === "○0" ? leadingRingPair(gray, w, h, ink) && "○○"
      // 가는 원이 끊긴 경우 배경 쪽으로 문턱을 늦춰 본다. 자모 ㅇ과 다른 큰 빈 고리만 허용한다.
      : ringBullet(gray, w, h, { ...ink, threshold: (ink.threshold + 255) / 2 }, h * 0.4) === "○" && "○"
    if (!mark) continue
    item.text = mark + item.text.slice(lead.length)
    // 옛 글의 글자 자리와 읽기 후보는 고친 글과 맞지 않는다
    delete item.chars
    delete item.candidates
  }
}
