/**
 * 변환본 파트 → HWPX(ZIP) 바이트. 항목 차례·폴더 항목·머리 값은 예전에 쓰던 JSZip 출력과 같게 쓰고(파트를 넣은 차례, 폴더는 그 안 첫 파트
 * 앞에), 압축만 node zlib 으로 한다. 72.5MB BMP 한 장을 JSZip DEFLATE 로 3.7초, node zlib 으로 1.7초에 눌렀다. 큰 항목은 비동기
 * deflateRaw 로 스레드 풀에서 함께 누른다(이벤트 루프를 막지 않는다)
 */

import * as zlib from "zlib"
import { promisify } from "util"
import type { PackedImage } from "../../image/packed.js"

/** 변환본 파트 하나: XML 은 글로 두고 쓸 때 UTF-8 로 바꾼다. store 면 누르지 않는다(이미 눌린 그림·mimetype) */
export interface HwpxPart {
  data: Uint8Array | string
  store?: boolean
  /** data 를 처음 읽을 때 푸는 그림 파트의 압축 바이트 수(렌더용 변환본, hwpToHwpxParts lazyBins) */
  packed?: number
  /** 그 파트를 압축된 채로 든 그림(읽을 때마다 푼다) */
  image?: PackedImage
}

const deflateRawAsync = promisify(zlib.deflateRaw)
/** 이보다 큰 항목은 비동기로 누른다 */
const ASYNC_DEFLATE = 256 * 1024

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
/** zlib.crc32 는 Node 20.15·22.2 부터: 없으면 표로 */
const nodeCrc = (zlib as unknown as { crc32?: (d: Uint8Array) => number }).crc32
export function crc32(d: Uint8Array): number {
  if (nodeCrc) return nodeCrc(d) >>> 0
  let c = 0xffffffff
  for (let i = 0; i < d.length; i++) c = CRC_TABLE[(c ^ d[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** 파트 Map → ZIP. 빈 파트·폴더는 STORE(JSZip 과 같다) */
export async function zipHwpxParts(parts: Map<string, HwpxPart>): Promise<Uint8Array> {
  // 폴더 항목: JSZip 은 파트를 넣을 때 그 폴더가 없으면 폴더 항목을 먼저 넣었다
  const entries: Array<{ name: string; data: Uint8Array; store: boolean; dir: boolean }> = []
  const dirs = new Set<string>()
  for (const [name, p] of parts) {
    const slash = name.lastIndexOf("/")
    if (slash > 0) {
      const dir = name.slice(0, slash + 1)
      if (!dirs.has(dir)) { dirs.add(dir); entries.push({ name: dir, data: new Uint8Array(0), store: true, dir: true }) }
    }
    const data = typeof p.data === "string" ? Buffer.from(p.data, "utf8") : p.data
    entries.push({ name, data, store: !!p.store || data.length === 0, dir: false })
  }
  const packed = await Promise.all(entries.map(async e => {
    const crc = crc32(e.data)
    if (e.store) return { crc, body: e.data }
    const body = e.data.length > ASYNC_DEFLATE ? await deflateRawAsync(e.data) : zlib.deflateRawSync(e.data)
    return { crc, body: body as Uint8Array }
  }))

  const now = new Date()
  const dosTime = (now.getUTCHours() << 11) | (now.getUTCMinutes() << 5) | (now.getUTCSeconds() / 2)
  const dosDate = ((now.getUTCFullYear() - 1980) << 9) | ((now.getUTCMonth() + 1) << 5) | now.getUTCDate()
  const chunks: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  entries.forEach((e, i) => {
    const { crc, body } = packed[i]!
    const name = Buffer.from(e.name, "utf8")
    // 이름이 ASCII 가 아니면 UTF-8 표시(비트 11). 변환본 파트 이름은 모두 ASCII 다
    const flags = name.length !== e.name.length ? 0x0800 : 0
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt16LE(10, 4)
    head.writeUInt16LE(flags, 6)
    head.writeUInt16LE(e.store ? 0 : 8, 8)
    head.writeUInt16LE(dosTime, 10)
    head.writeUInt16LE(dosDate, 12)
    head.writeUInt32LE(crc, 14)
    head.writeUInt32LE(body.length, 18)
    head.writeUInt32LE(e.data.length, 22)
    head.writeUInt16LE(name.length, 26)
    head.writeUInt16LE(0, 28)
    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(0x0014, 4)
    head.copy(cd, 6, 4, 30)
    // 주석 길이·디스크·내부 속성 0, 외부 속성은 폴더 표시(0x10)만
    cd.writeUInt32LE(e.dir ? 0x10 : 0, 38)
    cd.writeUInt32LE(offset, 42)
    chunks.push(head, name, body)
    central.push(cd, name)
    offset += head.length + name.length + body.length
  })
  const cdSize = central.reduce((n, c) => n + c.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length & 0xffff, 8)
  end.writeUInt16LE(entries.length & 0xffff, 10)
  end.writeUInt32LE(cdSize, 12)
  end.writeUInt32LE(offset, 16)
  const out = new Uint8Array(offset + cdSize + end.length)
  let at = 0
  for (const c of [...chunks, ...central, end]) { out.set(c, at); at += c.length }
  return out
}
