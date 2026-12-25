/** 워터마크 보정 규칙: 넓은 사선만 밝히고 표·그림·본문·원본은 그대로 둔다 */

import { it } from "node:test"
import assert from "node:assert/strict"
import { type Gen, prop } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"
import { figurePdf, imagePdf } from "./fixtures/sdk-docs.js"
import { makePdf, text as pdfText } from "./review65-pdf-helpers.js"
import { cliOcrEngineOptions } from "../src/cli/convert.js"
import { encodePng } from "../src/image/transcode.js"
import { type ParseOptions, parse } from "../src/index.js"
import { rotateQuarter } from "../src/ocr/deskew.js"
import type { OcrItem } from "../src/ocr/engine.js"
import { validateOcrOptions } from "../src/ocr/options.js"
import { PageArtwork } from "../src/ocr/page-artwork.js"
import { PageImageSink } from "../src/ocr/page-images.js"
import { builtinOcrConfig, pageLines } from "../src/ocr/pdf-ocr.js"
import { restoreWatermarkLeads } from "../src/ocr/watermark-lines.js"
import { WatermarkFilter } from "../src/ocr/watermark.js"
import { extractLines } from "../src/pdf/line-extract.js"
import { OPS } from "../src/pdf/ops.js"

type Color = number | readonly number[]
type Target = "builtin" | "provider" | "export"
const ALL: Target[] = ["builtin", "provider", "export"]

/** 600 폭 쪽. 그리는 자리는 모두 shift 만큼 밀린다 */
class Page extends Paper {
  shift = [0, 0]

  constructor(h = 600) { super(600, h) }

  /** 화소 (x, y) 의 바이트 자리 */
  at(x: number, y: number) { return ((y + this.shift[1]) * this.w + x + this.shift[0]) * 4 }

  dot(x: number, y: number, color: Color) {
    this.rgba.set(typeof color === "number" ? [color, color, color] : color, this.at(x, y))
    return this
  }

  /** 왼쪽 위 (x, y)부터 w×h 화소를 color(왼쪽에서, 위에서) 로 칠한다. 색이 없으면 그대로 둔다 */
  tint(x: number, y: number, w: number, h: number, color: (c: number, r: number) => Color | undefined | false) {
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
      const v = color(c, r)
      if (v !== undefined && v !== false) this.dot(x + c, y + r, v)
    }
    return this
  }

  /** (x, y) 에서 오른쪽으로 갈수록 slope 만큼 오르내리는 두께 12 의 사선 */
  slash(x: number, y: number, w: number, slope: number, color: Color | ((c: number, r: number) => Color)) {
    for (let c = 0; c < w; c++) for (let r = 0; r < 12; r++) this.dot(x + c, y + Math.floor(c * slope) + r, typeof color === "function" ? color(c, r) : color)
    return this
  }

  /** 본문 가로획 하나와 점 하나가 지나는 기준 사선 */
  marked(color: Color = 196, w = 200) {
    return this.slash(150, 300, w, -1, color).tint(20, 255, 560, 1, () => 15).dot(200, 252, 32)
  }
}
const reduce = (p: Page, target: Target = "builtin", filter = new WatermarkFilter()) => filter.apply(p.rgba, p.w, p.h, target)

/** 그대로 둘 그림 하나와 그 곁의 사선 */
interface Scene {
  name: string
  targets?: Target[]
  /** 쪽 안에서 자리를 옮기지 않는다 */
  fixed?: true
  thing: (p: Page) => void
  mark?: (p: Page) => void
  /** 사선에서 밝아져야 할 점 */
  clears?: number[][]
  /** 반례: 지금 코드가 사선과 함께 밝히는 그림. 사선 둘레의 폭이나 네모 [x, y, 폭, 높이] 로 적는다 */
  halo?: number
  fades?: number[][]
}

const pixel = (p: Page, data: Uint8Array, x: number, y: number) => [...data.subarray(p.at(x, y), p.at(x, y) + 3)]
/** 세 채널의 합 */
const light = (p: Page, data: Uint8Array, x: number, y: number) => pixel(p, data, x, y).reduce((a, b) => a + b)

const text = (ink: Color, paper: Color, every = 12, wide = 3) => (c: number) => c % every < wide ? ink : paper
/** 기준 사선 */
const slashed = (color: Color = 196) => ({ mark: (p: Page) => { p.marked(color) }, clears: [[222, 234]] })

const SCENES: Scene[] = [
  {
    name: "글자로 끊긴 둥근 글상자",
    thing: p => p.tint(150, 220, 166, 60, (c, r) => {
      const dx = Math.max(6.5 - c, c - 159.5, 0)
      const dy = Math.max(6.5 - r, r - 53.5, 0)
      const u = c - 17
      const glyph = u >= 0 && c < 121 && r >= 13 && r <= 48 && (u % 14 <= 5 || r % 10 < 2 && u % 14 <= 10)
      return dx * dx + dy * dy <= 36 && (glyph ? 38 : 226)
    }),
    mark: p => p.slash(316, 260, 75, -0.5, 226),
    clears: [[346, 250]],
    fades: [[315, 220, 1, 60], [240, 269, 3, 1]], // 사선에 닿은 오른쪽 변 1px 과 상자 안 3화소
  },
  ...[{ ink: 178, tall: 1 }, { ink: [228, 166, 187], tall: 1.12 }].map(({ ink, tall }): Scene => ({
    name: "두 겹 원형 테두리",
    targets: ["export"],
    thing: p => p.tint(300, 300, 250, 250, (c, r) => {
      const d = Math.hypot(c - 119, (r - 101) / tall)
      return (Math.abs(d - 80) < 6 || Math.abs(d - 60) < 3) && ink
    }).tint(300, 432, 250, 1, () => 18),
    ...slashed(ink),
  })),
  ...[true, false].map((flat): Scene => ({
    name: flat ? "번진 가로 괘선" : "여백 그림자",
    targets: ["export"],
    fixed: true,
    thing: p => {
      const shade = (along: number, across: number) => {
        const v = 195 + (along % 24 < 6 ? 0 : (along + across) % 2 * 10)
        return along % 12 < 9 && (flat ? [v + 32, v, v + 26] : [v, v + 6, v + 2])
      }
      if (flat) p.tint(123, 66, 288, 15, shade)
      else p.tint(549, 123, 15, 288, (c, r) => shade(r, c))
    },
    ...slashed(),
  })),
  ...[[255, 255, 160], 220].map((fill, i): Scene => ({
    name: "괘선 사이 표 머리글 채움",
    targets: i ? ["export"] : ALL,
    thing: p => p.tint(120, 60, 240, 36, (c, r) => r % 35 === 0 ? 64 : c % 12 < 5 && r > 3 && r < 32 ? 32 : fill),
    ...slashed(),
  })),
  {
    name: "사선과 농도가 같은 회색 머리글",
    targets: ["export"],
    thing: p => p.tint(90, 60, 180, 30, (c, r) => (r < 6 || r >= 24 || c % 12 >= 3) && 170),
    // 농도가 다른 두 괘선 사이의 같은 획은 음영이 아니라서 함께 밝아진다
    mark: p => p.marked(170).tint(90, 450, 180, 30, (c, r) => r < 6 || r >= 24 ? 220 : c % 12 >= 3 && 170),
    clears: [[201, 251], [100, 461]],
  },
  {
    name: "사진 가장자리와 밝은 점이 섞인 표 음영",
    targets: ["export"],
    thing: p => p.tint(120, 330, 270, 150, (c, r) => c + r < 60 ? [160, 210, 250] : [74, 126, 175])
      .tint(90, 510, 240, 24, text(32, 220)).dot(190, 520, 255),
    ...slashed([160, 210, 250]),
  },
  ...[220, [198, 198, 230]].map((fill): Scene => ({
    name: "사선이 닿은 괘선 없는 표 머리글",
    targets: ["export"],
    thing: p => p.tint(90, 45, 240, 24, text(32, fill)),
    mark: p => p.slash(120, 218, 150, -1, 180),
    clears: [[200, 146]],
  })),
  {
    name: "사선과 농도가 다른 표 채움",
    targets: ["export"],
    thing: p => p.tint(90, 45, 240, 36, text(32, 220)),
    mark: p => p.tint(120, 20, 198, 210, (c, r) => c + r >= 198 && c + r < 210 && p.rgba[p.at(120 + c, 20 + r)] > 32 && 165).dot(286, 58, 210),
    clears: [[286, 58]],
    halo: 3,
  },
  ...[{ shade: 195 }, { shade: [183, 195, 225] }, { shade: [183, 195, 225], speck: true }].map(({ shade, speck }): Scene => ({
    name: "그림 속에 갇힌 음영",
    targets: ["export"],
    thing: p => {
      p.tint(60, 330, 260, 230, (c, r) => c + r >= 240 && c + r < 252 && c >= 75 && c < 190 ? shade : [91, 126, 143])
      if (speck) p.dot(190, 436, 255)
    },
    ...slashed(shade),
  })),
  {
    name: "사선에 맞닿은 그래프 축",
    thing: p => p.tint(30, 210, 550, 3, () => 196),
    mark: p => p.marked(),
    clears: [[265, 190]],
  },
  {
    name: "서로 이어진 옅은 표 테두리",
    thing: p => p.tint(60, 90, 480, 390, (c, r) => ((c + 60) % 96 < 3 || (r + 90) % 60 < 3) && 194),
  },
  {
    name: "옅은 표 선과 네모 채움",
    thing: p => p.tint(40, 40, 510, 530, (c, r) => (c >= 60 && c < 190 && r >= 50 && r < 160 || (c + 40) % 90 === 0 || (r + 40) % 60 === 0) && 200),
  },
  {
    name: "여백의 빈 체크박스 열과 본문 숫자 행",
    fixed: true,
    thing: p => {
      for (const y of [90, 117, 144]) p.tint(30, y, 18, 18, (c, r) => (c < 4 || c >= 14 || r < 4 || r >= 14) && 212)
      const digit = (c: number, r: number) => (c < 5 || c >= 19 || r < 5 || r >= 28 || Math.abs(r - 16) < 3) && 195
      for (const x of [180, 219, 258]) p.tint(x, 210, 24, 33, digit)
    },
  },
  ...[0, 48].map((cast): Scene => ({
    name: "휘어진 종이 끝의 그림자",
    targets: ["provider", "export"],
    fixed: true,
    thing: p => p.tint(0, 0, 70, 600, (c, r) => {
      const edge = 18 + 16 * Math.sin(r * Math.PI / 60)
      const s = 1 - (c - edge) / 36
      const v = Math.round(255 - 58 * s)
      return s > 0 && (c < edge ? [68, 88, 104] : [v, v, v + Math.round(cast * s)])
    }),
    mark: p => p.slash(504, 151, 96, -1 / 3, [246, 165, 165]),
    clears: [[575, 132]],
  })),
  {
    name: "망점으로 채운 바탕과 용지 끝의 옅은 음영",
    fixed: true,
    thing: p => p.tint(0, 0, 74, 100, (c, r) => c < 24 + r / 2 && 233)
      .tint(240, 240, 74, 100, (c, r) => c < 24 + r / 2 && (c + r) % 2 > 0 && 190),
  },
  {
    name: "균일한 속이 없는 유색 망점",
    targets: ALL,
    thing: p => p.tint(150, 101, 200, 211, (c, r) => {
      const d = c + r - 199
      return d >= 0 && d < 12 && d % 2 === 0 && [250, 220, 220]
    }),
  },
  {
    name: "농도가 들쭉날쭉한 작은 색 면",
    targets: ALL,
    thing: p => p.slash(120, 120, 72, 0.25, (c, r) => {
      const v = 190 + Math.floor(c / 3) % 8 + (c >= 18 && (120 + Math.floor(c / 4) + r) % 2 ? 8 : 0)
      return [v + 10, v, v]
    }),
  },
  {
    name: "번져서 농도가 고르지 않은 가로선과 음영",
    fixed: true,
    thing: p => p.slash(60, 154, 420, 1 / 15, c => 154 + Math.floor((c + 60) / 3) % 10),
  },
  {
    name: "농도가 고르지 않은 옅은 사선 음영",
    thing: p => p.slash(60, 450, 420, -1, c => 227 + Math.floor((c + 60) / 3) % 10),
  },
  ...[[24, 60], [60, 24]].map(([w, h]): Scene => ({
    name: "옅은 차트를 지나는 가는 선",
    targets: ["export"],
    thing: p => p.tint(177, 207, 66, 66, () => [210, 250, 255]).tint(180, 210, w, h, (c, r) => {
      const along = h > w ? r : c
      return along >= 42 && along < 45 && 38
    }),
    mark: p => p.tint(180, 210, w, h, (c, r) => { // 차트 속 E 자
      const [across, along] = h > w ? [c, r] : [r, c]
      return (across < 9 || along < 9 || along >= 51 || along >= 24 && along < 33) && [165, 245, 205]
    }),
    clears: [[184, 214]],
  })),
  ...[[210, 250, 255], [255, 246, 210]].map((paper): Scene => ({
    name: "옅은 색으로 채운 차트",
    targets: ["export"],
    thing: p => p.tint(140, 104, 220, 200, () => paper),
    mark: p => p.tint(170, 104, 160, 200, (c, r) => {
      const d = c + r - 176
      return d >= 0 && d < 15 && [165, 205, 183]
    }),
    clears: [[210, 247]],
    halo: 2,
  })),
  {
    name: "빈 종이의 둥근 획과 고른 긴 획",
    targets: ["export"],
    thing: () => {},
    mark: p => p.tint(200, 180, 400, 260, (c, r) => {
      const arc = Math.abs(Math.hypot(c - 99, (r - 143) * 0.85) - 75) < 9
      const stem = Math.abs(r - 120) < 120 && Math.abs(c - 338 - (r - 120) * 0.22) < 7
      return (arc || stem) && 190
    }).tint(123, 66, 288, 15, c => c % 12 < 9 && [223, 189, 201]),
    clears: [[344, 394], [538, 300], [126, 72]],
  },
]

/** 색이 다른 화소의 자리 */
const changes = (a: Uint8Array, b: Uint8Array) => {
  const at: Array<[x: number, y: number]> = []
  for (let k = 0; k < a.length; k += 4) {
    if (a[k] !== b[k] || a[k + 1] !== b[k + 1] || a[k + 2] !== b[k + 2]) at.push([k / 4 % 600, Math.floor(k / 2400)])
  }
  return at
}

prop("넓은 사선은 밝아지고 사선이 덮지 않은 표·그림·글상자·음영은 한 화소도 바뀌지 않는다. 사선이 없으면 넣은 그림 그대로 나온다", 2 * SCENES.length, (g, i) => {
  const { name, targets = ["builtin"], fixed, thing, mark, clears = [], halo = 0, fades = [] } = SCENES[i % SCENES.length]
  const target = targets[Math.floor(i / SCENES.length) % targets.length]
  const p = new Page()
  if (!fixed) p.shift = [3 * g.int(-4, 4), 3 * g.int(-2, 4)]
  thing(p)
  const drawn = p.rgba.slice()
  const alone = reduce(p, target)
  assert.ok(mark ? !changes(drawn, alone).length : alone === p.rgba, `${name}: 사선이 없는데 바뀜`)
  if (!mark) return
  mark(p)
  const before = p.rgba.slice()
  const out = reduce(p, target)
  assert.deepEqual(changes(p.rgba, before), [], `${name}: 원본이 바뀜`)
  for (const [x, y] of clears) assert.ok(light(p, out, x, y) > light(p, before, x, y) + 15, `${name}: 사선이 남음 (${x}, ${y})`)
  // 사선이 덮은 화소와 그 둘레 halo 화소
  const covered = new Set<string>()
  for (const [x, y] of changes(drawn, before)) {
    for (let dy = -halo; dy <= halo; dy++) for (let dx = -halo; dx <= halo; dx++) covered.add(`${x + dx},${y + dy}`)
  }
  const known = (x: number, y: number) => fades.some(([left, top, w, h]) => x >= left && x < left + w && y >= top && y < top + h)
  const lost = changes(before, out).filter(([x, y]) => !covered.has(`${x},${y}`) && !known(x - p.shift[0], y - p.shift[1]))
  assert.deepEqual(lost.slice(0, 5), [], `${name}: 사선 밖 ${lost.length}화소가 바뀜`)
})

prop("사선은 색이 무엇이든 하얘지고 그 속의 본문 획과 점은 그대로 남는다. 유색 막에 덮인 잉크는 막과 색이 맞을 때만 막을 걷어 낸 회색이 된다", 15, (g, i) => {
  const film = [248, 156, 158]
  const p = new Page().marked([196, [250, 155, 160], [160, 155, 250], 232, film][i % 5])
  const before = p.rgba.slice()
  const out = reduce(p, g.pick(ALL))
  assert.deepEqual(p.rgba, before)
  assert.ok(out[p.at(200, 251) + 1] >= 250)
  assert.deepEqual([pixel(p, out, 200, 252), pixel(p, out, 200, 255)], [[32, 32, 32], [15, 15, 15]])
  if (i % 5 < 4) return
  p.dot(201, 251, [126, 34, 36]).dot(202, 251, [34, 36, 75]).dot(200, 248, [190, 192, 191]).dot(201, 248, [250, 240, 240])
  const inked = reduce(p, "export")
  const spots = [[201, 251], [202, 251], [200, 248], [201, 248]]
  assert.deepEqual(spots.map(([x, y]) => pixel(p, inked, x, y)), [[56, 56, 56], [34, 36, 75], [190, 192, 191], [255, 255, 255]])
  const side = new Page().slash(0, 150, 96, 1 / 3, film).dot(31, 166, [34, 36, 126]).dot(34, 166, [126, 34, 36])
  const cut = reduce(side, "export") // 쪽 끝에서 잘린 사선
  assert.deepEqual([pixel(side, cut, 31, 166), pixel(side, cut, 34, 166)], [[34, 36, 126], [56, 56, 56]])
})

// ─── 쪽 가장자리와 판형 ───

/** 18×18 네모 글자: 가운데 획이 있으면 B, 없으면 빈 상자 */
const letter = (middle: boolean, ink = 212) => (c: number, r: number) => (c < 4 || r < 4 || r >= 14 || c >= 14 || middle && r >= 6 && r <= 8) && ink

it("첫 쪽 여백에 세로로 셋 넘게 늘어선 글자는 내장 OCR 에서만 지우고, 하나뿐이면 그대로 둔다", () => {
  for (const x of [30, 552]) {
    const p = new Page().tint(x, 90, 18, 18, letter(true))
    assert.ok(reduce(p) === p.rgba)
    p.tint(x, 117, 18, 18, letter(true)).tint(x, 144, 18, 18, letter(true))
    for (const y of [90, 117, 144]) {
      assert.deepEqual([pixel(p, reduce(p), x + 1, y + 1)[0], pixel(p, reduce(p, "provider"), x + 1, y + 1)[0]], [255, 212])
    }
  }
  // 글자 하나가 두 세로획으로만 이뤄져도 함께 지우고, 그 위의 본문 점은 남긴다
  const p = new Page().tint(36, 90, 24, 24, c => (c < 3 || c >= 21) && 210)
  for (const y of [120, 150]) p.tint(36, y, 24, 24, (c, r) => (c < 3 || r < 3 || r >= 21 || c >= 21 || r >= 9 && r <= 11) && 210)
  const out = reduce(p.dot(36, 96, 16))
  assert.deepEqual([[37, 122], [37, 93], [36, 96]].map(([x, y]) => pixel(p, out, x, y)[0]), [255, 255, 16])
})

it("작은 회색 획은 같은 문서의 앞쪽 같은 자리에 되풀이될 때만 지우고, 되풀이된 체크박스와 숫자는 그대로 둔다", () => {
  const p = new Page().marked(195, 22), filter = new WatermarkFilter()
  assert.ok(reduce(p, "builtin", filter) === p.rgba)
  assert.ok(reduce(p, "builtin", filter) !== p.rgba)
  filter.apply(new Paper(400, 400).rgba, 400, 400) // 판형이 다른 쪽
  assert.ok(reduce(p, "builtin", filter) === p.rgba)
  const form = new Page(), again = new WatermarkFilter()
  SCENES.find(s => s.name.startsWith("여백의 빈 체크박스"))!.thing(form)
  for (let page = 0; page < 2; page++) {
    assert.deepEqual([[31, 91], [181, 211]].map(([x, y]) => pixel(form, reduce(form, "builtin", again), x, y)[0]), [212, 195])
  }
})

it("사진 가장자리의 고르지 않은 색 번짐과 머리말 띠에 겹친 로고는 되풀이돼도 남고, 본문 속 유색 획과 회색 띠에 붙은 획은 밝아진다", () => {
  const bleed = (p: Page, x: number, y: number, uneven: boolean, color = 46) => p.slash(x, y, 96, 1 / 3, (c, r) => {
    const v = 176 + (uneven && c >= 6 ? (c + r) % 2 * 9 + Math.floor(c / 12) : 0)
    return [v + color, v, v]
  })
  const photo = new Page()
  for (const x of [12, 240, 492]) for (const y of [12, 540]) bleed(photo, x, y, true)
  bleed(photo, 0, 180, true, 12)
  for (const target of ALL) {
    const filter = new WatermarkFilter()
    for (let page = 0; page < 2; page++) assert.ok(reduce(photo, target, filter) === photo.rgba)
  }
  bleed(photo, 12, 78, false)
  bleed(photo, 240, 360, true)
  const out = reduce(photo)
  const gain = (x: number, y: number) => light(photo, out, x, y) > light(photo, photo.rgba, x, y)
  assert.deepEqual([gain(36, 24), gain(36, 90), gain(264, 372)], [false, true, true])

  const head = new Page()
  const badge = (x: number, y: number, band: Color, inset = 0) =>
    head.tint(x + inset, y + inset / 6, 144 - inset, 6, () => band).slash(x, y + 6, 96, 1 / 3, [246, 165, 165])
  badge(360, 6, [221, 243, 255])
  badge(72, 6, 221)
  badge(216, 6, [221, 243, 255], 54)
  badge(360, 318, [221, 243, 255])
  for (const target of ALL) {
    const filter = new WatermarkFilter()
    for (let page = 0; page < 2; page++) {
      assert.deepEqual([[384, 24], [240, 24], [96, 24], [384, 336]].map(([x, y]) => pixel(head, reduce(head, target, filter), x, y)[1]), [165, 165, 255, 255])
    }
  }
})

it("긴 영수증 위아래 끝의 얼룩과 옅은 음영은 남고, 고른 회색 획은 내장 OCR 에서만, 유색 획은 어디서나 밝아진다", () => {
  const p = new Page(1200)
  const blot = (c: number, r: number) => c < 18 || (c + Math.floor(c / 3) + r) % 2 === 0 ? 209 : 217
  const filter = new WatermarkFilter()
  p.slash(120, 9, 90, 1 / 3, blot).slash(120, 99, 90, 1 / 3, blot).slash(120, 1089, 90, 1 / 3, 232)
  p.slash(330, 9, 90, 1 / 3, 209).slash(330, 1089, 90, 1 / 3, [240, 170, 170])
  const spots = [[144, 21], [144, 1101], [144, 111], [354, 21], [354, 1101]]
  const read = (out: Uint8Array) => spots.map(([x, y]) => pixel(p, out, x, y)[1]).map(v => v >= 245 ? 255 : v)
  assert.deepEqual(read(reduce(p, "builtin", filter)), [209, 232, 255, 255, 255])
  assert.equal(read(reduce(p, "builtin", filter))[0], 255) // 되풀이된 얼룩
  assert.deepEqual(read(reduce(p, "provider")).filter((_, i) => i !== 2), [209, 232, 209, 255])
})

it("바탕 음영이 넓은 종이에서는 음영과 농도가 같은 옅은 사선과 여백 글자는 남고, 농도가 다른 사선은 밝아진다", () => {
  for (const v of [235, 196]) for (const target of ALL) {
    const p = new Page().marked(v).tint(0, 0, 60, 600, () => 235), out = reduce(p, target)
    assert.deepEqual([pixel(p, out, 200, 251)[0], pixel(p, out, 200, 255)[0]], [v === 235 ? 235 : 255, 15])
  }
  const p = new Page(1200).marked(235).tint(0, 0, 60, 600, () => 235)
  for (const y of [540, 567, 594]) p.tint(552, y, 18, 18, letter(true, 235))
  for (const target of ALL) assert.ok(reduce(p, target) === p.rgba)
  p.tint(0, 0, 60, 600, () => 195)
  for (const target of ALL) assert.equal(pixel(p, reduce(p, target), 200, 251)[0], 255)
})

it("넓은 음영 위의 유색 막은 종이와 잉크에 같은 색이 남을 때만 내장 OCR 에서 밝아진다", () => {
  const film = [250, 155, 160]
  const shaded = (color: Color, wide = 81) => new Page().marked(color).tint(0, 0, wide, 600, () => 205)
  const filter = new WatermarkFilter()
  const inked = (wide?: number) => shaded(film, wide).tint(196, 255, 10, 1, () => [126, 34, 36]).dot(200, 254, [34, 36, 126])
  for (const color of [film, [160, 155, 250], [250, 231, 231], 195]) {
    const p = shaded(color)
    assert.ok(reduce(p, "builtin", filter) === p.rgba)
  }
  const twoTone = shaded(film).slash(150, 300, 30, -1, [126, 34, 36])
  const p = inked()
  const out = reduce(p, "builtin", filter)
  assert.ok(reduce(twoTone, "builtin", filter) === twoTone.rgba)
  assert.ok(pixel(p, out, 200, 255)[0] < 100)
  assert.deepEqual([[200, 251], [200, 254], [20, 20]].map(([x, y]) => pixel(p, out, x, y)[0]), [255, 34, 205])
  const next = new Page().marked(film, 22)
  assert.ok(reduce(next, "builtin", filter) === next.rgba) // 다음 쪽의 되풀이 근거로 쓰지 않는다
  assert.ok(reduce(p, "provider") === p.rgba)
  const wider = inked(90)
  assert.ok(reduce(wider) === wider.rgba)
})

/** 흰 종이를 paper 색으로 바꾼다 */
const onPaper = (p: Page, paper: Color = [244, 242, 240]) => p.tint(0, 0, p.w, p.h, (x, y) => p.rgba[p.at(x, y)] === 255 && paper)

it("흰 여백이 62% 를 채워야 보정하고, 여백은 마지막 화소의 세 채널과 불투명도까지 본다. 안쪽 여백이 넉넉하면 가장자리가 어두워도 같다", () => {
  const p = onPaper(new Page().marked(), [245, 245, 245]), end = p.rgba.length
  for (let k = end - 4, white = 0; k >= 0; k -= 4) if (p.rgba[k] === 245 && ++white > p.w * p.h * 0.62) p.rgba[k + 3] = 0
  assert.ok(reduce(p) !== p.rgba)
  for (let k = end - 4; k < end; k++) { p.rgba[k]--; assert.ok(reduce(p) === p.rgba); p.rgba[k]++ }
  const cut = p.rgba.subarray(0, -1)
  assert.ok(new WatermarkFilter().apply(cut, 600, 600) === cut)

  const clean = reduce(new Page().marked(), "export")
  for (let channel = 0; channel < 3; channel++) {
    const framed = new Page().marked()
    for (let y = 0; y < 600; y++) for (const x of [0, 599]) framed.rgba[framed.at(x, y) + channel] = 160
    const out = reduce(framed, "export")
    for (let y = 0; y < 600; y++) {
      assert.deepEqual(out.subarray(framed.at(1, y), framed.at(599, y)), clean.subarray(framed.at(1, y), framed.at(599, y)))
    }
  }
})

prop("홀수 크기에 버퍼 중간에서 시작하는 그림도 같게 보정하고 둘레 바이트는 건드리지 않는다. 사본은 고칠 것이 있을 때 한 번만 뜨고, 반투명한 획은 남긴다", 6, async (g, i) => {
  const w = 601
  const h = 603
  const source = [new Page(), new Page().marked(), new Page().marked([251, 180, 180])][i % 3]
  const from = g.int(1, 13)
  const tail = i % 3 === 1 ? 7 : 0
  const owner = new Uint8Array(w * h * 4 + 42).fill(217)
  const data = owner.subarray(from, from + w * h * 4 + tail).fill(255)
  for (let y = 0; y < 600; y++) data.set(source.rgba.subarray(source.at(0, y), source.at(600, y)), y * w * 4)
  for (let y = 0; y < h; y++) data.set([12, y % 100, 41, 255], (y * w + 2) * 4)
  const before = owner.slice()
  let copies = 0
  const out = new WatermarkFilter().apply(data, w, h, "export", original => { copies++; return new Uint8Array(original) })
  assert.deepEqual([copies, out === data], i % 3 ? [1, false] : [0, true])
  assert.deepEqual((await new PageImageSink("watermark-reduced").encode(1, { data, width: w, height: h })).data, encodePng(w, h, out))
  assert.deepEqual(owner, before)
  if (i % 3 < 2) return
  data[(251 * w + 200) * 4 + 3] = 254
  const kept = new WatermarkFilter().apply(data, w, h)
  assert.deepEqual([200, 201].map(x => kept[(251 * w + x) * 4 + 1]), [180, 255])
})

it("옅은 유색 테두리 안의 잉크가 유색이면 그대로 두고 중성 잉크면 테두리만 지운다", () => {
  for (const [ink, clean] of [[[26, 46, 145], false], [[40, 40, 40], true]] as const) {
    const p = new Page().tint(210, 60, 138, 24, c => c % 6 === 1 ? ink : c % 6 < 3 && [226, 236, 255]).tint(211, 60, 1, 3, () => [226, 236, 255])
    const out = reduce(p, "export")
    assert.equal(out !== p.rgba, clean)
    if (clean) assert.deepEqual([pixel(p, out, 240, 72)[0], pixel(p, out, 241, 72)[0]], [255, 40])
  }
})

it("옅은 종이의 망점은 남고 흰 종이의 번진 사선은 내보낼 때 밝아진다", () => {
  const p = new Page()
  for (const y of [150, 300, 450]) {
    p.tint(105, y - 60, 151, 121, (c, r) => {
      const x = c - 75, dy = r - 60, d = Math.abs(x) + 2 * Math.abs(dy)
      return d < 38 && x % 5 !== 0 && dy % 7 !== 0 ? d < 18 ? 235 : 236 : 240
    })
    for (let c = -54; c < 54; c++) {
      p.tint(420 + c, y - 4 + Math.round(c * 0.4), 1, 16, (_, r) => r < 4 || r >= 12 || Math.abs(c) > 49 ? 239 : 236)
    }
  }
  const out = reduce(p, "export")
  for (const y of [150, 300, 450]) assert.deepEqual([pixel(p, out, 181, y + 1)[0], pixel(p, out, 420, y + 3)[0]], [235, 255])
})

// ─── 쪽 전체에 되풀이된 옅은 사선 ───

/** 기울기 -1 로 center 마다 되풀이된 옅은 띠. dye 채널만 251 이고 나머지는 224~236 이다. (u, d) 는 띠를 따라간 자리와 띠 가운데에서 벗어난 거리 */
const BANDS: Record<string, (x: number, u: number, d: number) => boolean> = {
  문구: (x, _, d) => x % 48 < 28 && Math.abs(d) % 22 <= 5,
  점선: (_, u, d) => Math.abs(d) <= 25 && u % 96 < 18,
  평행선: (_, _u, d) => Math.abs(d) % 22 <= 3,
  막대: (_, u, d) => u % 96 < 36 && Math.min(Math.abs(d), Math.abs(Math.abs(d) - 22)) <= 3,
  "빈 원": (_, u, d) => Math.abs(Math.hypot((u + 50) % 70 - 35, d) - 21) <= 3.5,
  망점: (_, u, d) => Math.hypot((u + 480) % 15 - 7, (d + 60) % 15 - 7) <= 4,
}
function bands(centers: number[], dye: number | undefined, kind = "문구", flat = false, p = new Page(), top = 0) {
  if (dye !== undefined) for (let y = 0; y < 600; y += 31) p.tint(0, top + y, 600, 1, () => 25)
  for (const center of centers) for (let x = 0; x < 600; x++) for (let d = -32; d <= 32; d++) {
    const y = center + d - (flat ? 0 : x)
    if (y < 0 || y >= 600 || !BANDS[kind](x, x - y + 720, d)) continue
    const v = 224 + (x + y * 3) % 13, at = p.at(x, top + y), ink = Math.min(v, p.rgba[at])
    p.rgba.fill(ink, at, at + 3)
    p.rgba[at + (dye ?? 0)] += 251 - v
  }
  return p
}
const EVEN = [240, 555, 870]

it("두 방향 어느 쪽이든 셋 넘게 같은 간격으로 되풀이된 옅은 유색 문구만 내보낼 때 밝아지고, 겹친 본문·도장·반투명 점은 남는다", () => {
  const p = bands(EVEN, 0)
  const kept: Array<[number, Color]> = [[202, 20], [203, [200, 150, 210]], [204, 227], [205, [252, 230, 230, 100]], [330, [251, 230, 231]]]
  for (const [x, color] of kept) p.dot(x, 354, color)
  const out = reduce(p, "export")
  assert.ok(pixel(p, out, 201, 354)[1] >= 250)
  for (const [x, y] of [[214, 341], ...kept.map(([x]) => [x, 354])]) assert.deepEqual(pixel(p, out, x, y), pixel(p, p.rgba, x, y))
  for (const dye of [1, 2]) {
    const turned = rotateQuarter(bands(EVEN, dye).rgba, 600, 600, 90).rgba
    assert.ok(new WatermarkFilter().apply(turned, 600, 600, "export")[(398 * 600 + 354) * 4] >= 250)
  }
})

it("한두 줄뿐이거나 간격이 다르거나 색이 없는 사선, 가로 문구, 점선·평행선·빈 원·망점, 도표의 유색 격자는 그대로 둔다", () => {
  const chart = bands([], undefined).tint(30, 30, 540, 540, (c, r) => ((c + 30) % 90 < 3 || (r + 30) % 72 < 3) && [251, 230, 230])
  const sparse = [[555], [240, 555], [180, 450, 930]].map(centers => bands(centers, 0))
  const plain = [chart, ...sparse, bands(EVEN, undefined), bands(EVEN, 0, "점선"), bands([90, 300, 510], 0, "문구", true)]
  for (const p of [...plain, ...["평행선", "빈 원", "망점"].map(kind => bands(EVEN, 0, kind))]) {
    assert.ok(reduce(p, "export") === p.rgba)
    const turned = rotateQuarter(p.rgba, 600, 600, 90).rgba
    assert.ok(new WatermarkFilter().apply(turned, 600, 600, "export") === turned)
  }
})

it("색지의 되풀이 사선은 내보낼 때만 종이색이 된다. 본문과 진한 로고는 남고, 쪽 아래쪽에만 있어도 쪽을 뒤집어도 같다", () => {
  const p = onPaper(bands(EVEN, 0)).dot(203, 354, [248, 119, 42])
  const filter = new WatermarkFilter()
  const small = new Page().marked(195, 22)
  for (const target of ["builtin", "provider"] as const) assert.ok(reduce(p, target, filter) === p.rgba)
  const out = reduce(p, "export", filter)
  assert.equal(pixel(p, out, 201, 354)[1], 251)
  for (const [x, y] of [[203, 354], [201, 341], [10, 10]]) assert.deepEqual(pixel(p, out, x, y), pixel(p, p.rgba, x, y))
  assert.ok(reduce(small, "export", filter) === small.rgba) // 색지는 다음 쪽의 되풀이 근거가 아니다
  const low = onPaper(bands(EVEN, 0, "문구", false, new Page(1020), 420))
  const flipped = rotateQuarter(low.rgba, 600, 1020, 180).rgba
  assert.equal(pixel(low, reduce(low, "export"), 201, 774)[1], 251)
  assert.equal(new WatermarkFilter().apply(flipped, 600, 1020, "export")[(245 * 600 + 398) * 4 + 1], 251)
})

it("색지는 채널 차 11 까지, 가장자리 그림자 225 까지만 받아들이고 평행선·막대·빈 원은 색이 군데군데 빠져도 남긴다", () => {
  for (const [spread, low, kind, reduced] of [
    [9, 238, "문구", true], [11, 238, "문구", true], [12, 238, "문구", false],
    [4, 225, "문구", true], [4, 195, "문구", false],
    [10, 225, "평행선", false], [10, 225, "막대", false],
  ] as const) {
    const p = bands(EVEN, 2, kind)
    p.tint(0, 0, 600, 600, (x, y) => {
      const v = Math.min(242, low + Math.floor((242 - low) * 4 * x / 600))
      return p.rgba[p.at(x, y)] === 255 && [v + spread, v + 2, v]
    })
    for (const target of ["builtin", "provider"] as const) assert.ok(reduce(p, target) === p.rgba)
    const out = reduce(p, "export")
    assert.equal(out !== p.rgba, reduced, `${spread} ${low} ${kind}`)
    if (reduced) assert.deepEqual([pixel(p, out, 201, 354)[0], pixel(p, out, 0, 10)[2]], [251, low])
  }
  for (const kind of ["빈 원", "문구"]) {
    const p = onPaper(bands(EVEN, 0, kind))
    for (let k = 0, seed = 1; k < p.rgba.length; k += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      if (seed < 2 ** 30 && p.rgba[k] === 251) p.rgba[k] = p.rgba[k + 1]
    }
    assert.equal(reduce(p, "export") !== p.rgba, kind === "문구")
  }
  const stripes = onPaper(bands(EVEN, 0))
  stripes.tint(0, 0, 600, 600, (x, y) => stripes.rgba[stripes.at(x, y)] === 244 && (y * 600 + x) % 3 !== 1 && 30)
  const papers = [[237, 237, 237], [254, 240, 240], [244, 242, 240, 254]].map(paper => onPaper(bands(EVEN, 0), paper))
  for (const p of [stripes, onPaper(new Page().marked()), ...papers]) {
    assert.ok(reduce(p, "export") === p.rgba)
  }
})

it("1,200만 화소를 넘는 쪽은 OCR 입력은 그대로 두고 내보낼 때만 되풀이된 사선을 밝힌다", () => {
  const small = new Uint32Array(bands(EVEN, 0).rgba.buffer)
  const w = 3600
  const data = new Uint8Array(new Uint32Array(w * w).map((_, i) => small[Math.floor(i / w / 6) * 600 + Math.floor(i % w / 6)]).buffer)
  const at = (2124 * w + 1206) * 4 + 1
  for (const target of ["builtin", "provider"] as const) assert.ok(new WatermarkFilter().apply(data, w, w, target) === data)
  const before = data[at], out = new WatermarkFilter().apply(data, w, w, "export")
  assert.ok(before < 245 && out[at] >= 250 && data[at] === before)
})

// ─── 본문을 가로지르는 짙은 사선 문구 ───

/** 3×5 획으로 찍은 글자 아홉 */
const GLYPHS = [
  [6, 5, 5, 5, 6], [6, 5, 6, 5, 5], [2, 5, 7, 5, 5], [7, 4, 6, 4, 4], [7, 2, 2, 2, 2],
  [3, 4, 4, 4, 3], [2, 5, 5, 5, 2], [6, 5, 6, 4, 4], [5, 5, 2, 2, 2],
]
/** 가운데 띠를 따라간 자리 u(0~900)와 띠 가운데에서 벗어난 거리 v 에 획이 있는가 */
const MARKS: Record<string, (u: number, v: number) => boolean> = {
  문구: (u, v) => Math.abs(v) < 40 && (GLYPHS[Math.floor(u / 100)][Math.floor((v + 40) / 16)] & (4 >> Math.floor(u % 100 / 25))) > 0,
  한줄: (_, v) => Math.abs(v) < 12,
  두줄: (_, v) => Math.abs(v) >= 24 && Math.abs(v) <= 36,
  세줄: (_, v) => Math.abs(v) <= 5 || Math.abs(v) >= 28 && Math.abs(v) <= 40,
  빗금: u => Math.abs((u + 190) % 64 - 32) < 9,
  없음: () => false,
}
/** 휘도 127 의 사선이 짙은 본문 줄 위를 지나는 쪽. paper·shade 를 주면 흰 종이와 사선을 그 색으로 바꾼다 */
function dark(kind = "문구", { dir = 1, body = "글", paper = 255 as Color, shade = 127 as Color } = {}) {
  const p = new Page().tint(0, 0, 600, 600, (x, y) => {
    const u = x + 150 + dir * (y - 300), v = x - 300 - dir * (y - 300)
    return u >= 0 && u < 900 && Math.abs(v) <= 44 && MARKS[kind](u, v) ? shade : paper
  })
  const inked = (c: number, y: number) => {
    if (body === "외줄" && y !== 304 && c >= 176) return false
    return body === "괘선" || (c + 24) % (body === "빽빽" ? 13 : 26) < 8
  }
  if (body) for (let y = 112; y < 496; y += 24) p.tint(24, y, 552, 1, c => inked(c, y) && 24)
  return p
}
const tinted = (paper: readonly number[], ink = [0, 0, 0]) => ({ paper, shade: paper.map((c, i) => Math.round(c * 0.77 + ink[i] * 0.23)) })
const PLAIN = ["한줄", "두줄", "세줄", "빗금"]

prop("본문을 가로지르는 짙은 사선 문구는 어느 쪽으로 기울든 외부 OCR 과 내보내기에서 4분의 1 아래로 옅어지고 본문은 그대로다. 내장 OCR 은 손대지 않는다", 6, (_, i) => {
  const dir = i % 2 ? 1 : -1
  const p = dark("문구", { dir, body: ["글", "빽빽", "외줄"][i % 3] })
  const clean = dark("없음", { body: ["글", "빽빽", "외줄"][i % 3] }).rgba
  const before = p.rgba.slice()
  assert.ok(reduce(p) === p.rgba)
  for (const target of ["provider", "export"] as const) {
    const out = reduce(p, target)
    let left = 0, was = 0
    for (let k = 0; k < out.length; k += 4) {
      if (before[k] === clean[k]) assert.equal(out[k], before[k])
      left += Math.abs(clean[k] - out[k])
      was += Math.abs(clean[k] - before[k])
    }
    assert.ok(left < was / 4, `${was} → ${left}`)
  }
  assert.deepEqual(p.rgba, before)
})

it("짙은 사선 곁의 옅은 인쇄 번짐은 보정을 막지 않고, 유색 글자에 붙은 회색 윤곽은 남는다", () => {
  const p = dark().tint(210, 60, 138, 24, c => c % 6 === 1 ? [26, 46, 145] : c % 6 < 3 && [226, 236, 255])
  const out = reduce(p, "export")
  assert.ok(out.some((v, k) => p.rgba[k] === 127 && v > 127))
  assert.equal(pixel(p, out, 240, 72)[0], 226)
  for (const ink of [[235, 15, 32], [32, 15, 235]]) {
    const q = dark().dot(293, 294, ink).dot(294, 294, 190)
    assert.equal(pixel(q, reduce(q, "export"), 294, 294)[0], 190)
  }
})

it("본문 없이 괘선만 겹친 문구, 단선·평행선·빗금은 흰 종이와 색지 어디서나 그대로 둔다", () => {
  const papers = [{}, tinted([249, 241, 210]), tinted([230, 210, 180])]
  const plain = papers.flatMap(paper => PLAIN.map(kind => dark(kind, paper)))
  for (const p of [dark("문구", { body: "" }), dark("문구", { body: "괘선" }), dark("세줄", { dir: -1 }), ...plain]) {
    assert.ok(reduce(p, "export") === p.rgba)
  }
  const stairs = dark("없음", tinted([249, 241, 210]))
  for (let i = 0; i < 10; i++) stairs.tint(100 + i * 40, 130 + i * 26, 24, 52, () => tinted([249, 241, 210]).shade)
  assert.ok(reduce(stairs, "export") === stairs.rgba)
})

it("색지의 사선 문구는 내보낼 때만 85% 넘게 종이색으로 돌아가고 본문과 다른 색 점은 남는다", () => {
  const black = [0, 0, 0]
  for (const [paper, ink] of [
    [[249, 241, 210], black], [[224, 237, 245], black], [[249, 241, 210], [38, 70, 170]], [[224, 237, 245], [194, 32, 62]],
  ]) for (const dir of [1, -1]) {
    const color = tinted(paper, ink)
    const spots = (p: Page) => p.dot(300, 300, [206, 123, 164]).dot(293, 294, [206, color.shade[1], 92])
    const p = spots(dark("문구", { dir, ...color }))
    const clean = spots(dark("없음", color)).rgba
    for (const target of ["builtin", "provider"] as const) assert.ok(reduce(p, target) === p.rgba)
    const out = reduce(p, "export")
    let marks = 0, restored = 0
    for (let k = 0; k < out.length; k++) {
      if (p.rgba[k] === clean[k]) {
        assert.equal(out[k], clean[k])
        continue
      }
      marks++
      if (out[k] === clean[k]) restored++
    }
    assert.ok(restored > marks * 0.85, `${restored} / ${marks}`)
  }
})

it("한 채널만 어두운 밝은 종이에서는 굵은 획의 안쪽만 종이색으로 돌아가고, 그보다 어둡거나 짙은 색지는 그대로 둔다", () => {
  for (const paper of [[230, 210, 180], [180, 210, 230], [220, 180, 210]]) {
    const p = dark("문구", tinted(paper))
    const clean = dark("없음", tinted(paper)).rgba
    const out = reduce(p, "export")
    for (const target of ["builtin", "provider"] as const) assert.ok(reduce(p, target) === p.rgba)
    let marks = 0, restored = 0
    for (let k = 0; k < out.length; k += 4) {
      if (p.rgba[k] !== clean[k]) marks++
      if (p.rgba[k] === out[k]) continue
      restored++
      assert.deepEqual(out.subarray(k, k + 4), clean.subarray(k, k + 4))
      for (const near of [-2, 2, -1200, 1200]) assert.equal(p.rgba[k + near * 4], p.rgba[k]) // 본문에 접한 획 가장자리는 남긴다
    }
    assert.ok(restored > marks / 4, `${restored} / ${marks}`)
  }
  for (const paper of [[184, 178, 145], [246, 233, 145]]) {
    const p = dark("문구", tinted(paper))
    assert.ok(reduce(p, "export") === p.rgba)
  }
  // 홀수 크기와 홀수 시작 자리에서도 같고, 획이 조금이라도 비치면 손대지 않는다
  const page = dark("문구", tinted([230, 210, 180]))
  const [w, h] = [599, 597]
  const owner = new Uint8Array(w * h * 4 + 4)
  const view = owner.subarray(1, -3)
  for (let y = 0; y < h; y++) view.set(page.rgba.subarray(page.at(0, y), page.at(w, y)), y * w * 4)
  const read = (data: Uint8Array) => new WatermarkFilter().apply(data, w, h, "export")
  const out = read(view)
  assert.ok(out !== view)
  assert.deepEqual(out, read(view.slice()))
  for (let k = 0; k < view.length; k += 4) if (view[k] === 177) view[k + 3] = 254
  assert.ok(read(view) === view)
})

it("색지의 유색 사선 문구를 지울 때 가는 회색 선과 획에서 떨어진 혼합색 점은 남는다", () => {
  for (const dir of [1, -1]) {
    const p = dark("문구", { dir, paper: [240, 226, 212], shade: [164, 174, 207] })
    const clean = reduce(p, "export")
    const cut = p.at(0, 40)
    assert.ok(clean !== p.rgba)
    p.tint(50, 24, 500, 3, () => [180, 170, 159])
    const out = reduce(p, "export")
    assert.deepEqual(out.subarray(0, cut), p.rgba.subarray(0, cut))
    assert.deepEqual(out.subarray(cut), clean.subarray(cut))
    p.tint(299, 299, 3, 3, () => [240, 226, 212]).dot(300, 300, [202, 200, 210])
    assert.equal(pixel(p, reduce(p, "export"), 300, 300)[0], 202)
  }
})

// ─── 쪽 그림 내보내기와 삽화 ───

it("쪽 그림의 보정은 쪽 순서와 재시도에 상관없고, 사선이 삽화 하나 안에만 있을 때만 남긴다. 쪽을 돌려 세웠으면 삽화를 등록했어도 보정한다", async () => {
  const sink = new PageImageSink("watermark-reduced")
  const png = (p: Page) => encodePng(600, 600, p.rgba)
  const read = async (page: number, p: Page, turned = false) =>
    (await sink.encode(page, { data: p.rgba, width: 600, height: 600, ...turned && { transformed: true } })).data
  const small = new Page().marked(195, 22)
  for (const page of [2, 1, 1]) assert.deepEqual(await read(page, small), png(small))

  const marked = new Page().marked()
  const reduced = await read(1, marked)
  assert.notDeepEqual(reduced, png(marked))
  const whole = { x1: 140, y1: 280, x2: 360, y2: 510 }
  const register = (page: number, ...figures: Array<typeof whole>) => sink.protectFigures(page, sink.beginArtwork(600, 600)!, figures)
  register(2, whole)
  register(3, { ...whole, x2: 270 })
  register(4, whole, { x1: 0, y1: 0, x2: 600, y2: 280 })
  for (const [page, turned, kept, why] of [
    [2, true, false, "돌려 세운 쪽"],
    [2, false, true, "삽화 하나가 사선을 다 품은 쪽"],
    [3, false, false, "사선이 삽화를 벗어난 쪽"],
    [4, false, false, "그림 여럿으로 나뉜 쪽"],
    [1, false, false, "삽화가 없는 쪽"],
  ] as const) assert.deepEqual(await read(page, marked, turned), kept ? png(marked) : reduced, why)
})

it("보정이 옆 칸까지 번지면 PDF 에 적힌 채움색과 맞는 칸만 원래 색으로 되돌린다", () => {
  const p = new Page().marked()
  p.tint(245, 194, 30, 12, (c, r) => p.rgba[p.at(245 + c, 194 + r)] === 255 && 187)
  for (const rgb of [0xbbbbbb, 0x999999]) {
    const art = new PageArtwork(600, 600)
    art.fill({ x1: 245, x2: 275, y1: 394, y2: 406 }, rgb, 1)
    assert.ok(art.prepare([]))
    const out = new WatermarkFilter().apply(p.rgba, 600, 600, "export", undefined, art)
    assert.equal(pixel(p, out, 274, 205)[0], rgb === 0xbbbbbb ? 187 : 255)
    assert.ok(pixel(p, out, 320, 135)[0] > 225)
  }
})

/** 채움 칸을 그리기 앞뒤로 그린 ㄱ 꼴 글자 윤곽과, 그 칸이 원래 색으로 돌아와야 하는지 */
const OUTLINES: Array<{ name: string; order?: "앞" | "뒤"; shade?: number; far?: true; level?: true; restored: boolean }> = [
  { name: "윤곽이 없음", restored: true },
  { name: "바로 앞에 나란한 윤곽", order: "앞", restored: false },
  { name: "바로 뒤에 나란한 윤곽", order: "뒤", restored: false },
  { name: "색이 다른 윤곽", order: "뒤", shade: 180, restored: true },
  { name: "떨어진 윤곽", order: "뒤", far: true, restored: true },
  { name: "기울지 않은 칸", order: "뒤", level: true, restored: true },
]

it("보정이 지운 기운 채움 칸은 원래 색으로 되돌아오고, 바로 앞이나 뒤에 같은 색 글자 윤곽이 나란히 그려졌으면 글자 획이라 되돌리지 않는다", () => {
  for (const { name, order, shade = 204, far, level, restored } of OUTLINES) {
    const art = new PageArtwork(64, 64)
    const draw = (points: number[], v = 204) => {
      const path = [OPS.moveTo, ...Array(points.length / 2 - 1).fill(OPS.lineTo), OPS.closePath]
      return extractLines([OPS.setFillRGBColor, OPS.constructPath, OPS.fill], [[v, v, v], [path, points], []], art.fill).fillRects
    }
    const up = far ? 46 : 33
    const outline = () => draw([16, up, 40, up, 40, up + 4, 20, up + 4, 20, up + 12, 16, up + 12], shade)
    const rise = level ? 0 : 1
    if (order === "앞") outline()
    assert.equal(draw([16, 24, 40, 24 + rise, 40, 30 + rise, 16, 30]).length, 1) // 표 추출은 조금 기운 칸도 네모로 본다
    if (order === "뒤") outline()
    assert.ok(art.prepare([]))
    const cell = new Paper(64, 64).rect(16, 34, 12, 6, 204).rect(28, 34 - rise, 12, 6, 204).rgba
    const white = new Paper(64, 64).rgba
    const out = white.slice()
    art.keepShading(cell, out, 64, 64)
    assert.deepEqual(out, restored ? cell : white, name)
  }
})

const loadSharp = async (pdf: boolean) => {
  const sharp = await import("sharp").then(m => m.default).catch(() => null)
  return pdf && !await import("@hyzyla/pdfium").catch(() => null) ? null : sharp
}
/** 같은 문서를 보정하지 않은 쪽 그림과 보정한 쪽 그림으로 읽는다. 나머지 결과는 같아야 한다 */
async function pagePair(input: ArrayBuffer | Buffer, options: ParseOptions = { ocr: false }) {
  const read = async (format: ParseOptions["pageImages"]) => {
    const r = await parse(input, { ...options, pageImages: format })
    if (!r.success) assert.fail(r.error)
    const { pageImages: pages, ...doc } = r
    assert.equal(pages?.length, 1)
    return { page: pages![0], doc }
  }
  const before = await read("png"), after = await read("watermark-reduced")
  assert.deepEqual(after.doc, before.doc)
  assert.deepEqual(after.page, { ...before.page, data: after.page.data })
  return { original: before.page, page: after.page, doc: after.doc }
}

for (const pdf of [false, true]) {
  it(`${pdf ? "스캔 PDF" : "PNG"}: 쪽 그림은 watermark-reduced 일 때만, 외부 OCR 입력은 ocrWatermark 일 때만 사선이 밝아진다`, async t => {
    const sharp = await loadSharp(pdf)
    if (!sharp) return t.skip("선택 의존성 없음")
    const img = sharp(new Page().marked().rgba, { raw: { width: 600, height: 600, channels: 4 } })
    const input = Uint8Array.from(pdf ? imagePdf(await img.jpeg({ quality: 98 }).toBuffer(), 300, 300) : await img.png().toBuffer()).buffer
    const at = async (bytes: Uint8Array, x: number, y: number) => {
      const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
      return data[(Math.round(info.height * y / 600) * info.width + Math.round(info.width * x / 600)) * 4]
    }
    for (const mode of [undefined, false, true]) {
      const seen: Uint8Array[] = []
      const read = async (bytes: Uint8Array) => {
        seen.push(bytes.slice())
        return "본문"
      }
      const { original, page, doc } = await pagePair(input, { ocr: mode === undefined ? false : read, ocrWatermark: mode, ocrLines: true })
      assert.ok(await at(original.data, 250, 205) < 210 && await at(page.data, 250, 205) > 240)
      assert.ok(await at(page.data, 200, 255) < 100)
      if (mode === undefined) {
        assert.equal(!!doc.warnings?.some(w => w.code === "NEEDS_OCR"), pdf)
        continue
      }
      assert.equal(seen.length, 2)
      assert.deepEqual(seen[1], seen[0])
      assert.equal(await at(seen[0], 250, 205) > 240, mode)
    }
  })
}

it("PDF 의 삽화는 크기와 놓인 자리에 상관없이 남고, 그림 안쪽에 본문이 있으면 보정한다", async t => {
  const sharp = await loadSharp(true)
  if (!sharp) return t.skip("선택 의존성 없음")
  for (const { scale = 1, captionY, turned = false, kept = true, reads = 0 } of [
    { reads: 1 }, // 쪽을 채운 그림은 외부 OCR 로 읽는다
    { scale: 0.2 },
    { captionY: 28 }, // 그림 아래 설명
    { captionY: 81, kept: false }, // 그림 안쪽 본문
    { turned: true },
  ]) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="260"><rect width="840" height="260" fill="white"/>
      <path d="M 120 180 L 360 60 L 520 130" stroke="#bcbcbc" stroke-width="${scale === 1 ? 16 : 48}" fill="none"/></svg>`
    const input = figurePdf(await sharp(Buffer.from(svg)).jpeg({ quality: 98 }).toBuffer(), scale, captionY, turned)
    let calls = 0
    const read = async () => {
      calls++
      return "그림"
    }
    for (const ocr of [false, read] as const) {
      const { original, page } = await pagePair(input, { ocr, images: false })
      assert.equal(Buffer.from(original.data).equals(page.data), kept)
    }
    assert.equal(calls, 2 * reads)
  }
})

it("PDF 의 차트와 나란한 채움 칸은 남고 그 곁의 사선은 밝아진다", async t => {
  const sharp = await loadSharp(true)
  if (!sharp) return t.skip("선택 의존성 없음")
  const path = (points: number[][]) => points.map(([x, y], i) => `${x.toFixed(2)} ${y} ${i ? "l" : "m"}`).join(" ") + " h f Q\n"
  // 높이 4pt 마다 폭이 물결치는 차트
  const samples = Array.from({ length: 31 }, (_, i) => ({ y: 90 + 4 * i, w: 2 + 9 * Math.sin(i * Math.PI / 10) ** 4 }))
  const wave = [...samples.map(({ y, w }) => [130 - w, y]), ...samples.map(({ y, w }) => [130 + w, y]).reverse()]
  // 고르게 잘라 반올림한 사선은 차트 표본처럼 보여도 두께가 일정하다
  const edge = Array.from({ length: 21 }, (_, i) => [203 + 4.75 * i, 101 + Math.round(4.75 * i)])
  const cells = [76, 148.9].map(x => `q 0.92 0.92 1 rg ${x} 177 72 22 re f Q\n` + pdfText(x + 2, 182, "Period", 14))
  // keep 은 그대로여야 할 네모 [왼쪽, 아래, 오른쪽, 위], clear 는 사선이 밝아져야 할 점이다
  for (const { w, h, content, stripe, keep: [x0, y0, x1, y1], clear } of [
    {
      w: 360, h: 290, keep: [118, 90, 142, 210], clear: [254, 144],
      content: [
        pdfText(25, 256, "Measured response for two devices"),
        "q 0.74 0.84 0.91 rg " + path(wave),
        pdfText(30, 32, "Test conditions and frequency range"),
      ],
      stripe: "q 0.73 g " + path([...edge, ...edge.map(([x, y]) => [x + 8, y - 8]).reverse()]),
    },
    {
      w: 420, h: 390, keep: [82, 195, 90, 197], clear: [246, 201],
      content: [
        pdfText(28, 347, "Address and delivery charges for each region", 11),
        ...cells,
        pdfText(28, 55, "Expenses, funds and local sales", 12),
      ],
      stripe: "q 0.76 G 9 w 110 120 m 320 245 l S Q\n",
    },
  ]) for (const extra of ["", stripe]) {
    const { original, page } = await pagePair(makePdf([{ w, h, content: content.join("") + extra }]))
    const raw = (d: Uint8Array) => sharp(d).ensureAlpha().raw().toBuffer()
    const before = await raw(original.data)
    const after = await raw(page.data)
    if (!extra) {
      assert.ok(before.equals(after))
      continue
    }
    const at = (x: number, y: number) => 4 * (Math.round((h - y) * original.height / h) * original.width + Math.round(x * original.width / w))
    for (let y = y0; y <= y1; y++) assert.ok(before.subarray(at(x0, y), at(x1, y)).equals(after.subarray(at(x0, y), at(x1, y))))
    assert.ok(before[at(clear[0], clear[1])] < 210 && after[at(clear[0], clear[1])] > 240)
  }
})

it("ocrWatermark 는 켰을 때만 설정에 실리고 참·거짓이 아니면 거부한다", () => {
  assert.equal(builtinOcrConfig({ ocr: true }).watermark, undefined)
  assert.equal(builtinOcrConfig({ ocrWatermark: true }).watermark, true)
  assert.equal(cliOcrEngineOptions({ ocrWatermark: true }).ocrWatermark, true)
  assert.match(validateOcrOptions({ ocrWatermark: "on" as never })!, /ocrWatermark/)
})

// ─── 보정한 쪽의 줄 순서와 줄 머리 기호 ───

/** 한 행에 놓인 상자들 [가로 자리, 위에서 내려온 거리, 높이]. 읽혀야 할 차례로 적는다. h 는 줄 높이, step 은 높이의 20% 다 */
const ROWS: Record<string, (g: Gen, h: number, step: number) => number[][]> = {
  "한 행": (g, h, step) => [10, 160, 310].map(x => [x, g.int(0, step), h]),
  계단: (_, h, step) => [[160, step, h], [310, 0, h], [10, 2 * step, h]],
  "키가 다름": (_, h, step) => [[160, 0, 2 * h], [10, step, h]],
  "가로로 겹침": (_, h, step) => [[80, 0, h], [10, step, h]],
}

prop("보정한 쪽에서 첫 상자와 높이의 72% 넘게 겹치는 줄 상자는 한 행으로 보고 왼쪽부터 읽는다. 키가 크게 다르거나 가로로 겹치면 따로 읽고, 보정하지 않은 쪽은 위부터 읽는다. 원래 상자는 바뀌지 않는다", 80, g => {
  const items: OcrItem[] = []
  const want: string[] = []
  for (let row = 0; row < g.int(1, 4); row++) {
    const h = g.int(24, 40)
    const boxes = ROWS[g.pick(["한 행", ...Object.keys(ROWS)])](g, h, Math.ceil(h * 0.2))
    for (const [i, [x, dy, tall]] of boxes.entries()) {
      want.push(`${row}${i}`)
      items.push({ text: `${row}${i}`, x, y: row * 120 + dy, w: 100, h: tall, confidence: 1 })
    }
  }
  const input = g.shuffle(items)
  const before = structuredClone(input)
  const read = (filtered: boolean) => pageLines(1, 600, 800, 1, 0, input, [], false, undefined, filtered).lines.map(l => l.text)
  assert.deepEqual(read(true), want)
  assert.deepEqual(read(false), [...items].sort((a, b) => a.y - b.y || a.x - b.x).map(l => l.text))
  assert.deepEqual(input, before)
})

it("보정으로 흐려진 줄 머리의 ○·○○·⑪ 은 원본에 그 고리가 있을 때만 되살리고, 글이 바뀌면 글자 자리를 뺀다", () => {
  const read = (text: string, draw: (p: Paper) => void, h: number) => {
    const p = new Paper(100, h)
    const line: OcrItem = { text, x: 0, y: 0, w: 100, h, confidence: 0.98, chars: [] }
    draw(p)
    restoreWatermarkLeads([line], p.rgba, 100)
    assert.equal(line.chars === undefined, line.text !== text)
    return line.text
  }
  const ring = (cx: number, rx: number, r = 11) => (p: Paper) => {
    const cy = Math.floor(p.h / 2)
    for (let y = 0; y < p.h; y++) for (let x = 0; x < 100; x++) {
      if (Math.abs(Math.hypot(x - cx, (y - cy) * rx / r) - rx) < 0.7) p.rect(x, y, 1, 1)
    }
  }
  const circle = ring(14, 13, 13)
  const bar = (x: number) => (p: Paper) => { p.rect(x, 9, 1, 15) }
  const all = (...draws: Array<(p: Paper) => void>) => (p: Paper) => { for (const d of draws) d(p) }
  const ones = [bar(8), bar(20)]
  for (const [text, draw, want] of [
    ["11)본문", all(), "11)본문"],
    ["ㅇ본문", all(), "ㅇ본문"],
    ["ㅇ본문", circle, "○본문"],
    ["11)본문", circle, "11)본문"],
    ["11)본문", all(circle, ones[0]), "11)본문"],
    ["11)본문", all(circle, ...ones), "⑪본문"],
    ["21)본문", all(circle, ...ones), "21)본문"],
  ] as const) assert.equal(read(text, draw, 32), want)
  // 두 고리의 가로 반지름과 되살린 글. 0 은 고리가 없다는 뜻이다
  for (const [text, left, right, want] of [
    ["○0원", 11, 6, "○0원"], ["○0시", 6, 11, "○0시"], ["○0시", 11, 0, "○0시"], ["○00명", 11, 11, "○00명"], ["○0시", 11, 11, "○○시"],
  ] as const) assert.equal(read(text, all(ring(12, left), ...right ? [ring(39, right)] : []), 25), want)
})
