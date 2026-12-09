/** 48차 리뷰 HWP5 재현 공용: 레코드 → 스트림, 구역 레코드 → HWP5 CFB 문서 (시험 안에서 합성) */
import { createRequire } from "node:module"
import { deflateRawSync } from "node:zlib"
import type { HwpRecord } from "../src/hwp5/record.js"

export const CFB = createRequire(import.meta.url)("cfb")

export function recordsToStream(records: HwpRecord[]): Buffer {
  return Buffer.concat(records.flatMap(r => {
    if (r.data.length >= 0xfff) {
      const h = Buffer.alloc(8)
      h.writeUInt32LE((r.tagId | (r.level << 10) | (0xfff << 20)) >>> 0)
      h.writeUInt32LE(r.data.length, 4)
      return [h, r.data]
    }
    const h = Buffer.alloc(4)
    h.writeUInt32LE((r.tagId | (r.level << 10) | (r.data.length << 20)) >>> 0)
    return [h, r.data]
  }))
}

export interface PackOpts { docInfo?: HwpRecord[]; sections?: Buffer[]; compressed?: boolean; flags?: number; extra?: Record<string, Buffer> }

/** 구역 레코드 → HWP5 CFB 문서 (compressed 면 raw deflate). sections 를 주면 이미 만든 구역 스트림을 그대로 */
export function packHwp5(sections: HwpRecord[][], o: PackOpts = {}): Buffer {
  const fileHeader = Buffer.alloc(256)
  fileHeader.write("HWP Document File", 0, "ascii")
  fileHeader.writeUInt32LE(0x05010100, 32)
  fileHeader.writeUInt32LE((o.flags ?? 0) | (o.compressed ? 1 : 0), 36)
  const z = (b: Buffer) => o.compressed ? deflateRawSync(b) : b
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "/FileHeader", fileHeader)
  CFB.utils.cfb_add(cfb, "/DocInfo", z(recordsToStream(o.docInfo ?? [])))
  const secs = o.sections ?? sections.map(s => z(recordsToStream(s)))
  secs.forEach((s, i) => CFB.utils.cfb_add(cfb, `/BodyText/Section${i}`, s))
  for (const [p, d] of Object.entries(o.extra ?? {})) CFB.utils.cfb_add(cfb, p, d)
  return Buffer.from(CFB.write(cfb, { type: "buffer" }))
}
