/**
 * 65차 리뷰(4.25.82 회귀): 4,096바이트 이상 BinData 그림 하나의 디렉터리 시작 섹터가 사슬 끝(-2)이거나 파일 밖이면 본문이 멀쩡해도 parse 가
 * 실패하고 convertToHwpx·layoutDocument 가 TypeError 를 던졌다. 4.25.81 처럼 그 그림만 빼고 SKIPPED_IMAGE 로 알린다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { convertToHwpx, layoutDocument, parse } from "../src/index.js"
import { docInfo, pack, para, rec, u16, u32, wstr, type Piece } from "./review65-hwp5.js"

/** 그리기 개체 그림: SHAPE_COMPONENT("$pic") + PICTURE(binDataId @71) */
const picture = (binId: number): Piece => ({
  ch: 11, id: "gso ", data: Buffer.concat([u32(1), Buffer.alloc(38)]),
  kids: lv => {
    const pic = Buffer.alloc(82)
    pic.writeUInt16LE(binId, 71)
    return Buffer.concat([rec(0x4c, lv, Buffer.concat([Buffer.from("cip$cip$", "latin1"), Buffer.alloc(188)])), rec(0x55, lv + 1, pic)])
  },
})
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(6000, 1)])

function doc(start?: (sectors: number) => number): Buffer {
  const binData = rec(0x12, 1, Buffer.concat([u16(1, 1, 3), wstr("png")]))
  const hwp = pack([para(["본문은 멀쩡하다 ", picture(1)])], { info: docInfo({ extra: [binData] }), extra: { "/BinData/BIN0001.png": png } })
  if (start) {
    const at = hwp.indexOf(wstr("BIN0001.png\0"))
    hwp.writeInt32LE(start(hwp.length / 512), at + 116)
  }
  return hwp
}

test("멀쩡한 그림은 그대로", async () => {
  const r = await parse(doc())
  assert.ok(r.success)
  assert.equal(r.images?.length, 1)
})

for (const [name, start] of [["사슬 끝(-2)", () => -2], ["파일 밖", (n: number) => n + 1000]] as Array<[string, (n: number) => number]>) {
  test(`그림 시작 섹터가 ${name}: 본문은 읽고 그 그림만 SKIPPED_IMAGE`, async () => {
    const hwp = doc(start)
    const r = await parse(hwp)
    assert.ok(r.success, (r as { error?: string }).error)
    assert.ok(r.markdown.includes("본문은 멀쩡하다"))
    assert.ok(r.warnings?.some(w => w.code === "SKIPPED_IMAGE"), JSON.stringify(r.warnings))
    const conv = await convertToHwpx(hwp)
    assert.equal(conv.partial, true)
    assert.match(conv.warnings.join(), /BinData 1 바이트가 없어/)
    assert.ok(await layoutDocument(hwp))
  })
}

test("느슨한 읽기: 크기가 깨진 그림 하나만 빼고 뒤 그림은 읽는다", async () => {
  const decl = [1, 2, 3].map(n => rec(0x12, 1, Buffer.concat([u16(1, n, 3), wstr("png")])))
  const hwp = pack([para(["본문"])], { info: docInfo({ extra: decl }), extra: Object.fromEntries([1, 2, 3].map(n => [`/BinData/BIN000${n}.png`, png])) })
  hwp.writeUInt32LE(0x7fffffff, hwp.indexOf(wstr("BIN0001.png\0")) + 120)
  hwp.writeUInt16LE(9, 26) // 엄격 읽기가 거절하는 판 번호
  const r = await parse(hwp)
  assert.ok(r.success && r.markdown.includes("본문"))
  assert.equal(r.images?.length, 2)
  assert.deepEqual(r.warnings?.filter(w => w.code === "SKIPPED_IMAGE").map(w => w.message), ["BIN0001.png 을(를) 읽지 못했습니다: 스트림이 너무 큽니다"])
})
