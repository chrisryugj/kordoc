/**
 * CFB(복합 문서) 읽기 전용 열기: HWP5 컨테이너를 읽는 쪽(openHwp5Container·메타데이터만 읽기)이 쓴다.
 *
 * cfb 라이브러리 parse 와 같은 결과(FileIndex·FullPaths, 같은 헤더 검사, 같은 섹터 사슬, 같은 실패)를 만들되 스트림 바이트를
 * 미리 이어 붙이지 않는다. 라이브러리는 섹터 사슬마다 Buffer.concat 으로 사본을 만들어 컨테이너 전체를 한 번 복사한다
 * (96MB HWP 에 약 96MB). 여기서는 사슬을 섹터 번호로만 들고, 항목의 content 는 처음 읽을 때 만든다. 사슬의 섹터가
 * 파일에서 이어져 있으면 입력 버퍼의 보기(subarray)를 주고, 떨어져 있으면 그 스트림만 이어 붙인다.
 * 찾기는 라이브러리 CFB.find 를 그대로 쓴다(FullPaths·FileIndex 만 본다). 항목 바이트는 입력의 보기일 수 있으니 고쳐 쓰지 않는다.
 * ZIP·MIME 꼴 입력과 버전 0 머리는 라이브러리 parse 에 넘긴다.
 */

import { createRequire } from "module"

const require = createRequire(import.meta.url)
const CFB: { parse(data: Buffer): ReadCfbContainer } = require("cfb")

const ENDOFCHAIN = -2
/** 작은 섹터 크기 */
const MSSZ = 64
const HEADER_SIGNATURE = "d0cf11e0a1b11ae1"
const chr0 = /\u0000/g

/** 섹터 사슬: 섹터 번호 목록. 바이트는 data 를 읽을 때 만든다 */
interface Chain { nodes: number[]; name?: string; data: Buffer | number[] }

export interface ReadCfbContainer { FileIndex: ReadCfbEntry[]; FullPaths: string[] }

/** 디렉터리 항목. content 는 처음 읽을 때 만들고 그 뒤로는 같은 값을 준다(undefined 를 넣으면 놓는다) */
export class ReadCfbEntry {
  name = ""
  type = 0
  color = 0
  L = 0
  R = 0
  C = 0
  clsid = ""
  state = 0
  start = 0
  size = 0
  ct?: Date
  mt?: Date
  storage?: string
  private load?: () => Buffer | Uint8Array
  private value?: Buffer | Uint8Array
  get content(): Buffer | Uint8Array | undefined {
    if (this.load) { this.value = this.load(); this.load = undefined }
    return this.value
  }
  set content(v: Buffer | Uint8Array | undefined) { this.load = undefined; this.value = v }
  setLoader(load: () => Buffer | Uint8Array): void { this.load = load; this.value = undefined }
}

const readUInt16LE = (b: Uint8Array, idx: number): number => b[idx + 1] * (1 << 8) + b[idx]
const readInt32LE = (b: Uint8Array, idx: number): number => (b[idx + 3] << 24) + (b[idx + 2] << 16) + (b[idx + 1] << 8) + b[idx]
const readUInt32LE = (b: Uint8Array, idx: number): number => b[idx + 3] * (1 << 24) + (b[idx + 2] << 16) + (b[idx + 1] << 8) + b[idx]
const hex = (b: Buffer, s: number, l: number): string => b.toString("hex", s, s + l)

/** 라이브러리 parse 와 같은 구조를 만든다. 실패하는 입력은 라이브러리와 같은 곳에서 던진다 */
export function readCfb(file: Buffer): ReadCfbContainer {
  if (file[0] == 0x50 && file[1] == 0x4b) return CFB.parse(file)
  if ((file[0] | 0x20) == 0x6d && (file[1] | 0x20) == 0x69) return CFB.parse(file)
  if (file.length < 512) throw new Error("CFB file size " + file.length + " < 512")

  // [MS-CFB] 2.2 머리
  let blob = file.subarray(0, 512)
  let l = 0
  const chk = (want: string, fld: string) => {
    const m = hex(blob, l, want.length >> 1)
    if (m !== want) throw new Error(fld + "Expected " + want + " saw " + m)
    l += want.length >> 1
  }
  let mver: number, minor: number
  if (blob[0] == 0x50 && blob[1] == 0x4b) { mver = 0; minor = 0 } else {
    chk(HEADER_SIGNATURE, "Header Signature: ")
    l += 16
    minor = readUInt16LE(blob, l); l += 2
    mver = readUInt16LE(blob, l); l += 2
  }
  let ssz: number
  switch (mver) {
    case 3: ssz = 512; break
    case 4: ssz = 4096; break
    case 0: if (minor == 0) return CFB.parse(file)
    // falls through
    default: throw new Error("Major Version: Expected 3 or 4 saw " + mver)
  }
  if (ssz !== 512) { blob = file.subarray(0, ssz); l = 28 }

  // 바이트 순서·섹터 크기·작은 섹터 크기·예약
  l += 2
  const shift = readUInt16LE(blob, l); l += 2
  switch (shift) {
    case 0x09: if (mver != 3) throw new Error("Sector Shift: Expected 9 saw " + shift); break
    case 0x0c: if (mver != 4) throw new Error("Sector Shift: Expected 12 saw " + shift); break
    default: throw new Error("Sector Shift: Expected 9 or 12 saw " + shift)
  }
  chk("0600", "Mini Sector Shift: ")
  chk("000000000000", "Reserved: ")

  const dirCnt = readInt32LE(blob, l); l += 4
  if (mver === 3 && dirCnt !== 0) throw new Error("# Directory Sectors: Expected 0 saw " + dirCnt)
  l += 4
  const dirStart = readInt32LE(blob, l); l += 4
  l += 4
  chk("00100000", "Mini Stream Cutoff Size: ")
  const minifatStart = readInt32LE(blob, l); l += 4
  const nmfs = readInt32LE(blob, l); l += 4
  const difatStart = readInt32LE(blob, l); l += 4
  const difatSecCnt = readInt32LE(blob, l); l += 4
  const fatAddrs: number[] = []
  for (let q = -1, j = 0; j < 109; ++j) {
    q = readInt32LE(blob, l); l += 4
    if (q < 0) break
    fatAddrs[j] = q
  }

  // 섹터: 머리 다음부터 ssz 바이트씩, 마지막은 파일 끝까지(라이브러리 sectorify 와 같은 번호). 보기만 만든다
  // (머리가 파일 전부면 라이브러리 sectors[-1] 이 파일 전체다)
  const nsectors = Math.ceil(file.length / ssz) - 1
  const hasSector = (k: number): boolean => k === nsectors - 1 || (Number.isInteger(k) && k >= 0 && k < nsectors - 1)
  const sectorAt = (k: number): Buffer | undefined => {
    if (k === nsectors - 1) return file.subarray(nsectors * ssz)
    return hasSector(k) ? file.subarray((k + 1) * ssz, (k + 2) * ssz) : undefined
  }
  /** 섹터 k(있는 것) 안 off 의 int32. 섹터 보기를 만들지 않고 파일에서 바로 읽는다(마지막 섹터 밖은 보기와 같이 NaN) */
  const sectorInt = (k: number, off: number): number => readInt32LE(file, (k + 1) * ssz + off)
  const sl = nsectors

  // DIFAT 사슬
  const sleuthFat = (idx: number, cnt: number): void => {
    let q = ENDOFCHAIN
    if (idx === ENDOFCHAIN) {
      if (cnt !== 0) throw new Error("DIFAT chain shorter than expected")
    } else if (idx !== -1) {
      const m = (ssz >>> 2) - 1
      if (!hasSector(idx)) return
      for (let i = 0; i < m; ++i) {
        if ((q = sectorInt(idx, i * 4)) === ENDOFCHAIN) break
        fatAddrs.push(q)
      }
      if (cnt >= 1) sleuthFat(sectorInt(idx, ssz - 4), cnt - 1)
    }
  }
  sleuthFat(difatStart, difatSecCnt)

  const modulus = ssz - 1
  // 사슬 바이트: 라이브러리 __toBuffer 와 같은 값. 섹터가 이어져 있으면 입력의 보기
  const chainBytes = (nodes: number[], limit = Infinity): Buffer | number[] => {
    const first = nodes.length > 0 ? sectorAt(nodes[0]) : undefined
    if (!first) {
      const x: number[] = []
      for (const n of nodes) { const s = sectorAt(n); if (s) for (const v of s) x.push(v) }
      return x
    }
    let run = 1
    while (run < nodes.length && nodes[run] === nodes[0] + run) run++
    if (run === nodes.length) {
      const startOff = (nodes[0] + 1) * ssz
      const end = nodes[0] + run - 1 === nsectors - 1 ? file.length : (nodes[0] + run + 1) * ssz
      return file.subarray(startOff, Math.min(end, startOff + limit))
    }
    const list: Buffer[] = []
    let len = 0
    for (const n of nodes) {
      if (len >= limit) break
      const s = sectorAt(n)!
      list.push(s)
      len += s.length
    }
    return Buffer.concat(list)
  }
  const makeChain = (nodes: number[]): Chain => {
    let memo: Buffer | number[] | undefined
    return { nodes, get data() { return memo ??= chainBytes(nodes) } }
  }
  // 라이브러리는 사슬마다 Buffer.concat 을 부른다: 첫 섹터가 있고 뒤에 없는 섹터가 끼면 거기서 같은 오류로 던진다
  const checkChain = (nodes: number[]) => {
    if (nodes.length === 0 || !hasSector(nodes[0])) return
    for (let i = 1; i < nodes.length; i++) if (!hasSector(nodes[i])) Buffer.concat(nodes.slice(0, i + 1).map(n => sectorAt(n)) as Buffer[])
  }

  // 모든 섹터 사슬(라이브러리 make_sector_list 와 같은 차례·같은 순환 끊기). 라이브러리는 여기서 사슬마다 바이트를 이어 붙인다
  const sectorList: Chain[] = []
  const chkd = new Uint8Array(sl)
  // 사슬마다 본 섹터: 범위 안은 사슬 번호 표지, 범위 밖 번호만 Set
  const seenMark = new Int32Array(sl)
  for (let i = 0; i < sl; ++i) {
    let k = i + dirStart
    if (k >= sl) k -= sl
    if (chkd[k]) continue
    const nodes: number[] = []
    const mark = i + 1
    let outside: Set<number> | undefined
    const seen = { add: (j: number) => { if (j >= 0 && j < sl) seenMark[j] = mark; else (outside ??= new Set()).add(j) }, has: (j: number) => j >= 0 && j < sl ? seenMark[j] === mark : !!outside?.has(j) }
    for (let j = k; j >= 0;) {
      seen.add(j)
      if (j < sl) chkd[j] = 1
      nodes.push(j)
      const addr = fatAddrs[Math.floor(j * 4 / ssz)]
      const jj = (j * 4) & modulus
      if (ssz < 4 + jj) throw new Error("FAT boundary crossed: " + j + " 4 " + ssz)
      if (!hasSector(addr)) break
      j = sectorInt(addr, jj)
      if (seen.has(j)) break
    }
    checkChain(nodes)
    sectorList[k] = makeChain(nodes)
  }

  /** 라이브러리 get_sector_list: 사슬 머리가 아닌 시작 번호(순환 끊기 없음도 같다) */
  const getSectorList = (start: number): Chain => {
    const nodes: number[] = []
    for (let j = start; j >= 0;) {
      nodes.push(j)
      const addr = fatAddrs[Math.floor(j * 4 / ssz)]
      const jj = (j * 4) & modulus
      if (ssz < 4 + jj) throw new Error("FAT boundary crossed: " + j + " 4 " + ssz)
      if (!hasSector(addr)) break
      j = sectorInt(addr, jj)
    }
    checkChain(nodes)
    return makeChain(nodes)
  }

  const at = (k: number): Chain | undefined => (sectorList as unknown as Record<number, Chain | undefined>)[k]
  at(dirStart)!.name = "!Directory"
  if (nmfs > 0 && minifatStart !== ENDOFCHAIN) at(minifatStart)!.name = "!MiniFAT"
  at(fatAddrs[0])!.name = "!FAT"

  // [MS-CFB] 2.6.1 디렉터리 항목
  const Paths: string[] = [], FileIndex: ReadCfbEntry[] = [], FullPaths: string[] = []
  let minifatStore = 0
  const pl = 0
  const dir = at(dirStart)!.data as Buffer
  for (let i = 0; i < dir.length; i += 128) {
    const b = dir.subarray(i, i + 128)
    const namelen = readUInt16LE(b, 64)
    const name = b.toString("utf16le", 0, namelen - pl).replace(chr0, "")
    Paths.push(name)
    const o = new ReadCfbEntry()
    o.name = name
    o.type = b[66]
    o.color = b[67]
    o.L = readInt32LE(b, 68)
    o.R = readInt32LE(b, 72)
    o.C = readInt32LE(b, 76)
    o.clsid = hex(b, 80, 16)
    o.state = readInt32LE(b, 96)
    o.start = 0
    o.size = 0
    const ctime = readUInt16LE(b, 100) + readUInt16LE(b, 102) + readUInt16LE(b, 104) + readUInt16LE(b, 106)
    if (ctime !== 0) o.ct = readDate(b, 100)
    const mtime = readUInt16LE(b, 108) + readUInt16LE(b, 110) + readUInt16LE(b, 112) + readUInt16LE(b, 114)
    if (mtime !== 0) o.mt = readDate(b, 108)
    o.start = readInt32LE(b, 116)
    o.size = readInt32LE(b, 120)
    if (o.size < 0 && o.start < 0) { o.size = o.type = 0; o.start = ENDOFCHAIN; o.name = "" }
    if (o.type === 5) {
      minifatStore = o.start
      if (nmfs > 0 && minifatStore !== ENDOFCHAIN) at(minifatStore)!.name = "!StreamData"
    } else if (o.size >= 4096) {
      o.storage = "fat"
      if (at(o.start) === undefined) (sectorList as unknown as Record<number, Chain>)[o.start] = getSectorList(o.start)
      const chain = at(o.start)!
      chain.name = o.name
      const size = o.size
      o.setLoader(() => {
        const d = chain.nodes.length && sectorAt(chain.nodes[0]) ? chainBytes(chain.nodes, size) : chain.data
        return d.slice(0, size) as Buffer
      })
    } else {
      o.storage = "minifat"
      if (o.size < 0) o.size = 0
      else if (minifatStore !== ENDOFCHAIN && o.start !== ENDOFCHAIN && at(minifatStore)) {
        const payload = at(minifatStore)!, mini = at(minifatStart)
        const start = o.start, size = o.size
        o.setLoader(() => miniEntry(start, size, payload.data, mini?.data))
      }
    }
    FileIndex.push(o)
  }
  buildFullPaths(FileIndex, FullPaths, Paths)
  return { FileIndex, FullPaths }
}

function readDate(b: Uint8Array, offset: number): Date {
  return new Date((((readUInt32LE(b, offset + 4) / 1e7) * Math.pow(2, 32) + readUInt32LE(b, offset) / 1e7) - 11644473600) * 1000)
}

/** 라이브러리 get_mfat_entry: 작은 스트림을 작은 섹터 사슬로 */
function miniEntry(start: number, size: number, payload: Buffer | number[], mini: Buffer | number[] | undefined): Buffer {
  const o: (Buffer | number[])[] = []
  let idx = start, left = size
  while (mini && left > 0 && idx >= 0) {
    o.push(payload.slice(idx * MSSZ, idx * MSSZ + MSSZ))
    left -= MSSZ
    idx = readInt32LE(mini as Uint8Array, idx * 4)
  }
  if (o.length === 0) return Buffer.alloc(0)
  const joined = Buffer.isBuffer(o[0]) ? Buffer.concat(o as Buffer[]) : ([] as number[]).concat(...(o as number[][]))
  return joined.slice(0, size) as Buffer
}

/** [MS-CFB] 2.6.4 레드블랙 트리 → 전체 경로(라이브러리 build_full_paths 와 같은 셈) */
function buildFullPaths(FI: ReadCfbEntry[], FP: string[], Paths: string[]): void {
  let i = 0, L = 0, R = 0, C = 0, j = 0
  const pl = Paths.length
  const dad: number[] = [], q: number[] = []
  for (; i < pl; ++i) { dad[i] = q[i] = i; FP[i] = Paths[i] }
  for (; j < q.length; ++j) {
    i = q[j]
    L = FI[i].L; R = FI[i].R; C = FI[i].C
    if (dad[i] === i) {
      if (L !== -1 && dad[L] !== L) dad[i] = dad[L]
      if (R !== -1 && dad[R] !== R) dad[i] = dad[R]
    }
    if (C !== -1) dad[C] = i
    if (L !== -1 && i != dad[i]) { dad[L] = dad[i]; if (q.lastIndexOf(L) < j) q.push(L) }
    if (R !== -1 && i != dad[i]) { dad[R] = dad[i]; if (q.lastIndexOf(R) < j) q.push(R) }
  }
  for (i = 1; i < pl; ++i) if (dad[i] === i) {
    if (R !== -1 && dad[R] !== R) dad[i] = dad[R]
    else if (L !== -1 && dad[L] !== L) dad[i] = dad[L]
  }
  for (i = 1; i < pl; ++i) {
    if (FI[i].type === 0) continue
    j = i
    if (j != dad[j]) do {
      j = dad[j]
      FP[i] = FP[j] + "/" + FP[i]
    } while (j !== 0 && -1 !== dad[j] && j != dad[j])
    dad[i] = -1
  }
  FP[0] += "/"
  for (i = 1; i < pl; ++i) {
    if (FI[i].type !== 2) FP[i] += "/"
  }
}
