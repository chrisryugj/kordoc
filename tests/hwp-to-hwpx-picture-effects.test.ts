/**
 * HWP→HWPX 그림 효과: 그림 레코드는 효과 자료(그림자·네온·부드러운 가장자리·반사) 뒤에 기준 크기와 투명도를 적는다. 효과 길이를 지나지 않아
 * 그림자 값을 기준 크기로 읽었다(rhwp aift 의 그림 하나가 0 × 1061997773, 한글 저장본은 52380 × 63780)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { hwpToHwpx } from "../src/index.js"
import { ctrlChar, ctrlIdBytes, packHwp5, para, rec } from "./review52-h2x.js"

const f32 = (...v: number[]): Buffer => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeFloatLE(x, i * 4)); return b }
const u32 = (...v: number[]): Buffer => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeUInt32LE(x >>> 0, i * 4)); return b }
/** 색: 종류, 값, 색 효과들(종류, 값) */
const color = (type: number, value: Buffer, effects: Array<[number, number]> = []): Buffer =>
  Buffer.concat([u32(type), value, u32(effects.length), ...effects.map(([k, v]) => Buffer.concat([u32(k), f32(v)]))])
const shadow = (c: Buffer): Buffer => Buffer.concat([u32(0), f32(0.5, 600, 45, 300), u32(4), f32(0, 0, 1, 1), u32(0), c])
/** 기준 크기와 투명도 */
const SIZE = Buffer.concat([u32(52380, 63780), Buffer.from([30])])

/** 효과 깃발과 그 뒤 자료를 적은 그림 하나의 HWPX 요소 */
async function picture(flags: number, ...tail: Buffer[]): Promise<string> {
  const ctrl = Buffer.concat([ctrlIdBytes("gso "), Buffer.alloc(42)])
  ctrl.writeUInt32LE(1, 4) // 글자처럼
  const comp = Buffer.alloc(8 + 44 + 48)
  comp.write("cip$cip$", 0, "latin1")
  const pic = rec(0x55, 3, Buffer.concat([Buffer.alloc(78), u32(flags), ...tail]))
  const hwp = packHwp5([para(ctrlChar(11, "gso "), 0, [rec(0x47, 1, ctrl), rec(0x4c, 2, comp), pic], [[0, 0]], 1 << 11)], { compressed: true })
  const x = await (await JSZip.loadAsync(await hwpToHwpx(hwp))).file("Contents/section0.xml")!.async("string")
  return /<hp:pic\b[\s\S]*?<\/hp:pic>/.exec(x)![0]
}
const sizeOf = (pic: string): string[] => [/dimwidth="(\d+)"/.exec(pic)![1], /dimheight="(\d+)"/.exec(pic)![1], /alpha="(\d+)"/.exec(pic)![1]]
const effects = (pic: string): string => /<hp:effects(?:\/>|>[\s\S]*<\/hp:effects>)/.exec(pic)![0]
const FOUND = ["52380", "63780", "30"]

describe("HWP→HWPX 그림 효과와 그 뒤 기준 크기", () => {
  it("효과가 없는 그림은 그대로다", async () => {
    const p = await picture(0, SIZE)
    assert.deepEqual(sizeOf(p), FOUND)
    assert.equal(effects(p), "<hp:effects/>")
  })

  it("그림자를 옮기고 그 뒤 기준 크기를 읽는다", async () => {
    const p = await picture(1, shadow(color(0, u32(0x00102030))), SIZE)
    assert.deepEqual(sizeOf(p), FOUND)
    assert.equal(effects(p), '<hp:effects><hp:shadow style="OUTSIDE" alpha="0.5" radius="600" direction="45" distance="300" alignStyle="CENTER" rotationStyle="0">'
      + '<hp:skew x="0" y="0"/><hp:scale x="1" y="1"/><hp:effectsColor type="RGB" schemeIdx="-1" systemIdx="-1" presetIdx="-1"><hp:rgb r="16" g="32" b="48"/></hp:effectsColor></hp:shadow></hp:effects>')
  })

  it("기준 크기를 적지 않은 옛 레코드는 그림자 값을 크기로 읽지 않는다", async () => {
    assert.deepEqual(sizeOf(await picture(1, shadow(color(0, u32(0))))), ["0", "0", "0"])
  })

  it("부드러운 가장자리를 옮긴다", async () => {
    const p = await picture(4, f32(1000), SIZE)
    assert.deepEqual(sizeOf(p), FOUND)
    assert.equal(effects(p), '<hp:effects><hp:softEdge radius="1000"/></hp:effects>')
  })

  it("네온·반사와 RGB 가 아닌 색도 길이를 지나 기준 크기를 읽는다", async () => {
    const glow = Buffer.concat([f32(0.4, 500), color(6, f32(0.1, 0.2, 0.3), [[0, 0.5], [18, 1]])]), reflection = Buffer.alloc(56)
    assert.deepEqual(sizeOf(await picture(2, glow, SIZE)), FOUND)
    assert.deepEqual(sizeOf(await picture(8, reflection, SIZE)), FOUND)
    assert.deepEqual(sizeOf(await picture(15, shadow(color(2, u32(5), [[21, 0.5]])), glow, f32(1000), reflection, SIZE)), FOUND)
  })

  it("코퍼스 짝: 그림자가 있는 그림이 한글 저장본과 같다", async t => {
    const at = (p: string): string => join(fileURLToPath(new URL("../bench/corpus/rhwp/", import.meta.url)), p)
    if (!existsSync(at("aift.hwp"))) return t.skip("코퍼스 없음")
    const pics = async (hwpx: Uint8Array): Promise<string[]> => {
      const x = await (await JSZip.loadAsync(hwpx)).file("Contents/section2.xml")!.async("string")
      return (x.match(/<hp:pic\b[\s\S]*?<\/hp:pic>/g) ?? []).map(p => /<hp:imgDim[^>]*>/.exec(p)![0] + effects(p))
    }
    const truth = await pics(readFileSync(at("hwpx/aift.hwpx")))
    assert.ok(truth.some(p => p.includes("<hp:shadow")))
    assert.deepEqual(await pics(await hwpToHwpx(readFileSync(at("aift.hwp")))), truth)
  })
})
