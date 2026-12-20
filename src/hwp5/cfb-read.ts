/**
 * CFB(복합 문서) 읽기 전용 열기: HWP5 컨테이너를 읽는 쪽(openHwp5Container·메타데이터만 읽기)이 쓴다.
 *
 * cfb 라이브러리 parse 와 같은 결과(FileIndex·FullPaths, 같은 헤더 검사, 같은 섹터 사슬, 같은 실패)를 만들되 스트림 바이트를
 * 미리 이어 붙이지 않는다. 라이브러리는 섹터 사슬마다 Buffer.concat 으로 사본을 만들어 컨테이너 전체를 한 번 복사한다
 * (96MB HWP 에 약 96MB). 여기서는 사슬을 섹터 번호로만 들고, 항목의 content 는 처음 읽을 때 만든다. 사슬의 섹터가
 * 파일에서 이어져 있으면 입력 버퍼의 보기(subarray)를 주고, 떨어져 있으면 그 스트림만 이어 붙인다.
 * 항목 바이트는 입력의 보기일 수 있으니 고쳐 쓰지 않는다. ZIP·MIME 꼴 입력과 버전 0 머리는 라이브러리 parse 에 넘긴다.
 *
 * 악성 입력 상한: 라이브러리는 사슬 머리가 아닌 곳에서 시작하는 스트림 사슬에 순환 끊기가 없고(끝없이 돈다), 사슬을 만들 때
 * 이미 다른 사슬에 든 섹터를 다시 거치며(제곱), 디렉터리 트리 깊이·형제 순환에 상한이 없고, 찾기마다 전체 경로를 대문자로
 * 다시 만든다. 여기서는 사슬 머리를 본 섹터 표시로 한 번씩만 걷고, 스트림 사슬도 순환에서 끊고, 걷는 섹터 수·디렉터리 깊이·
 * 경로 글자 수에 상한을 둔다(넘으면 던진다: 파서는 느슨한 읽기로 넘어간다). 찾기는 경로 사전을 한 번 만들어 쓴다(findCfb).
 * 라이브러리를 직접 부르는 경로(패치·OLE 개체)는 먼저 assertCfbLibraryInput 으로 라이브러리가 끝없이 돌거나 제곱으로
 * 부푸는 입력을 거른다.
 */

import cfb from "cfb"

// cfb.parse가 반환한 컨테이너의 FileIndex 항목은 ReadCfbEntry 인스턴스가 아니며, 호출부는 항목 데이터만 읽는다.
const CFB = cfb as unknown as { parse(data: Buffer): ReadCfbContainer }

const ENDOFCHAIN = -2
/** 작은 섹터 크기 */
const MSSZ = 64
const HEADER_SIGNATURE = "d0cf11e0a1b11ae1"
const chr0 = /\u0000/g
const chr1 = /[\u0001-\u0006]/g
/** 디렉터리 트리 깊이 상한: 한글 문서는 2단(BodyText/Section0), OLE 개체 안도 몇 단이다. 깊으면 경로 글자가 깊이 제곱으로 는다 */
const MAX_DIR_DEPTH = 32
/** 전체 경로 글자 합 상한(라이브러리 찾기는 부를 때마다 이만큼 대문자로 바꾼다) */
const MAX_PATH_CHARS = 16 * 1024 * 1024
/** 사슬을 걷는 섹터 수 상한: 섹터 수의 몇 배(정상 문서는 사슬끼리 섹터를 나누지 않아 섹터 수 안팎) */
const walkLimit = (sectors: number): number => 4 * sectors + 4096

/** 섹터 사슬: 섹터 번호 목록(처음 쓸 때 걷는다). 바이트는 data 를 읽을 때 만든다 */
interface Chain { readonly nodes: number[]; name?: string; readonly data: Buffer | number[] }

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

/** 라이브러리 parse 와 같은 구조를 만든다. 실패하는 입력은 라이브러리와 같은 곳에서 던진다(상한에 걸린 입력도 던진다) */
export function readCfb(file: Buffer): ReadCfbContainer {
  return readCfbWithCost(file).cfb
}

/**
 * 라이브러리(cfb parse·read·find)에 넘기기 전 검사: 라이브러리가 끝없이 돌거나(머리 아닌 시작의 순환 사슬) 사슬을 다시 거쳐
 * 섹터 수의 몇 배를 넘게 잇는(제곱) 입력, 디렉터리가 너무 깊거나 경로가 너무 긴 입력이면 던진다. CFB 머리가 아니면 보지 않는다
 */
export function assertCfbLibraryInput(file: Buffer): void {
  if (file.length < 8 || file.toString("hex", 0, 8) !== HEADER_SIGNATURE) return
  const { cost } = readCfbWithCost(file)
  if (cost.loop) throw new Error("CFB 섹터 사슬이 순환합니다")
  if (cost.nodes > walkLimit(cost.sectors)) throw new Error("CFB 섹터 사슬이 섹터 수의 몇 배를 넘습니다")
}

interface LibraryCost { sectors: number; nodes: number; loop: boolean }

function readCfbWithCost(file: Buffer): { cfb: ReadCfbContainer; cost: LibraryCost } {
  const cost: LibraryCost = { sectors: 0, nodes: 0, loop: false }
  if (file[0] == 0x50 && file[1] == 0x4b) return { cfb: CFB.parse(file), cost }
  if ((file[0] | 0x20) == 0x6d && (file[1] | 0x20) == 0x69) return { cfb: CFB.parse(file), cost }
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
    case 0: if (minor == 0) return { cfb: CFB.parse(file), cost }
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
  cost.sectors = sl

  // DIFAT 사슬(라이브러리 sleuth_fat 과 같은 차례). 라이브러리는 되부르기라 순환 사슬이면 스택이 넘쳐 던진다: 섹터 수만큼만 따라간다
  for (let idx = difatStart, cnt = difatSecCnt, steps = 0; ; steps++) {
    if (idx === ENDOFCHAIN) {
      if (cnt !== 0) throw new Error("DIFAT chain shorter than expected")
      break
    }
    if (idx === -1 || !hasSector(idx)) break
    if (steps > sl) throw new Error("DIFAT chain longer than the file")
    const m = (ssz >>> 2) - 1
    for (let i = 0; i < m; ++i) {
      const q = sectorInt(idx, i * 4)
      if (q === ENDOFCHAIN) break
      fatAddrs.push(q)
    }
    if (cnt < 1) break
    idx = sectorInt(idx, ssz - 4)
    cnt--
  }

  const modulus = ssz - 1
  /** FAT 에서 j 다음 섹터. 음수·NaN 은 사슬 끝(라이브러리는 FAT 섹터가 없으면 거기서 멈춘다) */
  const nextOf = (j: number): number => {
    const addr = fatAddrs[Math.floor(j * 4 / ssz)]
    const jj = (j * 4) & modulus
    if (ssz < 4 + jj) throw new Error("FAT boundary crossed: " + j + " 4 " + ssz)
    if (!hasSector(addr)) return -1
    return sectorInt(addr, jj)
  }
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

  // 사슬 걷기: 같은 사슬에서 본 섹터를 다시 만나면 끊는다(범위 안은 걷기 번호 표지, 범위 밖 번호만 Set). 첫 섹터가 있는데
  // 뒤에 없는 섹터가 끼면 라이브러리는 사슬 바이트를 이을 때 던진다: 여기서는 거기서 바로 던진다. 걷는 섹터 수는 문서 전체 상한
  const seenMark = new Int32Array(sl)
  let walkId = 0, walked = 0
  const limit = walkLimit(sl)
  /** start 부터 사슬. loop: 순환에서 끊겼는지(라이브러리 get_sector_list 는 여기서 끝없이 돈다) */
  const walk = (start: number): { nodes: number[]; loop: boolean } => {
    const nodes: number[] = []
    const mark = ++walkId
    const headIn = hasSector(start)
    let outside: Set<number> | undefined
    let loop = false
    for (let j = start; j >= 0;) {
      if (j < sl) seenMark[j] = mark; else (outside ??= new Set()).add(j)
      nodes.push(j)
      if (++walked > limit) throw new Error("CFB 섹터 사슬이 섹터 수의 몇 배를 넘습니다")
      const n = nextOf(j)
      if (!(n >= 0)) break
      if (n < sl ? seenMark[n] === mark : !!outside?.has(n)) { loop = true; break }
      if (headIn && !hasSector(n)) throw new Error("CFB sector chain leaves the file at " + n)
      j = n
    }
    return { nodes, loop }
  }
  const makeChain = (start: number): Chain => {
    let nodes: number[] | undefined, memo: Buffer | number[] | undefined
    return {
      get nodes() { return nodes ??= walk(start).nodes },
      get data() { return memo ??= chainBytes(this.nodes) },
    }
  }

  // 사슬 머리(라이브러리 make_sector_list 와 같은 차례): 아직 어느 사슬에도 들지 않은 섹터가 머리다. 라이브러리는 머리마다
  // 사슬 끝까지 다시 걸어(이미 든 섹터도) 제곱이 되지만, 앞 사슬에 든 섹터부터는 그 사슬이 이미 다 걸었으니 표시만 하고 멈춘다
  // (머리 집합·실패는 같다). 라이브러리가 걷는 양은 섹터마다 사슬 길이를 한 번 셈해 더한다(assertCfbLibraryInput)
  if (dirStart >= sl) throw new Error("CFB directory start " + dirStart + " outside the file")
  const sectorList: Record<number, Chain | undefined> = {}
  const chkd = new Uint8Array(sl)
  const heads: number[] = []
  for (let i = 0; i < sl; ++i) {
    let k = i + dirStart
    if (k >= sl) k -= sl
    if (chkd[k]) continue
    sectorList[k] = makeChain(k)
    if (k < 0) continue
    heads.push(k)
    chkd[k] = 1
    for (let j = k; ;) {
      const n = nextOf(j)
      if (!(n >= 0)) break
      if (!hasSector(n)) throw new Error("CFB sector chain leaves the file at " + n)
      if (chkd[n]) break
      chkd[n] = 1
      j = n
    }
  }
  cost.nodes = libraryChainNodes(heads, sl, nextOf)

  /** 라이브러리 get_sector_list: 사슬 머리가 아닌 시작 번호. 라이브러리는 순환을 끊지 않는다(cost.loop) */
  const getSectorList = (start: number): Chain => {
    const w = walk(start)
    cost.nodes += w.nodes.length
    if (w.loop) cost.loop = true
    let memo: Buffer | number[] | undefined
    return { nodes: w.nodes, get data() { return memo ??= chainBytes(w.nodes) } }
  }

  const at = (k: number): Chain | undefined => sectorList[k]
  at(dirStart)!.name = "!Directory"
  if (nmfs > 0 && minifatStart !== ENDOFCHAIN) at(minifatStart)!.name = "!MiniFAT"
  at(fatAddrs[0])!.name = "!FAT"

  // [MS-CFB] 2.6.1 디렉터리 항목
  const Paths: string[] = [], FileIndex: ReadCfbEntry[] = [], FullPaths: string[] = []
  let minifatStore = 0
  // 스트림 바이트 합: 정상 문서는 섹터를 나눠 쓰지 않아 파일 크기 안이다. 항목(128바이트) 600개가 2MB 사슬 하나를 같이 가리킨 2.1MB 파일이
  // 항목마다 사본을 만들어 RSS 2.6GB 였다: 걷는 섹터 수와 같은 배수를 넘으면 던진다
  let streamBytes = 0
  const claim = (bytes: number): void => { if ((streamBytes += bytes) > limit * ssz) throw new Error("CFB 스트림 여럿이 같은 섹터를 가리켜 크기 합이 파일의 몇 배를 넘습니다") }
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
      if (at(o.start) === undefined) sectorList[o.start] = getSectorList(o.start)
      const chain = at(o.start)!
      chain.name = o.name
      const size = o.size
      // 사슬은 지금 걷는다(라이브러리처럼 열 때 실패하게: 파서는 느슨한 읽기로 넘어간다)
      const nodes = chain.nodes
      claim(Math.min(size, nodes.length * ssz))
      o.setLoader(() => {
        const d = nodes.length && sectorAt(nodes[0]) ? chainBytes(nodes, size) : chain.data
        return toBuffer(d.slice(0, size))
      })
    } else {
      o.storage = "minifat"
      if (o.size < 0) o.size = 0
      else if (minifatStore !== ENDOFCHAIN && o.start !== ENDOFCHAIN && at(minifatStore)) {
        const payload = at(minifatStore)!, mini = at(minifatStart)
        // 작은 스트림 저장소·작은 FAT 사슬도 지금 걷는다(상한 검사를 여는 때에)
        void payload.nodes
        void mini?.nodes
        const start = o.start, size = o.size
        claim(size)
        o.setLoader(() => toBuffer(miniEntry(start, size, payload.data, mini?.data)))
      }
    }
    FileIndex.push(o)
  }
  buildFullPaths(FileIndex, FullPaths, Paths)
  return { cfb: { FileIndex, FullPaths }, cost }
}

/**
 * 라이브러리 make_sector_list 가 걷는 섹터 수: 머리마다 그 머리에서 시작한 사슬 길이(같은 사슬에서 본 섹터를 만나면 끊는다).
 * 섹터마다 사슬 길이를 한 번만 센다(꼬리는 다음 섹터 길이 + 1, 순환 위 섹터는 순환 길이). 머리 사슬은 범위 밖 섹터를 품지 않는다
 */
function libraryChainNodes(heads: number[], sl: number, nextOf: (j: number) => number): number {
  const len = new Float64Array(sl)
  const pos = new Int32Array(sl).fill(-1)
  let total = 0
  const path: number[] = []
  for (const h of heads) {
    if (!len[h]) {
      path.length = 0
      let base = 0
      for (let j = h; ;) {
        if (len[j]) { base = len[j]; break }
        if (pos[j] >= 0) {
          const p = pos[j], cyc = path.length - p
          for (let t = p; t < path.length; t++) len[path[t]] = cyc
          path.length = p
          base = cyc
          break
        }
        pos[j] = path.length
        path.push(j)
        const n = nextOf(j)
        if (!(n >= 0) || n >= sl) break
        j = n
      }
      for (let t = path.length - 1; t >= 0; t--) { base += 1; len[path[t]] = base }
      for (const j of path) pos[j] = -1
    }
    total += len[h]
  }
  return total
}

function readDate(b: Uint8Array, offset: number): Date {
  return new Date((((readUInt32LE(b, offset + 4) / 1e7) * Math.pow(2, 32) + readUInt32LE(b, offset) / 1e7) - 11644473600) * 1000)
}

/** 항목 바이트는 늘 Buffer 로: 시작 섹터가 없는 사슬(-2·파일 밖)은 라이브러리처럼 보통 배열이라, 바이트 보기를 만드는 쪽(그림 모으기)이
 *  던져 그림 하나가 깨진 문서를 통째로 못 읽었다 */
const toBuffer = (d: Buffer | number[]): Buffer => Buffer.isBuffer(d) ? d : Buffer.from(d)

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

/**
 * [MS-CFB] 2.6.4 레드블랙 트리 → 전체 경로(라이브러리 build_full_paths 와 같은 셈). 다시 넣기 판정(라이브러리 q.lastIndexOf)은
 * 마지막 넣은 자리 표로, 형제 순환으로 대기열이 끝없이 늘거나 부모 순환·깊은 트리로 경로가 길어지면 던진다
 */
function buildFullPaths(FI: ReadCfbEntry[], FP: string[], Paths: string[]): void {
  let i = 0, L = 0, R = 0, C = 0, j = 0
  const pl = Paths.length
  const dad: number[] = [], q: number[] = []
  const lastAt = new Map<number, number>()
  const maxQueue = 4 * pl + 64
  const push = (x: number): void => {
    if ((lastAt.get(x) ?? -1) >= j) return
    if (q.length >= maxQueue) throw new Error("CFB 디렉터리 형제 트리가 순환합니다")
    lastAt.set(x, q.length)
    q.push(x)
  }
  for (; i < pl; ++i) { dad[i] = q[i] = i; FP[i] = Paths[i]; lastAt.set(i, i) }
  for (; j < q.length; ++j) {
    i = q[j]
    L = FI[i].L; R = FI[i].R; C = FI[i].C
    if (dad[i] === i) {
      if (L !== -1 && dad[L] !== L) dad[i] = dad[L]
      if (R !== -1 && dad[R] !== R) dad[i] = dad[R]
    }
    if (C !== -1) dad[C] = i
    if (L !== -1 && i != dad[i]) { dad[L] = dad[i]; push(L) }
    if (R !== -1 && i != dad[i]) { dad[R] = dad[i]; push(R) }
  }
  for (i = 1; i < pl; ++i) if (dad[i] === i) {
    if (R !== -1 && dad[R] !== R) dad[i] = dad[R]
    else if (L !== -1 && dad[L] !== L) dad[i] = dad[L]
  }
  // 깊이: 경로를 다 만든 항목(dad -1)의 깊이를 이어 받는다
  const depth = new Int32Array(pl)
  let chars = 0
  for (i = 1; i < pl; ++i) {
    if (FI[i].type === 0) continue
    j = i
    let steps = 0
    if (j != dad[j]) do {
      j = dad[j]
      FP[i] = FP[j] + "/" + FP[i]
      if (++steps > MAX_DIR_DEPTH) throw new Error("CFB 디렉터리 트리가 너무 깊습니다")
    } while (j !== 0 && -1 !== dad[j] && j != dad[j])
    depth[i] = steps + (j > 0 && j < pl && dad[j] === -1 ? depth[j] : 0)
    if (depth[i] > MAX_DIR_DEPTH) throw new Error("CFB 디렉터리 트리가 너무 깊습니다")
    if ((chars += FP[i].length) > MAX_PATH_CHARS) throw new Error("CFB 디렉터리 경로가 너무 깁니다")
    dad[i] = -1
  }
  FP[0] += "/"
  for (i = 1; i < pl; ++i) {
    if (FI[i].type !== 2) FP[i] += "/"
  }
}

interface FindIndex { full: Map<string, number>; base: Map<string, number>; loose: Map<string, number>[] }
const findIndexes = new WeakMap<object, FindIndex>()

/**
 * 라이브러리 CFB.find 와 같은 답(대소문자 무시, "/" 로 시작하면 전체 경로, 아니면 "/" 가 있으면 전체 경로·없으면 이름,
 * 못 찾으면 NUL 을 걷고 제어 글자 1~6 을 "!" 로 본 비교). 라이브러리는 찾을 때마다 경로 전부를 대문자로 다시 만든다:
 * 여기서는 컨테이너마다 사전을 한 번 만든다(FullPaths 를 고친 뒤에는 쓰지 않는다)
 */
export function findCfb<E>(cfb: { FileIndex: E[]; FullPaths: string[] }, path: string): E | null {
  let ix = findIndexes.get(cfb)
  if (!ix) {
    const full = new Map<string, number>(), base = new Map<string, number>()
    cfb.FullPaths.forEach((p, w) => {
      const uc = p.toUpperCase()
      if (!full.has(uc)) full.set(uc, w)
      const y = uc.split("/")
      const b = y[y.length - (uc.slice(-1) == "/" ? 2 : 1)]
      if (!base.has(b)) base.set(b, w)
    })
    ix = { full, base, loose: [] }
    findIndexes.set(cfb, ix)
  }
  let k = false
  if (path.charCodeAt(0) === 47) { k = true; path = cfb.FullPaths[0].toUpperCase().slice(0, -1) + path }
  else k = path.indexOf("/") !== -1
  let uc = path.toUpperCase()
  const w = (k ? ix.full : ix.base).get(uc)
  if (w !== undefined) return cfb.FileIndex[w]
  const m = !uc.match(chr1)
  uc = uc.replace(chr0, "")
  if (m) uc = uc.replace(chr1, "!")
  const slot = m ? 1 : 0
  let loose = ix.loose[slot]
  if (!loose) {
    loose = new Map()
    const norm = (s: string) => (m ? s.replace(chr1, "!") : s).replace(chr0, "")
    cfb.FullPaths.forEach((p, i) => {
      const u = p.toUpperCase()
      const y = u.split("/")
      for (const s of [norm(u), norm(y[y.length - (u.slice(-1) == "/" ? 2 : 1)])]) if (!loose!.has(s)) loose!.set(s, i)
    })
    ix.loose[slot] = loose
  }
  const lw = loose.get(uc)
  return lw === undefined ? null : cfb.FileIndex[lw]
}
