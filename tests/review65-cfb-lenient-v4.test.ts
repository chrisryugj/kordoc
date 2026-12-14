/**
 * 65차 리뷰: 느슨한 CFB 읽기가 섹터 0 자리를 늘 512 로 세어, 4,096바이트 섹터(v4) 컨테이너의 스트림이 모두 3,584바이트씩 어긋났다.
 * 깨진 v4 HWP 는 복구가 안 되고, 느슨한 읽기만 쓰는 v4 XLS·PPT 는 형식 판별부터 실패했다. v4 의 첫 섹터는 4,096 에서 시작한다(MS-CFB 2.2).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { parseLenientCfb } from "../src/hwp5/cfb-lenient.js"
import { readCfb } from "../src/hwp5/cfb-read.js"
import { CFB, docInfo, pack, para, wstr } from "./review65-hwp5.js"

const SS = 4096
/** 스트림(4,096바이트로 채움)마다 섹터 사슬 하나인 컨테이너: 섹터 0 FAT, 1 디렉터리, 2부터 자료. v4 머리는 섹터 하나(4,096바이트)를 차지한다 */
function v4(fileHeader: Buffer, info: Buffer, section: Buffer): Buffer {
  const streams = [fileHeader, info, section].map(b => Buffer.concat([b, Buffer.alloc((SS - b.length % SS) % SS)]))
  const starts = streams.map((_, i) => 2 + streams.slice(0, i).reduce((n, s) => n + s.length / SS, 0))
  const fat = Buffer.alloc(SS, 0xff), dir = Buffer.alloc(SS), head = Buffer.alloc(SS)
  fat.writeUInt32LE(0xfffffffd, 0)
  fat.writeUInt32LE(0xfffffffe, 4)
  streams.forEach((s, i) => { for (let k = 0, n = s.length / SS; k < n; k++) fat.writeUInt32LE(k + 1 < n ? starts[i] + k + 1 : 0xfffffffe, (starts[i] + k) * 4) })
  const entry = (at: number, name: string, type: number, right: number, child: number, start: number, size: number): void => {
    const o = at * 128
    wstr(name).copy(dir, o)
    dir.writeUInt16LE((name.length + 1) * 2, o + 64)
    dir[o + 66] = type
    dir[o + 67] = 1
    dir.writeInt32LE(-1, o + 68); dir.writeInt32LE(right, o + 72); dir.writeInt32LE(child, o + 76)
    dir.writeInt32LE(start, o + 116); dir.writeInt32LE(size, o + 120)
  }
  entry(0, "Root Entry", 5, -1, 1, -2, 0)
  entry(1, "DocInfo", 2, 2, -1, starts[1], streams[1].length)
  entry(2, "BodyText", 1, 3, 4, 0, 0)
  entry(3, "FileHeader", 2, -1, -1, starts[0], streams[0].length)
  entry(4, "Section0", 2, -1, -1, starts[2], streams[2].length)
  for (let i = 5; i < SS / 128; i++) for (const at of [68, 72, 76]) dir.writeInt32LE(-1, i * 128 + at)
  Buffer.from("d0cf11e0a1b11ae1", "hex").copy(head)
  head.writeUInt16LE(0x3e, 24); head.writeUInt16LE(4, 26); head.writeUInt16LE(0xfffe, 28); head.writeUInt16LE(12, 30); head.writeUInt16LE(6, 32)
  head.writeUInt32LE(1, 40); head.writeUInt32LE(1, 44); head.writeUInt32LE(1, 48); head.writeUInt32LE(4096, 56)
  head.writeInt32LE(-2, 60); head.writeInt32LE(-2, 68)
  head.fill(0xff, 76, 512)
  head.writeUInt32LE(0, 76)
  return Buffer.concat([head, fat, dir, ...streams])
}
const text = "사 천 구십육 바이트 섹터 문서의 본문"
const build = (): Buffer => v4(Buffer.from(CFB.find(CFB.read(pack([para(["x"])]), { type: "buffer" }), "/FileHeader").content), docInfo(), para([text]))

test("v4 컨테이너: 느슨한 읽기의 스트림이 엄격 읽기와 같은 바이트", () => {
  const buf = build(), lenient = parseLenientCfb(buf), strict = readCfb(buf)
  let n = 0
  strict.FileIndex.forEach((e, i) => {
    if (e.type !== 2) return
    n++
    assert.ok(lenient.findStream(strict.FullPaths[i].replace(/^[^/]*/, ""))?.equals(Buffer.from(e.content!)), e.name)
  })
  assert.equal(n, 3)
})

test("머리가 깨진 v4 HWP 도 느슨한 읽기로 본문을 낸다", async () => {
  const buf = build()
  buf.writeUInt16LE(2, 26) // 엄격 읽기가 거절하는 판 번호
  const r = await parse(buf)
  assert.ok(r.success, (r as { error?: string }).error)
  assert.ok(r.markdown.includes(text), r.markdown)
  assert.ok(r.warnings?.some(w => w.code === "LENIENT_CFB_RECOVERY"))
})
