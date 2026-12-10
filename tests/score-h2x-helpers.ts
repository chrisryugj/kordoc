/**
 * score-h2x 시험 공용 — 합성 HWP 5.x(CFB) 를 짓고 hwpToHwpx 결과 파트를 읽는다
 */

import { createRequire } from "module"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { hwpToHwpx } from "../src/index.js"

const require = createRequire(import.meta.url)
const CFB = require("cfb")

export const rec = (tagId: number, level: number, data: Buffer): Buffer => {
  const h = Buffer.alloc(4)
  h.writeUInt32LE((tagId & 0x3ff) | ((level & 0x3ff) << 10) | (data.length << 20), 0)
  return Buffer.concat([h, data])
}
export const utf16 = (s: string): Buffer => Buffer.from(s, "utf16le")

/** 문단 — 글자 모양 하나, 줄 하나 */
export function paragraph(text: string, level = 0): Buffer {
  const header = Buffer.alloc(24)
  header.writeUInt32LE(text.length + 1, 0)
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(1, 16)
  const seg = Buffer.alloc(36)
  seg.writeInt32LE(1000, 8)
  return Buffer.concat([rec(0x42, level, header), rec(0x43, level + 1, Buffer.concat([utf16(text), Buffer.from([0x0d, 0])])),
    rec(0x44, level + 1, Buffer.alloc(8)), rec(0x45, level + 1, seg)])
}

/** 영역 태그 기록 — [시작, 끝, 종류, 값] */
export function rangeTag(...tags: Array<[number, number, number, number]>): Buffer {
  const d = Buffer.alloc(12 * tags.length)
  tags.forEach(([s, e, kind, v], i) => { d.writeUInt32LE(s, i * 12); d.writeUInt32LE(e, i * 12 + 4); d.writeUInt32LE(((kind << 24) | v) >>> 0, i * 12 + 8) })
  return rec(0x46, 1, d)
}

/** 합성 HWP — flags 는 FileHeader 속성(비트 14 = 변경 추적) */
export function buildHwp(section: Buffer, docInfo = Buffer.alloc(0), extra: Record<string, Buffer> = {}, flags = 0): Uint8Array {
  const fileHeader = Buffer.alloc(256)
  fileHeader.write("HWP Document File", 0, "ascii")
  fileHeader.writeUInt32LE(0x05010100, 32)
  fileHeader.writeUInt32LE(flags, 36)
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "/FileHeader", fileHeader)
  CFB.utils.cfb_add(cfb, "/DocInfo", docInfo)
  CFB.utils.cfb_add(cfb, "/BodyText/Section0", section)
  CFB.utils.cfb_add(cfb, "/PrvText", utf16("미리보기"))
  for (const [path, data] of Object.entries(extra)) CFB.utils.cfb_add(cfb, path, data)
  return new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer)
}

/** 변환본의 파트 글 */
export async function partsOf(hwp: Uint8Array, ...names: string[]): Promise<string[]> {
  const zip = await JSZip.loadAsync(await hwpToHwpx(hwp))
  return Promise.all(names.map(async n => (await zip.file(n)?.async("string")) ?? ""))
}

/** 코퍼스 짝(.hwp·.hwpx) — "폴더/이름 앞부분"으로 찾는다(이름에 든 문장 부호를 시험에 옮겨 적지 않게). 없으면 null (코퍼스는 gitignore) */
export function corpusPair(rel: string): { hwp: Uint8Array; hwpx: Buffer } | null {
  const slash = rel.lastIndexOf("/")
  const dir = fileURLToPath(new URL(`../bench/corpus/${rel.slice(0, slash)}/`, import.meta.url))
  if (!existsSync(dir)) return null
  const name = readdirSync(dir).find(f => f.startsWith(rel.slice(slash + 1)) && f.endsWith(".hwp") && existsSync(join(dir, f + "x")))
  if (!name) return null
  return { hwp: new Uint8Array(readFileSync(join(dir, name))), hwpx: readFileSync(join(dir, name + "x")) }
}
