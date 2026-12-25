/** OCR 글자 모양 판정이 지켜야 할 것: 성분마다 번호 하나, 고리마다 원문자 하나, 어떤 상자에서도 던지지 않는다. 식으로 닫히는 것은 bench/ocr-proofs/glyph.smt2 에 있다 */

import { it } from "node:test"
import assert from "node:assert/strict"
import { type Gen, gen, prop } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"
import { components, forgetInk, grayAt, grayCrop, inkStats } from "../src/ocr/ink.js"
import { checkboxFrames } from "../src/ocr/checkbox-frames.js"
import { restoreGlyphs, ringAsks, ringGlyph, trimInklessEnds } from "../src/ocr/glyph-restore.js"
import * as shapes from "../src/ocr/glyph-shapes.js"

const whole = (p: Paper) => ({ x: 0, y: 0, w: p.w, h: p.h })
const inked = (p: Paper) => { const gray = p.gray(); return [gray, p.w, p.h, inkStats(gray)] as const }
type Inked = ReturnType<typeof inked>
const restore = (p: Paper, text: string, steps: number[], rings: Array<{ x0: number; x1: number; glyph: string }> = []) => restoreGlyphs(p.rgba, p.w, whole(p), text, steps, 1, {}, rings)

/** 획·네모·고리·잡티를 되는대로 그린 줄. 가끔 상자를 꿰는 괘선이 선다 */
function doodle(g: Gen, w = g.int(1, 150), h = g.int(1, 48)): Paper {
  const p = new Paper(w, h)
  for (let k = g.int(0, 9); k > 0; k--) {
    const x = g.int(0, w), y = g.int(0, h), s = g.int(1, h), t = g.int(1, 4)
    g.pick([() => p.rect(x, y, g.int(1, s), g.int(1, s)), () => p.frame(x, y, s, s, t), () => p.ring(x, y, s / 2, t), () => p.stroke(x, y, g.int(0, w), g.int(0, h), t), () => p.rect(x, 0, t, h)])()
  }
  return p
}

// ─── 잉크 성분 ───

/** 화소마다 번져 나가며 다시 구한 8-이웃 성분 — 첫 화소 차례 */
function flood(on: (i: number) => boolean, w: number, h: number): number[][] {
  const seen = new Set<number>(), out: number[][] = []
  for (let i = 0; i < w * h; i++) {
    if (!on(i) || seen.has(i)) continue
    const cells = [i]
    seen.add(i)
    for (const p of cells) {
      for (const [dx, dy] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) {
        const x = p % w + dx, y = Math.floor(p / w) + dy, q = y * w + x
        if (x >= 0 && x < w && y >= 0 && y < h && on(q) && !seen.has(q)) { seen.add(q); cells.push(q) }
      }
    }
    out.push(cells)
  }
  return out
}
function sameParts(gray: Uint8Array, w: number, h: number, ink: Inked[3], crop?: "tight") {
  const { comps, label } = components(gray, w, h, ink, crop), parts = flood(i => ink.darkInk ? gray[i] <= ink.threshold : gray[i] > ink.threshold, w, h)
  const boxes = parts.map(cells => {
    const xs = cells.map(i => i % w), ys = cells.map(i => Math.floor(i / w)), id = label[cells[0]]
    const box = { x0: Math.min(...xs), x1: Math.max(...xs) + 1, y0: Math.min(...ys), y1: Math.max(...ys) + 1, id }
    // 외곽의 모든 행과 열에 제 화소가 있고, 번호는 그 화소들만 쓴다
    assert.ok(id > 0 && new Set(xs).size === box.x1 - box.x0 && new Set(ys).size === box.y1 - box.y0 && label.reduce((n, v) => n + +(v === id), 0) === cells.length && cells.every(i => label[i] === id))
    return box
  })
  assert.deepEqual(comps, boxes.filter(b => (crop === "tight" || b.y1 - b.y0 < h * 0.85) && b.x1 - b.x0 < w * 0.85))
  assert.equal(label.filter(v => v).length, parts.flat().length)
}
it("4×4 그림 65,536개 모두에서 성분은 번져 나가며 구한 것과 화소까지 같고 번호가 겹치지 않는다", () => {
  for (let bits = 0; bits < 65536; bits++) sameParts(Uint8Array.from({ length: 16 }, (_, i) => (bits >> i & 1 ? 0 : 255)), 4, 4, { threshold: 127, darkInk: true, contrast: 255, inkRatio: 0 })
}) // glyph-01 glyph-31 glyph-32 glyph-36
prop("큰 그림에서도 성분은 번져 나가며 구한 것과 같다 — 상자를 꿰는 괘선은 목록에서만 빠지고 번호는 따로 갖는다", 300, g => {
  const [gray, w, h, ink] = inked(doodle(g, g.int(1, 70), g.int(1, 30)))
  sameParts(gray, w, h, ink, g.pick([undefined, "tight" as const]))
}) // glyph-01 glyph-31 glyph-32 glyph-36
it("칸 괘선 옆 두 획은 괘선이 없을 때처럼 두 획이다", () => {
  const draw = () => new Paper(200, 50).rect(40, 12, 3, 26).rect(60, 12, 3, 26).rect(120, 12, 26, 26)
  for (const p of [draw(), draw().rect(50, 0, 2, 50)]) {
    assert.equal(shapes.romanStems(...inked(p), -Infinity, 133), 2)
    assert.equal(restore(p, "II가", [41, 61, 132]), "II가")
  }
}) // glyph-01
it("문턱과 휘도 256×256 가지 모두에서 잉크는 문턱 이하(밝은 잉크는 초과)이고, 고리를 다시 볼 때 늦춘 문턱은 그 잉크를 모두 품는다", () => {
  const ramp = Uint8Array.from({ length: 256 }, (_, v) => v)
  for (const darkInk of [true, false]) for (let t = 0; t < 256; t++) {
    const mark = (threshold: number) => components(ramp, 256, 1, { threshold, darkInk, contrast: 0, inkRatio: 0 }).label, now = mark(t), late = mark(darkInk ? t + (255 - t) / 2 : t / 2)
    ramp.forEach(v => { assert.equal(now[v] > 0, darkInk ? v <= t : v > t); assert.ok(!now[v] || late[v]) })
  }
}) // glyph-39
prop("grayAt 은 휘도를 줄 세운 rank 번째 값이다", 500, g => {
  const gray = Uint8Array.from(g.times(g.int(1, 30), () => g.pick([0, 1, 127, 254, 255, g.int(0, 255)])))
  ;[...gray].sort((a, b) => a - b).forEach((v, k) => assert.equal(grayAt(gray, k), v))
}) // glyph-14

prop("떠 둔 상자를 다시 달라고 해도 쪽에서 새로 뜬 것과 같다 — 상자가 기억하는 수를 넘거나 쪽을 고쳐 써도(forgetInk 뒤)", 30, g => {
  const p = doodle(g, 60, 30), boxes = g.times(80, () => { const x = g.int(0, 55), y = g.int(0, 25); return { x, y, w: g.int(1, 60 - x), h: g.int(1, 30 - y) } })
  for (let round = 0; round < 3; round++) {
    for (const b of g.shuffle([...boxes, ...boxes])) assert.deepEqual(grayCrop(p.rgba, p.w, b), p.gray(b.x, b.y, b.w, b.h))
    p.rect(g.int(0, 40), g.int(0, 20), 20, 10, g.int(0, 255))
    forgetInk(p.rgba)
  }
}) // glyph-55
it("증명이 실수로 옮긴 배율의 올림·내림·반올림은 5,000 까지 모든 크기에서 정수로 셈한 값과 같다", () => {
  const exact = { floor: (p: number) => (p - p % 100) / 100, round: (p: number) => (p + 50 - (p + 50) % 100) / 100, ceil: (p: number) => (p + 99 - (p + 99) % 100) / 100 }
  for (const [how, rates] of [["round", [10, 15, 20, 60, 80]], ["floor", [25, 30, 40, 80]], ["ceil", [20, 60, 70]]] as const) {
    for (const r of rates) for (let size = 1; size <= 5000; size++) assert.equal(Math[how](size * (r / 100)), exact[how](size * r), `${how} ${r}% ${size}`)
  }
}) // glyph-33 glyph-34 glyph-35 glyph-38 glyph-44 glyph-46 glyph-47 glyph-50

// ─── 원문자 ───

const block = (p: Paper, x: number) => p.rect(x, 10, 26, 28)
/** 가운데 (cx, 24) 에 고리를 안팎으로 그리고 속에 숫자 획을 둔다 */
const ringed = (p: Paper, cx: number, radii: number[], cy = 24) => { for (const r of radii) p.ring(cx, cy, r, 2); return p.rect(cx - 2, cy - 7, 4, 14) }

prop("고리는 겹고리여도 원문자 하나라 한 번만 묻고, 묻는 상자는 속 글자만 감싸며, 되묻은 답은 고리마다 한 번씩 왼쪽부터 들어간다", 300, g => {
  const n = g.int(1, 4), lead = g.chance(0.5), p = new Paper(n * 44 + 120, 48), at = g.times(n, k => 62 + 44 * k), read = g.chance(0.3)
  if (lead) block(p, 5)
  for (const cx of at) ringed(p, cx, g.pick([[17], [17, 12], [18, 14, 10]]), g.int(22, 26))
  block(p, n * 44 + 50)
  // 고리 하나는 다른 번호로 읽히기도 한다
  const seen = read ? g.int(0, n - 1) : -1, text = (lead ? "가" : "") + (read ? "⑨" : "") + "나", steps = [...lead ? [18] : [], ...read ? [at[seen] - 0.5] : [], n * 44 + 62]
  const asks = ringAsks(p.rgba, p.w, whole(p), text, steps, 1), glyph = (x0: number) => "①②③④"[at.findIndex(cx => x0 < cx && cx < x0 + 40)]
  assert.deepEqual(asks.map(a => a.box).sort((a, b) => a.x - b.x).map(b => [b.x, b.w, b.h]), at.map(cx => [cx - 3, 6, 16]))
  assert.equal(restore(p, text, steps, asks.map(a => ({ ...a, glyph: glyph(a.x0) }))), (lead ? "가" : "") + "①②③④".slice(0, n) + "나")
}) // glyph-03 glyph-04 glyph-16 glyph-18 glyph-40 glyph-53

prop("글자 하나는 제 자리를 품은 고리 가운데 가장 가까운(같으면 앞) 고리의 원문자로 바뀌고, 나머지 고리는 앞뒤에 왼쪽부터 들어간다", 1000, g => {
  const at = g.int(20, 80), rings = g.times(g.int(0, 5), k => { const x0 = g.int(0, 90); return { x0, x1: x0 + g.int(4, 40), glyph: "①②③④⑤"[k] } }), far = (r: { x0: number; x1: number }) => Math.abs((r.x0 + r.x1) / 2 - at)
  const holding = rings.filter(r => r.x0 <= at && at <= r.x1), own = holding.find(r => holding.every(o => far(r) <= far(o)))
  const rest = rings.filter(r => r !== own).sort((a, b) => a.x0 - b.x0), side = (right: boolean) => rest.filter(r => r.x0 > at === right).map(r => r.glyph).join("")
  assert.equal(restore(new Paper(130, 20), "가", [at - 0.5], rings), side(false) + (own?.glyph ?? "가") + side(true))
}) // glyph-17 glyph-18 glyph-53

prop("숫자를 품은 고리는 둥글든 네모든 원문자 하나다 — 글자층도 네모 숫자를 ① 로 옮긴다", 200, g => {
  const s = g.int(18, 34), t = g.int(1, 3), p = block(block(new Paper(170, 48), 60), 100)
  if (g.chance(0.5)) p.frame(24 - s / 2, 24 - s / 2, s, s, t)
  else p.ring(24, 24, s / 2, t)
  p.rect(23, 24 - s / 5, 2, s * 0.4)
  assert.equal(restore(p, "1가나", [23.5, 72, 112]), "①가나")
  assert.equal(ringAsks(p.rgba, p.w, whole(p), "가나", [72, 112], 1).length, 1)
}) // glyph-02

prop("고리 하나에 든 글자 둘 가운데 고리 가운데에 가까운 하나만 원문자가 된다", 200, g => {
  const p = block(block(ringed(new Paper(170, 48), 24, [17]), 60), 100), [a, b] = [g.num(10, 38), g.num(10, 38)].sort((x, y) => x - y), text = g.pick(["1a", "aㄱ", "ㄴ2"])
  const got = restore(p, text + "가나", [a - 0.5, b - 0.5, 72, 112]), near = Math.abs(a - 24) <= Math.abs(b - 24) ? 0 : 1
  assert.equal(got, [...text].map((c, i) => i === near ? ringGlyph(c) : c).join("") + "가나")
}) // glyph-05

it("고리 속 글자로는 BMP 65,536자와 홀자모 여섯 가지 모두에서 정해진 원문자 79자나 null 만 낸다", () => {
  const seen = new Set<string>()
  for (const jamo of [null, "ㄱ", "ㄴ", "ㄷ", "ㄹ", "ㅁ"]) for (const sure of [0.4, 1]) for (let c = 0; c < 65536; c++) seen.add(ringGlyph(String.fromCharCode(c), jamo, sure) ?? "")
  const span = (from: string, n: number) => Array.from({ length: n }, (_, i) => String.fromCharCode(from.charCodeAt(0) + i))
  const all = ["", ...span("①", 9), ...span("㉠", 14), ...span("㉮", 14), ...span("ⓐ", 26), ...[..."ABDEFGHIJKLMNPQRTY"].map(c => String.fromCharCode(c.charCodeAt(0) - 65 + 0x24b6))]
  assert.deepEqual([...seen].filter(c => !all.includes(c)), [])
}) // glyph-19
it("고리를 버리고 읽은 글자 91자는 저마다 제 원문자가 되고, 겹자모와 고리 없는 글자는 그대로다", () => {
  const plain = block(block(new Paper(170, 48).rect(22, 17, 4, 14), 60), 100), ring = block(block(ringed(new Paper(170, 48), 24, [17]), 60), 100)
  const letters = [..."123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ", ...Array.from({ length: 30 }, (_, i) => String.fromCharCode(0x3131 + i))]
  for (const c of letters) {
    // ㅇ·I·o·O·c·C 는 고리·로마 숫자 판정이 먼저 고칠 수 있어 고리 없는 쪽만 견준다
    const want = /[1-9a-zCSUVWXZ]/.test(c) || "ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ".includes(c)
    if (!/[1IㅇoOcC]/.test(c)) assert.equal(restore(plain, c + "가나", [23.5, 72, 112]), c + "가나")
    assert.equal(/^[①-⑨ⓐ-ⓩ㉠-㉭]가나$/.test(restore(ring, c + "가나", [23.5, 72, 112])), want, c)
  }
}) // glyph-20

// ─── 체크 칸 ───

prop("붙은 두 칸을 표시 글자 하나로 읽었으면 표시 있는 칸이 그 글자를 갖고 옆 빈칸은 덮어쓰지 않는다", 150, g => {
  const s = g.int(20, 24), gap = g.int(4, 9), left = g.chance(0.5), p = new Paper(220, 40).frame(10, 9, s, s).frame(10 + s + gap, 9, s, s), x = left ? 10 : 10 + s + gap
  p.stroke(x + 5, 14, x + s - 6, s + 3, 3)
  for (const x of [74, 109, 144]) p.rect(x, 8, 6, 24).rect(x + 12, 8, 14, 6).rect(x + 12, 22, 14, 8)
  assert.equal(restore(p, "√동의함", [10 + s + gap / 2 - 0.5, 86, 121, 156]), "☑동의함")
}) // glyph-06

prop("칸 후보는 줄 상자 안의 정사각이고, 자리를 좁혀 찾은 것은 다 찾은 뒤 그 자리만 고른 것과 같다", 300, g => {
  const p = doodle(g, g.int(30, 150), g.int(30, 48)), s = g.int(10, 28)
  // 아랫변이 상자 끝에 걸친 칸도 둔다
  p.frame(g.int(0, p.w - s), p.h - s + g.int(-1, 2), s, s, g.int(1, 2))
  const all = checkboxFrames(...inked(p)), a = g.int(0, p.w), wanted = (x0: number, x1: number) => x0 >= a && x1 <= a + 60
  assert.ok(all.every(f => f.x0 >= 0 && f.x0 < f.x1 && f.x1 < p.w && f.y0 >= 0 && f.y0 < f.y1 && f.y1 < p.h))
  assert.deepEqual(checkboxFrames(...inked(p), wanted), all.filter(f => wanted(f.x0, f.x1)))
}) // glyph-54

// ─── 어떤 상자에서도 ───

/** 모양 판정 모두. x 를 받는 것은 줄 안팎의 자리로 부른다 */
const judges = (g: Gen, w: number): Array<(p: Inked) => unknown> => {
  const x = g.num(-5, w + 5), y = g.pick([Infinity, g.num(x, w + 9)]), from = g.pick([-Infinity, x]), hangul = g.chance(0.5)
  return [shapes.leadingTriangle, shapes.arrowGlyph, shapes.leadingRingPair, shapes.ringBoxes, shapes.gapGlyphs, checkboxFrames].map(f => (p: Inked) => f(...p))
    .concat([shapes.bracketFeatures, shapes.quoteHead, shapes.ringBullet, shapes.dashRatio, shapes.discAt, shapes.serifOne, shapes.starRun, shapes.leadingRing, shapes.leadingBullet].map(f => (p: Inked) => f(...p, x)))
    .concat([p => shapes.slantedPair(...p, from, y), p => shapes.romanStems(...p, from, y, hangul), p => shapes.circledAt(...p, [x, y])])
}
prop("모양 판정은 1×1 부터 어떤 그림에서도 던지지 않고, 유한한 수만 내며, 그림을 고치지 않고, 부르는 차례와 상관없이 같은 답을 낸다", 700, (g, i) => {
  const p = doodle(g), a = inked(p), fns = judges(gen(i), p.w), once = fns.map(f => f(a))
  JSON.stringify(once, (_, v) => { assert.ok(typeof v !== "number" || Number.isFinite(v)); return v })
  const b = inked(p), again = new Map(g.shuffle(fns.map((f, k) => [k, f] as const)).map(([k, f]) => [k, f(b)]))
  // 갈무리를 거치지 않은 새 그림에서도, 차례를 섞어도 같다
  assert.deepEqual(fns.map((_, k) => again.get(k)), once)
  assert.deepEqual(a[0], p.gray())
  const f = shapes.bracketFeatures(...a, g.num(0, p.w)), r = shapes.quoteHead(...a, g.num(0, p.w)), rings = shapes.ringBoxes(...a)
  if (f) assert.ok([f.top, f.bottom, f.fill].every(v => v > 0 && v <= 1) && f.taper >= 0 && f.taper < 1)
  assert.ok(r === null || r >= 0 && r < 1)
  for (const { x0, x1, y0, y1, inner: n, jamo } of rings) assert.ok(x0 >= 0 && x0 < n.x0 && n.x0 < n.x1 && n.x1 < x1 && x1 <= p.w && y0 < n.y0 && n.y1 < y1 && (jamo === null || "ㄱㄴㄷㄹㅁ".includes(jamo)))
}) // glyph-30 glyph-35 glyph-40 glyph-41 glyph-42 glyph-52

it("조각이 십만 개 넘는 줄무늬 그림에서도 던지거나 멎지 않고, 글은 읽은 그대로다", () => {
  const w = 1800, h = 1992, p = new Paper(w, h)
  for (let y = 2; y < h - 10; y += 11) for (let x = 2; x < w - 2; x += 2) for (let k = 0; k < 10; k++) p.rgba.fill(0, ((y + k) * w + x) * 4, ((y + k) * w + x) * 4 + 3)
  assert.equal(components(...inked(p)).comps.length, 161640)
  assert.equal(restore(p, "가1-나", [100, 300, 500, 700]), "가1-나")
  assert.deepEqual(ringAsks(p.rgba, w, whole(p), "가나", [100, 700], 1), [])
}) // glyph-08

prop("줄 머리 도형은 첫 글자 자리와 상관없이 같은 기호고, 첫 글자가 뒤로 갈수록 덮임은 한 번만 거짓으로 바뀐다", 300, g => {
  const p = doodle(g, g.int(40, 120), g.int(24, 40)), size = g.int(12, 20)
  if (g.chance(0.7)) g.pick([() => p.rect(2, 8, size, size), () => p.ring(12, 16, size / 2), () => p.frame(2, 6, size, size)])()
  const seen = g.times(8, k => shapes.leadingBullet(...inked(p), k * 8)), flips = seen.map(s => +!!s?.covers)
  assert.equal(new Set(seen.map(s => s?.mark)).size, 1)
  assert.deepEqual(flips, [...flips].sort((a, b) => b - a))
}) // glyph-51

prop("세로 획 하나에서 셋까지만 그 수를 세고, 넷부터는 로마 숫자로 만들지 않는다", 60, (g, i) => {
  const n = i % 6, p = new Paper(120, 40)
  for (let k = 0; k < n; k++) p.rect(10 + k * 9, 6, 3, 28)
  p.rect(85, 6, 28, 28)
  assert.equal(shapes.romanStems(...inked(p), -Infinity, 99), n >= 1 && n <= 3 ? n : null)
  assert.equal(restore(p, "I가", [10 + n * 4.5, 98]), n === 2 || n === 3 ? "ⅠⅡⅢ"[n - 1] + "가" : "I가")
}) // glyph-24

it("가운데가 같은 거리면 앞 조각을, 따옴표 머리만 뒤 조각을 고른다", () => {
  const span = (x0: number) => ({ x0, x1: x0 + 4 }), items = [span(0), span(10), span(20)]
  for (let cx = 0; cx <= 24; cx += 0.5) assert.equal(shapes.nearest(items, cx), items[cx <= 7 ? 0 : cx <= 17 ? 1 : 2])
  // 머리가 아래인 조각과 위인 조각을 40 에서 같은 거리에 둔다
  const p = new Paper(120, 40).rect(33, 12, 4, 4).rect(34, 8, 2, 4).rect(43, 8, 4, 4).rect(44, 12, 2, 4).rect(70, 6, 28, 30)
  assert.ok(shapes.quoteHead(...inked(p), 40)! < 0.47)
  assert.ok(shapes.quoteHead(...inked(p), 39.5)! > 0.47)
}) // glyph-36

// ─── 글과 자리의 짝 ───

prop("글과 자리의 수가 어긋나면 아무것도 바꾸지 않고, 맞으면 한글을 하나도 잃지 않으며, 줄 끝 무늬 글자는 두 번 떼어도 같다", 700, g => {
  const p = doodle(g, g.int(20, 150), g.int(12, 48)), chars = g.times(g.int(1, 8), () => g.pick([g.word(1), g.word(1), ..."1aI|-·*□√[]「' ,"])), text = chars.join("")
  let x = 0
  const steps = chars.map(() => x += g.num(1, p.w / chars.length)), trim = (t: string, s: number[]) => trimInklessEnds(p.rgba, p.w, whole(p), t, s, 1), hangul = (t: string) => t.replace(/[^가-힣]/g, "")
  for (const off of [steps.slice(1), [...steps, x]]) {
    assert.equal(restore(p, text, off), text)
    assert.deepEqual(ringAsks(p.rgba, p.w, whole(p), text, off, 1), [])
    assert.deepEqual(trim(text, off), { text, steps: off })
  }
  assert.equal(hangul(restore(p, text, steps)), hangul(text))
  const cut = trim(text, steps), from = steps.indexOf(cut.steps[0])
  assert.deepEqual(cut, { text: chars.slice(from, from + cut.steps.length).join(""), steps: steps.slice(from, from + cut.steps.length) })
  assert.deepEqual(trim(cut.text, cut.steps), cut)
}) // glyph-10 glyph-11 glyph-12 glyph-21

prop("나란한 두 세로 획은 위아래 끝이 안으로 꺾인 꺾쇠면 체크 칸이고, 꺾이지 않았으면 아니다", 60, g => {
  const h = g.int(22, 36), wide = Math.round(h * g.num(0.9, 1.2)), hook = g.chance(0.5) ? Math.round(h * g.num(0.26, 0.3)) : 2, x = 20, y = 12
  const p = new Paper(x + wide + 40, h + 24).rect(x, y, 2, h, 60).rect(x + wide - 2, y, 2, h, 60)
  for (const j of [y, y + h - 2]) p.rect(x, j, hook, 2, 60).rect(x + wide - hook, j, hook, 2, 60)
  const found = checkboxFrames(...inked(p))
  assert.deepEqual([found.some(f => f.kind === "[]"), found.some(f => f.checked)], [hook > 2, false])
}) // 꺾쇠 칸의 모서리

it("줄기가 불룩한 둥근 괄호와 굵은 글자 덩어리는 체크 칸이 아니다", () => {
  const p = new Paper(240, 48, 245)
  for (let y = 12; y <= 36; y++) { const dx = Math.round((y - 24) ** 2 / 30); p.rect(120 + dx, y, 2, 1, 60).rect(144 - dx, y, 2, 1, 60) }
  p.rect(190, 10, 11, 29, 40).rect(210, 10, 11, 29, 40).rect(190, 10, 31, 7, 40)
  assert.deepEqual(checkboxFrames(...inked(p)), [])
}) // 꺾쇠 칸의 모서리

it("폭이 높이의 0.54~0.67배인 좁은 꺾쇠 칸도 갈고리와 모서리가 맞으면 칸으로 되살린다", () => {
  const sizes = [[27, 15], [31, 17], [35, 19], [37, 20], [37, 21], [38, 21], [39, 21], [39, 23]] // 위아래 획을 잴 안쪽이 남지 않는 폭
  for (let h = 22; h <= 40; h++) for (let d = Math.ceil(h * 0.6); d <= h * 0.67; d++) sizes.push([h, d])
  for (const [h, d] of sizes) {
    const p = new Paper(Math.round(h * 6.5), Math.round(h * 1.35)), y = Math.round((p.h - h) / 2), t = Math.max(1, Math.round(h * 0.06)), hook = Math.max(3, Math.round(h * 0.22)), at = [6 + d / 2]
    for (const [x, tip] of [[6, 6], [6 + d, 6 + d + t - hook]]) p.rect(x, y, t, h, 20).rect(tip, y, hook, t, 20).rect(tip, y + h - t, hook, t, 20)
    for (let k = 0; k < h * 0.5; k++) p.rect(6 + Math.round(d * 0.35 + k * 0.4 * d / h), y + Math.round(h * 0.28) + k, 2, 1, 20)
    for (let k = 0; k < 3; k++) { const x = 6 + d + Math.round(h * (0.5 + k * 1.05)), w = Math.round(h * 0.7); p.rect(x, y + 3, 3, h - 6, 20).rect(x, y + 3, w, 3, 20).rect(x + w, y + 3, 3, h - 6, 20); at.push(x + h * 0.35) }
    assert.equal(restore(p, "√동의함", at.map(x => x - 0.5)), "[√]동의함", `${h}×${d}`)
  }
}) // lines-51 lines-52
