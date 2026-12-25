/** 시험용 쪽 그림 — 흰 종이에 회색 값(0 검정 ~ 255 흰색)으로 칠한다. 실수 좌표는 반올림하고 종이 밖은 자른다 */
export class Paper {
  readonly rgba: Uint8Array

  constructor(readonly w: number, readonly h: number, bg = 255) {
    this.rgba = new Uint8Array(w * h * 4).fill(255)
    if (bg !== 255) this.rect(0, 0, w, h, bg)
  }

  private paint(x1: number, y1: number, x2: number, y2: number, v: number, inside: (x: number, y: number) => boolean = () => true): this {
    for (let y = Math.max(0, Math.round(y1)); y < Math.min(this.h, Math.round(y2)); y++) {
      for (let x = Math.max(0, Math.round(x1)); x < Math.min(this.w, Math.round(x2)); x++) if (inside(x + 0.5, y + 0.5)) this.rgba.fill(v, (y * this.w + x) * 4, (y * this.w + x) * 4 + 3)
    }
    return this
  }

  /** 왼쪽 위 (x, y)부터 w×h 를 채운다 */
  rect(x: number, y: number, w: number, h: number, v = 0): this {
    return this.paint(x, y, x + w, y + h, v)
  }

  /** 두께 t 인 네모 테두리 */
  frame(x: number, y: number, w: number, h: number, t = 2, v = 0): this {
    return this.rect(x, y, w, t, v).rect(x, y + h - t, w, t, v).rect(x, y, t, h, v).rect(x + w - t, y, t, h, v)
  }

  /** 가운데 (cx, cy)·바깥 반지름 r·두께 t 인 고리 (t 가 r 이상이면 속이 찬 원) */
  ring(cx: number, cy: number, r: number, t = r, v = 0): this {
    return this.paint(cx - r, cy - r, cx + r + 1, cy + r + 1, v, (x, y) => { const d = Math.hypot(x - cx, y - cy); return d <= r && d >= r - t })
  }

  /** 두 점을 잇는 두께 t 인 획 */
  stroke(x1: number, y1: number, x2: number, y2: number, t = 2, v = 0): this {
    const dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy || 1
    return this.paint(Math.min(x1, x2) - t, Math.min(y1, y2) - t, Math.max(x1, x2) + t, Math.max(y1, y2) + t, v, (x, y) => {
      const k = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / len2))
      return Math.hypot(x - x1 - k * dx, y - y1 - k * dy) <= t / 2
    })
  }

  /** 회색조 조각 — line-split grayCrop 과 같은 꼴 */
  gray(x = 0, y = 0, w = this.w, h = this.h): Uint8Array {
    return Uint8Array.from({ length: w * h }, (_, i) => this.rgba[((y + Math.floor(i / w)) * this.w + x + i % w) * 4])
  }
}
