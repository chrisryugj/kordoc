/**
 * 좁은 닫힌 상자에 쌓인 줄 다시 읽기 (stacked-cell-lines): 조직도 상자 "통합 / 고용 / 정책국" 은 줄 간격 없이 쌓여 쪽 검출이 아랫줄만
 * 잡았다. 상자 안을 줄 띠로 갈라 띠마다 읽고, 확신해 읽었던 원래 줄을 다 담으면서 더 길 때만 바꾼다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { rereadStackedCells, type LineReader } from "../src/ocr/stacked-cell-lines.js"
import type { OcrItem } from "../src/ocr/engine.js"
import { DEFAULT_OCR_TUNING, OcrEngine } from "../src/ocr/engine.js"

const W = 600, H = 500
const seg = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1, x2, y2, thicknessPx: 1 })
// 상자 (100~180, 100~200): 안쪽은 104~176 × 104~196
const ruling = { horizontals: [seg(100, 100, 180, 100), seg(100, 200, 180, 200)], verticals: [seg(100, 100, 100, 200), seg(180, 100, 180, 200)] }

/** 줄 띠(y0~y1)마다 글자 잉크를 그린 쪽. gap 은 띠 사이 행에 남기는 가는 잉크 폭(0 이면 빈 행) */
function page(bands: Array<[number, number]>, gap = 0): Uint8Array {
  const rgba = new Uint8Array(W * H * 4).fill(255)
  const dot = (x: number, y: number) => rgba.fill(0, (y * W + x) * 4, (y * W + x) * 4 + 3)
  // 행마다 잉크 열을 엇갈려 둔다: 같은 열에만 잉크가 있으면 세로 괘선으로 보여 줄 띠 투영에서 빠진다
  for (const [y0, y1] of bands) for (let y = y0; y < y1; y++) for (let x = 112 + (y % 3) * 2; x < 168; x += 6) { dot(x, y); dot(x + 1, y) }
  if (gap) for (let i = 0; i + 1 < bands.length; i++) for (let y = bands[i][1]; y < bands[i + 1][0]; y++) for (let x = 138; x < 138 + gap; x++) dot(x, y)
  return rgba
}
/** 쪽 한 줄 높이(26px)를 정하는 상자 밖 줄 여덟 */
const body: OcrItem[] = Array.from({ length: 8 }, (_, i) => ({ text: "본문 글줄입니다", x: 250, y: 60 + i * 40, w: 200, h: 26, confidence: 0.99 }))
const line = (text: string, y: number, confidence = 1): OcrItem => ({ text, x: 112, y, w: 56, h: 26, confidence })

function reader(texts: string[], asked: number[], confidence = 1): LineReader {
  return {
    recognizePage: async () => [],
    recognizeLines: async (_rgba, _width, boxes) => {
      asked.push(boxes.length)
      return boxes.map((b, i) => ({ text: texts[i], x: b.x, y: b.y, w: b.w, h: b.h, confidence }))
    },
  }
}

describe("좁은 닫힌 상자에 쌓인 줄 다시 읽기 (rereadStackedCells)", () => {
  const three: Array<[number, number]> = [[108, 134], [138, 164], [168, 194]]
  it("읽힌 줄보다 줄 띠가 많은 상자를 띠마다 읽어 원래 줄과 바꾼다", async () => {
    const asked: number[] = [], old = line("정책국", 168)
    const out = await rereadStackedCells(reader(["통합", "고용", "정책국"], asked), DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, old])
    assert.deepEqual(asked, [3])
    assert.deepEqual(out.add.map(it => it.text), ["통합", "고용", "정책국"])
    assert.deepEqual([...out.drop], [old])
    // 줄 좌표는 띠 자리다(위에서 아래로)
    assert.ok(out.add[0].y < out.add[1].y && out.add[1].y < out.add[2].y && out.add[0].y >= 100 && out.add[2].y + out.add[2].h <= 200)
  })
  it("줄끼리 맞닿아 빈 행이 없는 두 줄은 골짜기 행에서 가른다", async () => {
    const asked: number[] = [], old = line("운열", 110, 0.65), low = line("지원과", 142)
    const out = await rereadStackedCells(reader(["운영", "지원과"], asked), DEFAULT_OCR_TUNING, page([[110, 136], [140, 166]], 2), W, H, ruling, [...body, old, low])
    assert.deepEqual(asked, [2])
    // 흐리게 읽힌 줄("운열" 0.65)은 같은 길이로도 바꾼다
    assert.deepEqual(out.add.map(it => it.text), ["운영", "지원과"])
    assert.equal(out.drop.size, 2)
  })
  it("줄마다 이미 확신해 읽힌 상자는 다시 읽지 않는다", async () => {
    const asked: number[] = []
    const had = [line("통합", 108), line("고용", 138), line("정책국", 168)]
    const out = await rereadStackedCells(reader(["통합", "고용", "정책국"], asked), DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, ...had])
    assert.deepEqual(asked, [])
    assert.equal(out.add.length, 0)
  })
  it("띠 하나라도 흐리게 읽히거나, 확신해 읽었던 원래 줄이 빠지면 그대로 둔다", async () => {
    const old = line("정책국", 168)
    for (const [texts, conf] of [[["통합", "고용", "정책국"], 0.8], [["통합", "고용", "정책관"], 1]] as const) {
      const out = await rereadStackedCells(reader([...texts], [], conf), DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, old])
      assert.equal(out.add.length, 0, texts.join("/"))
      assert.equal(out.drop.size, 0)
    }
  })
  it("원래 줄과 같은 글로 읽힌 띠는 신뢰도 문턱을 다시 걸지 않는다", async () => {
    const old = line("(6)", 168, 0.86)
    const r: LineReader = { recognizePage: async () => [], recognizeLines: async (_r, _w, boxes) => boxes.map((b, i) => ({ text: ["지방", "노동청", "(6)"][i], x: b.x, y: b.y, w: b.w, h: b.h, confidence: [1, 1, 0.86][i] })) }
    const out = await rereadStackedCells(r, DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, old])
    assert.deepEqual(out.add.map(it => it.text), ["지방", "노동청", "(6)"])
  })
  it("겹선 때문에 몇 px 다르게 또 잡힌 같은 칸은 한 번만 바꾼다", async () => {
    // 오른쪽 변이 2px 떨어진 겹선: 두 상자를 다 바꾸면 같은 줄이 두 번 나갔다("지원 가능 / 지원 가능 / 의관대학 / 의관대학")
    const asked: number[] = [], old = line("정책국", 168)
    const twice = { horizontals: [seg(100, 100, 182, 100), seg(100, 200, 182, 200)], verticals: [...ruling.verticals, seg(182, 100, 182, 200)] }
    const out = await rereadStackedCells(reader(["통합", "고용", "정책국"], asked), DEFAULT_OCR_TUNING, page(three), W, H, twice, [...body, old])
    assert.deepEqual(asked, [3])
    assert.deepEqual(out.add.map(it => it.text), ["통합", "고용", "정책국"])
  })
  it("큰 칸 안의 작은 칸처럼 상자가 겹치면 한쪽만 바꾼다", async () => {
    // 큰 칸(100~180 × 100~200) 오른쪽 아래에 작은 칸(140~180 × 155~200): 둘 다 바꾸면 아랫줄이 두 번 나간다
    const asked: number[] = [], nested = { horizontals: [...ruling.horizontals, seg(140, 155, 180, 155)], verticals: [...ruling.verticals, seg(140, 155, 140, 200)] }
    const out = await rereadStackedCells(reader(["통합", "정책국", "정책", "국"], asked), DEFAULT_OCR_TUNING, page([[108, 134], [162, 176], [180, 194]]), W, H, nested, body)
    assert.deepEqual(asked, [4])
    assert.deepEqual(out.add.map(it => it.text), ["통합", "정책국"])
  })
  it("칸이 많은 표도 끝 열까지 본다", async () => {
    // 14열 10행(칸 140개): 상한이 다시 읽는 상자가 아니라 후보에 걸려 왼쪽 여섯 열만 봤다
    const xs = Array.from({ length: 15 }, (_, i) => 20 + i * 40), ys = Array.from({ length: 11 }, (_, i) => 10 + i * 48)
    const grid = { horizontals: ys.map(y => seg(20, y, 580, y)), verticals: xs.map(x => seg(x, 10, x, 490)) }
    const rgba = new Uint8Array(W * H * 4).fill(255)
    for (const y0 of [448, 470]) for (let y = y0; y < y0 + 15; y++) for (let x = 548 + (y % 3) * 2; x < 572; x += 6) rgba.fill(0, (y * W + x) * 4, (y * W + x + 1) * 4 + 3)
    const out = await rereadStackedCells(reader(["행위자", "비율"], []), DEFAULT_OCR_TUNING, rgba, W, H, grid, body)
    assert.deepEqual(out.add.map(it => it.text), ["행위자", "비율"])
  })
  it("줄 띠가 읽혔던 줄의 행보다 적으면 그대로 둔다", async () => {
    // 아래 두 줄이 한 띠(36px, 한 줄 높이의 1.4배)로 묶였다: 띠대로 바꾸면 흐리게 읽혔던 "(별표)" 가 사라진다
    const asked: number[] = [], had = [line("지원가능", 105), { ...line("의관대학", 147), h: 18 }, { ...line("(별표)", 165, 0.89), h: 18 }]
    const out = await rereadStackedCells(reader(["지원 가능", "의관대학"], asked), DEFAULT_OCR_TUNING, page([[105, 131], [147, 183]]), W, H, ruling, [...body, ...had])
    assert.deepEqual(asked, [])
    assert.equal(out.drop.size, 0)
    // 띠 수는 맞아도 글자가 안 읽힌 띠를 빼고 남은 줄이 행보다 적으면 마찬가지다
    const rows = [line("지원가능", 108), line("의관대학", 138), line("(별표)", 168, 0.89)]
    assert.equal((await rereadStackedCells(reader(["지원 가능", "의관대학", "."], []), DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, ...rows])).add.length, 0)
  })
  it("띠 상자가 원래 줄의 잉크를 다 못 덮으면 읽지 않는다", async () => {
    // 괘선에 바짝 붙은 수의 끝자리는 안쪽 여백에 잘린다: 잘린 crop 을 "11,45/" 로 확신해 읽었다
    const asked: number[] = [], had = [line("9,114", 108), { ...line("11,457", 138, 0.85), w: 68 }]
    const out = await rereadStackedCells(reader(["9,114", "11,45/", "3,085"], asked), DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, ...had])
    assert.deepEqual(asked, [])
    assert.equal(out.add.length, 0)
  })
  it("글자·숫자가 그대로면 부호가 늘 때만 바꾼다", async () => {
    const two: Array<[number, number]> = [[108, 134], [150, 176]]
    const swap = async (had: string, got: string) => (await rereadStackedCells(reader(["연장", got], []), DEFAULT_OCR_TUNING, page(two), W, H, ruling, [...body, line("연장", 108), line(had, 150, 0.85)])).add.map(it => it.text)
    assert.deepEqual(await swap("(m", "(m)"), ["연장", "(m)"])
    // 쉼표를 잃은 읽기는 나아진 것이 아니다
    assert.deepEqual(await swap("3,395,868,000", "3,395,868000"), [])
    assert.deepEqual(await swap("(m)", "(m)"), [])
  })
  it("글자·숫자가 같은 줄은 부호가 많은 쪽 글을 쓴다", async () => {
    // 다른 줄이 나아져 상자를 바꿀 때도 "-4.1" 이 "4.1" 로 부호를 잃지 않는다
    const two: Array<[number, number]> = [[108, 134], [150, 176]], had = [line("-4.1", 108, 0.85), line("이", 150, 0.7)]
    const out = await rereadStackedCells(reader(["4.1", "0"], []), DEFAULT_OCR_TUNING, page(two), W, H, ruling, [...body, ...had])
    assert.deepEqual(out.add.map(it => it.text), ["-4.1", "0"])
    // 흐리게 읽혔던 줄의 군더더기 부호("'8.7.")는 되살리지 않는다
    const noisy = await rereadStackedCells(reader(["8.7", "0"], []), DEFAULT_OCR_TUNING, page(two), W, H, ruling, [...body, line("'8.7.", 108, 0.8), line("이", 150, 0.7)])
    assert.deepEqual(noisy.add.map(it => it.text), ["8.7", "0"])
    // 원래 줄이 부호를 놓쳤으면 띠에서 읽은 부호를 쓴다
    const minus = await rereadStackedCells(reader(["-4.1", "0"], []), DEFAULT_OCR_TUNING, page(two), W, H, ruling, [...body, line("4.1", 108), line("이", 150, 0.7)])
    assert.deepEqual(minus.add.map(it => it.text), ["-4.1", "0"])
    // 확신해 읽었던 줄의 부호를 바꿔 읽은 것("2.240")은 원래대로 두고 놓친 줄만 더한다
    const sums = await rereadStackedCells(reader(["36,653", "2.240", "34,413"], []), DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, line("36,653", 108), line("2,240", 138, 0.98)])
    assert.deepEqual(sums.add.map(it => it.text), ["36,653", "2,240", "34,413"])
    // 옆 행 줄이 조금 겹쳐 있어도 그 행의 부호를 옮겨 오지 않는다: 값 줄 "0.0" 이 아래 구성비 줄 "(0.0)" 이 됐다
    const share = [line("0.0", 108, 0.99), { ...line("(0.O)", 128, 0.6), h: 48 }]
    const kept = await rereadStackedCells(reader(["0.0", "(0.0)"], []), DEFAULT_OCR_TUNING, page(two), W, H, ruling, [...body, ...share])
    assert.deepEqual(kept.add.map(it => it.text), ["0.0", "(0.0)"])
  })
  it("표시 기호 줄은 바꾸지 않고 남긴다", async () => {
    // 기호만 든 띠는 줄로 세지 않으므로, 원래 줄 "●" 까지 지우면 기호가 사라진다
    const mark = line("●", 108, 0.89)
    const out = await rereadStackedCells(reader([".", "완료", "보고"], []), DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, mark])
    assert.deepEqual(out.add.map(it => it.text), ["완료", "보고"])
    assert.equal(out.drop.size, 0)
    // 사전 밖 ● 는 "•" 로도 읽힌다
    assert.equal((await rereadStackedCells(reader([".", "완료", "보고"], []), DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, line("•", 108, 0.54)])).drop.size, 0)
    // 그 자리를 글자("0")로 읽었으면 기호와 겹쳐 나가므로 그대로 둔다
    assert.equal((await rereadStackedCells(reader(["0", "완료", "보고"], []), DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, mark])).add.length, 0)
  })
  it("글과 한 행인 표시 기호를 새 줄이 함께 읽었으면 원래 기호 줄은 뺀다", async () => {
    // "■ 남 / □ 여" 가 "■ 남 / □ / □ 여" 로 두 번 나갔다
    const two: Array<[number, number]> = [[108, 134], [150, 176]], mark = { ...line("□", 152), w: 18, h: 20 }
    const out = await rereadStackedCells(reader(["■ 남", "□ 여"], []), DEFAULT_OCR_TUNING, page(two), W, H, ruling, [...body, mark])
    assert.deepEqual(out.add.map(it => it.text), ["■ 남", "□ 여"])
    assert.deepEqual([...out.drop], [mark])
  })
  it("이웃 칸 글을 잃거나 두 번 내지 않는다", async () => {
    // 흐리게 읽혔어도 이웃 칸까지 걸친 줄은 이웃 칸 글("1,250")을 함께 읽은 것일 수 있다
    const wide = { ...line("지원과 1,250", 138, 0.85), w: 120 }
    assert.equal((await rereadStackedCells(reader(["운영", "지원과", "팀"], []), DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, wide])).add.length, 0)
    // 상자 여백만큼 걸친 흐린 줄과 여러 줄이 눌린 글(0.75 아래)은 바꾼다
    for (const old of [{ ...wide, w: 86 }, { ...wide, text: "저", confidence: 0.69 }]) {
      assert.equal((await rereadStackedCells(reader(["운영", "지원과", "팀"], []), DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, old])).add.length, 3)
    }
    // 넘친 끝에 이웃 칸 줄이 닿아 있으면 그 글자 끝자락을 문 것이다("정책관 | 서비스 / 정책관" 을 "나정책관" 0.81 로)
    const bitten = { ...line("나정책관", 168, 0.81), x: 74, w: 94 }, left = { ...line("정책관", 168), x: 20 }
    assert.equal((await rereadStackedCells(reader(["고용", "서비스", "정책관"], []), DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, bitten, left])).add.length, 3)
    assert.equal((await rereadStackedCells(reader(["고용", "서비스", "정책관"], []), DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, bitten])).add.length, 0)
    // 이웃 줄이 이 칸 글까지 물어 읽었으면 그 자리를 또 읽지 않는다
    const near = { ...line("지원과 1", 168), x: 60, w: 78 }
    const tight: LineReader = { recognizePage: async () => [], recognizeLines: async (_r, _w, bs) => bs.map((b, i) => ({ text: ["15", "27", "1"][i], x: 118, y: b.y, w: 14, h: b.h, confidence: 1 })) }
    assert.equal((await rereadStackedCells(tight, DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, near])).add.length, 0)
  })
  it("확신해 읽었던 줄은 같은 자리의 줄이 담아야 한다", async () => {
    // 이어 붙인 글("10050")에는 "100" 이 들지만 어느 줄도 "100" 이 아니다
    const two: Array<[number, number]> = [[108, 134], [150, 176]]
    assert.equal((await rereadStackedCells(reader(["10", "050"], []), DEFAULT_OCR_TUNING, page(two), W, H, ruling, [...body, line("100", 108)])).add.length, 0)
    // 다른 행("15")에 우연히 든 것도 담은 것이 아니다
    assert.equal((await rereadStackedCells(reader(["15", "27", "7"], []), DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, line("1", 168)])).add.length, 0)
  })
  it("넓은 칸·한 줄 칸·줄 높이를 모르는 쪽·줄 읽기를 못 하는 인식기에서는 아무것도 하지 않는다", async () => {
    const asked: number[] = [], old = line("정책국", 168), r = reader(["통합", "고용", "정책국"], asked)
    const wide = { horizontals: [seg(100, 100, 400, 100), seg(100, 200, 400, 200)], verticals: [seg(100, 100, 100, 200), seg(400, 100, 400, 200)] }
    assert.equal((await rereadStackedCells(r, DEFAULT_OCR_TUNING, page(three), W, H, wide, [...body.map(b => ({ ...b, x: 420 })), old])).add.length, 0)
    assert.equal((await rereadStackedCells(r, DEFAULT_OCR_TUNING, page([[168, 194]]), W, H, ruling, [...body, old])).add.length, 0)
    assert.equal((await rereadStackedCells(r, DEFAULT_OCR_TUNING, page(three), W, H, ruling, [old])).add.length, 0)
    assert.deepEqual(asked, [])
    assert.equal((await rereadStackedCells({ recognizePage: async () => [] }, DEFAULT_OCR_TUNING, page(three), W, H, ruling, [...body, old])).add.length, 0)
  })
})

/** 인식 사전에 △ 가 없어 "△674" 를 "674" 로 확신해 읽는다: 흐린 깨진 글자를 부호 빠진 그럴듯한 수로 바꾸면 감액이 증액이 된다 */
describe("다시 읽은 숫자 줄의 부호 (recognizeLines)", () => {
  const box = { x: 0, y: 0, w: 200, h: 40 }
  /** 왼쪽부터 잉크: "t" 속 빈 삼각형, "|" 키 큰 세로 획, "w" 여는 괄호와 붙은 △ 만큼 넓은 덩어리 */
  const read = async (text: string, shapes: string, steps = [...text].map((_, i) => i)) => {
    const rgba = new Uint8Array(200 * 40 * 4).fill(255)
    const dot = (x: number, y: number) => rgba.fill(0, (y * 200 + x) * 4, (y * 200 + x) * 4 + 3)
    ;[...shapes].forEach((c, i) => {
      const x0 = 10 + i * 26
      if (c !== "t") for (let y = 10; y < 32; y++) for (let x = x0; x < x0 + (c === "w" ? 24 : 10); x++) dot(x, y)
      else for (let r = 0; r < 20; r++) for (let d = 0; d <= r; d++) if (d >= r - 2 || r >= 18) { dot(x0 + 10 - (d >> 1), 12 + r); dot(x0 + 10 + (d >> 1), 12 + r) }
    })
    const engine = Object.create(OcrEngine.prototype)
    engine.recognizeJobs = async () => [{ text, confidence: 0.99, steps, stepPx: 5 }]
    return (await engine.recognizeLines(rgba, 200, [box]))[0]?.text ?? null
  }
  it("숫자 앞 △ 를 모양으로 되살린다", async () => {
    assert.equal(await read("674", "t|||"), "△674")
    assert.equal(await read("674", "|||"), "674")
    // 단위가 붙은 줄도 같다("△12명"·"△0.4%p" 가 "12명"·"0.4%p" 로 나왔다)
    assert.equal(await read("12명", "t||||"), "△12명")
    assert.equal(await read("0.4%p", "t||||"), "△0.4%p")
  })
  it("못 읽은 키 큰 기호가 남은 숫자 줄은 버린다", async () => {
    // 괄호 안 △("(△42)")와 모양을 못 알아본 머리 기호: 부호를 모르는 수는 내지 않는다
    assert.equal(await read("(42)", "|t|||"), null)
    assert.equal(await read("267", "||||"), null)
    assert.equal(await read("4%p", "||||"), null)
    // 한글이 든 줄은 한 글자가 여러 덩어리라 세지 않고, 첫 숫자(다섯째 시점, 덩어리 2) 왼쪽에 덩어리가 따로 있는지로 본다
    assert.equal(await read("3세대", "||||||"), "3세대")
    assert.equal(await read("3세대", "||||||", [9, 14, 19]), null)
    // 괄호 안도 같다: "(△3명)" 이 "(3명)" 으로 나왔다. △ 가 없으면 괄호 바로 뒤가 숫자다
    assert.equal(await read("(3명)", "|t||||", [2, 13, 18, 24]), null)
    assert.equal(await read("(8개", "||||", [2, 8, 13]), "(8개")
    assert.equal(await read("(1명)", "w|||", [2, 8, 13, 18]), null)
  })
})
