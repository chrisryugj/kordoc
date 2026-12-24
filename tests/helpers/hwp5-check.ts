/**
 * HWP 5.x 온전함 검사기(시험·훑기 도구). kordoc 의 CFB·레코드 읽기를 쓰지 않고 바이트를 직접 읽는다.
 * 볼 것: CFB 섹터 사슬(끊김·겹침·크기)과 디렉터리 차례, 레코드 크기·수준, DocInfo 개수표, 문단 머리의 글자 수·글자 모양 구간·줄 배치 구간,
 * 제어 문자와 제어 머리 수, 목록 머리의 문단 수, 표 행·칸. 문제마다 code(종류)와 at(자리)을 낸다.
 */
import { inflateRawSync } from "node:zlib"
import type { CheckIssue } from "./hwpx-check.js"

type Add = (code: string, at: string) => void
const FREE = 0xffffffff, END = 0xfffffffe, FATSECT = 0xfffffffd, DIFSECT = 0xfffffffc

// ─── CFB ─────────────────────────────────────────────

export interface CfbStream { path: string; size: number; data: Buffer }

/** 이름 차례: 길이(짧은 것 먼저) → 대문자로 바꾼 코드 단위 */
const nameOrder = (a: string, b: string): number => {
  if (a.length !== b.length) return a.length - b.length
  const x = a.toUpperCase(), y = b.toUpperCase()
  return x < y ? -1 : x > y ? 1 : 0
}

export function readCfb(file: Uint8Array, add: Add): CfbStream[] {
  const b = Buffer.from(file.buffer, file.byteOffset, file.byteLength)
  if (b.length < 512 || b.readUInt32LE(0) !== 0xe011cfd0) { add("cfb-magic", ""); return [] }
  const ss = 1 << b.readUInt16LE(30), ms = 1 << b.readUInt16LE(32), cutoff = b.readUInt32LE(56)
  if ((b.length - 512) % ss) add("cfb-align", `${b.length}`)
  const sectors = Math.floor((b.length - 512) / ss)
  const sec = (n: number): Buffer => b.subarray(512 + n * ss, 512 + (n + 1) * ss)
  const fatSecs: number[] = []
  for (let i = 0; i < 109; i++) { const s = b.readUInt32LE(76 + i * 4); if (s !== FREE) fatSecs.push(s) }
  const difat: number[] = []
  for (let d = b.readUInt32LE(68); d !== END && d !== FREE;) {
    if (d >= sectors || difat.includes(d)) { add("cfb-difat", `${d}`); break }
    difat.push(d)
    const s = sec(d)
    for (let i = 0; i < ss / 4 - 1; i++) { const v = s.readUInt32LE(i * 4); if (v !== FREE) fatSecs.push(v) }
    d = s.readUInt32LE(ss - 4)
  }
  if (b.readUInt32LE(72) !== difat.length) add("cfb-difat-count", `${b.readUInt32LE(72)} ≠ ${difat.length}`)
  if (b.readUInt32LE(44) !== fatSecs.length) add("cfb-fat-count", `${b.readUInt32LE(44)} ≠ ${fatSecs.length}`)
  const fat: number[] = []
  for (const s of fatSecs) { if (s >= sectors) { add("cfb-fat", `${s}`); return [] } const x = sec(s); for (let i = 0; i < ss; i += 4) fat.push(x.readUInt32LE(i)) }
  if (fat.length < sectors) add("cfb-fat-short", `${fat.length} < ${sectors}`)
  for (let i = sectors; i < fat.length; i++) if (fat[i] !== FREE && fat[i] !== END) { add("cfb-fat-beyond", `${i}`); break }
  for (const s of fatSecs) if (fat[s] !== FATSECT) { add("cfb-fatsect", `${s}`); break }
  for (const s of difat) if (fat[s] !== DIFSECT) { add("cfb-difsect", `${s}`); break }
  const owner = new Map<number, string>()
  const own = (s: number, who: string): void => { const o = owner.get(s); if (o !== undefined) add("cfb-shared", `섹터 ${s}: ${o} · ${who}`); owner.set(s, who) }
  for (const s of fatSecs) own(s, "FAT")
  for (const s of difat) own(s, "DIFAT")
  const chain = (start: number, who: string, table = fat, limit = sectors, claim = true): number[] => {
    const out: number[] = []
    for (let s = start; s !== END; s = table[s]) {
      if (s >= limit || s >= table.length || out.length > table.length) { add("cfb-chain", `${who} @${s}`); break }
      out.push(s)
      if (claim) own(s, who)
    }
    return out
  }
  const dir = Buffer.concat(chain(b.readUInt32LE(48), "디렉터리").map(sec))
  const miniStart = b.readUInt32LE(60)
  const miniSecs = miniStart === END || miniStart === FREE ? [] : chain(miniStart, "miniFAT")
  if (b.readUInt32LE(64) !== miniSecs.length) add("cfb-minifat-count", `${b.readUInt32LE(64)} ≠ ${miniSecs.length}`)
  const miniFat: number[] = []
  for (const s of miniSecs) { const x = sec(s); for (let i = 0; i < ss; i += 4) miniFat.push(x.readUInt32LE(i)) }
  interface Ent { name: string; type: number; left: number; right: number; child: number; start: number; size: number }
  const ents: Ent[] = []
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const nl = dir.readUInt16LE(o + 64)
    ents.push({ name: nl >= 2 ? dir.subarray(o, o + nl - 2).toString("utf16le") : "", type: dir[o + 66], left: dir.readInt32LE(o + 68), right: dir.readInt32LE(o + 72), child: dir.readInt32LE(o + 76), start: dir.readUInt32LE(o + 116), size: dir.readUInt32LE(o + 120) })
  }
  const root = ents[0]
  if (!root || root.type !== 5) { add("cfb-root", ""); return [] }
  const mini = root.size && root.start !== END ? Buffer.concat(chain(root.start, "mini 스트림").map(sec)) : Buffer.alloc(0)
  if (mini.length < root.size) add("cfb-ministream", `${mini.length} < ${root.size}`)
  const miniOwner = new Map<number, string>()
  const streams: CfbStream[] = []
  const seen = new Set<number>()
  const walk = (id: number, base: string): void => {
    // 형제 트리: 가운데 차례로 돌며 이름 차례가 맞는지 본다
    const order: string[] = []
    const visit = (i: number): void => {
      if (i < 0) return
      if (i >= ents.length || seen.has(i)) { add("cfb-tree", `${base} ${i}`); return }
      seen.add(i)
      const e = ents[i]
      visit(e.left)
      order.push(e.name)
      const path = base + e.name
      if (e.type === 1) walk(e.child, path + "/")
      else if (e.type === 2) {
        if (e.size === 0) streams.push({ path, size: 0, data: Buffer.alloc(0) })
        else if (e.size < cutoff) {
          const c = chain(e.start, path, miniFat, Math.floor(mini.length / ms), false)
          for (const s of c) { const o = miniOwner.get(s); if (o !== undefined) add("cfb-mini-shared", `${s}: ${o} · ${path}`); miniOwner.set(s, path) }
          if (c.length !== Math.ceil(e.size / ms)) add("cfb-stream-size", `${path} ${e.size} 조각 ${c.length}`)
          streams.push({ path, size: e.size, data: Buffer.concat(c.map(s => mini.subarray(s * ms, (s + 1) * ms))).subarray(0, e.size) })
        } else {
          const c = chain(e.start, path)
          if (c.length !== Math.ceil(e.size / ss)) add("cfb-stream-size", `${path} ${e.size} 섹터 ${c.length}`)
          streams.push({ path, size: e.size, data: Buffer.concat(c.map(sec)).subarray(0, e.size) })
        }
      } else add("cfb-type", `${path} ${e.type}`)
      visit(e.right)
    }
    visit(id)
    for (let i = 1; i < order.length; i++) if (nameOrder(order[i - 1], order[i]) >= 0) { add("cfb-order", `${base}${order[i - 1]} · ${order[i]}`); break }
  }
  walk(root.child, "")
  return streams
}

// ─── 레코드 ───────────────────────────────────────────

export interface Rec { tag: number; level: number; data: Buffer }

export function readRecs(data: Buffer, at: string, add: Add): Rec[] {
  const out: Rec[] = []
  let o = 0
  while (o + 4 <= data.length) {
    const h = data.readUInt32LE(o)
    o += 4
    let size = h >>> 20
    if (size === 0xfff) { if (o + 4 > data.length) { add("rec-cut", at); break } size = data.readUInt32LE(o); o += 4 }
    if (o + size > data.length) { add("rec-cut", `${at} ${out.length}번째`); break }
    out.push({ tag: h & 0x3ff, level: (h >>> 10) & 0x3ff, data: data.subarray(o, o + size) })
    o += size
  }
  if (o < data.length && data.subarray(o).some(x => x)) add("rec-tail", `${at} ${data.length - o}바이트`)
  let prev = -1
  for (const [i, r] of out.entries()) { if (r.level > prev + 1) { add("rec-level", `${at} ${i}번째 ${prev}→${r.level}`); break } prev = r.level }
  return out
}

/** 개수표(ID_MAPPINGS) 자리 → 세는 레코드 */
const MAPPED: Array<[number, number, string]> = [[0, 0x12, "그림"], [8, 0x14, "테두리"], [9, 0x15, "글자 모양"], [10, 0x16, "탭"], [11, 0x17, "번호"], [12, 0x18, "글머리표"], [13, 0x19, "문단 모양"], [14, 0x1a, "스타일"], [15, 0x5c, "메모 모양"], [16, 0x60, "변경 추적"], [17, 0x61, "변경 추적 작성자"]]
const isExt = (c: number): boolean => (c >= 1 && c <= 3) || c === 11 || c === 12 || (c >= 14 && c <= 18) || (c >= 21 && c <= 23)
const isInline = (c: number): boolean => (c >= 4 && c <= 9) || c === 19 || c === 20

interface Counts { char: number; para: number; style: number; border: number }

function checkBody(recs: Rec[], at: string, n: Counts, add: Add): void {
  const instances = new Map<number, number>()
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i]
    // 목록 머리: 뒤에 오는 같은 수준 문단 수
    if (r.tag === 0x48) {
      const want = r.data.readUInt16LE(0)
      let got = 0, last = -1
      for (let j = i + 1; j < recs.length && recs[j].level >= r.level && !(recs[j].level === r.level && recs[j].tag !== 0x42); j++) if (recs[j].level === r.level) { got++; last = j }
      if (want !== got) add("list-count", `${at} 레코드 ${i} 적힌 ${want} 실제 ${got}`)
      if (last >= 0 && !(recs[last].data.readUInt32LE(0) & 0x80000000)) add("list-last", `${at} 레코드 ${last}`)
    }
    if (r.tag !== 0x42) continue
    const where = `${at} 문단 레코드 ${i}`
    if (r.data.length < 22) { add("para-short", where); continue }
    const nChars = r.data.readUInt32LE(0) & 0x7fffffff, mask = r.data.readUInt32LE(4), shape = r.data.readUInt16LE(8), style = r.data[10]
    const nCs = r.data.readUInt16LE(12), nRange = r.data.readUInt16LE(14), nLine = r.data.readUInt16LE(16)
    if (shape >= n.para) add("para-shape", `${where} ${shape} ≥ ${n.para}`)
    if (style >= n.style) add("para-style", `${where} ${style} ≥ ${n.style}`)
    const inst = r.data.readUInt32LE(18)
    if (inst && inst !== 0x80000000) instances.set(inst, (instances.get(inst) ?? 0) + 1)
    let textLen = 0, cs = 0, seg = 0, range = 0, ext = 0, ctrls = 0, realMask = 0, cr = false
    for (let j = i + 1; j < recs.length && recs[j].level > r.level; j++) {
      const c = recs[j]
      if (c.level !== r.level + 1) continue
      if (c.tag === 0x43) {
        textLen += c.data.length / 2
        let k = 0
        while (k + 1 < c.data.length) {
          const ch = c.data.readUInt16LE(k)
          if (ch < 32) realMask |= 1 << ch
          if (isExt(ch) || isInline(ch)) {
            if (k + 16 > c.data.length) { add("text-ctrl-cut", where); break }
            if (c.data.readUInt16LE(k + 14) !== ch) add("text-ctrl-end", `${where} ${ch}`)
            if (isExt(ch)) ext++
            k += 16
          } else k += 2
        }
        cr = c.data.length >= 2 && c.data.readUInt16LE(c.data.length - 2) === 13
      } else if (c.tag === 0x44) {
        cs += c.data.length / 8
        let prev = -1
        for (let k = 0; k + 8 <= c.data.length; k += 8) {
          const pos = c.data.readUInt32LE(k), id = c.data.readUInt32LE(k + 4)
          if (id >= n.char) add("char-shape", `${where} ${id} ≥ ${n.char}`)
          if (k === 0 && pos !== 0) add("char-first", `${where} ${pos}`)
          if (pos <= prev) add("char-order", `${where} ${prev} → ${pos}`)
          if (pos >= Math.max(nChars, 1)) add("char-pos", `${where} ${pos} ≥ ${nChars}`)
          prev = pos
        }
      } else if (c.tag === 0x45) {
        seg += c.data.length / 36
        let prev = -1
        for (let k = 0; k + 36 <= c.data.length; k += 36) {
          const pos = c.data.readUInt32LE(k)
          if (pos < prev) add("line-order", where)
          if (pos >= Math.max(nChars, 1)) add("line-pos", `${where} ${pos} ≥ ${nChars}`)
          prev = pos
        }
      } else if (c.tag === 0x46) range += c.data.length / 12
      else if (c.tag === 0x47) ctrls++
    }
    if (textLen !== nChars && !(textLen === 0 && nChars <= 1)) add("para-chars", `${where} 적힌 ${nChars} 실제 ${textLen}`)
    if (textLen > 0 && !cr) add("para-end", where)
    if (cs !== nCs) add("char-count", `${where} 적힌 ${nCs} 실제 ${cs}`)
    if (seg !== nLine) add("line-count", `${where} 적힌 ${nLine} 실제 ${seg}`)
    if (range !== nRange) add("range-count", `${where} 적힌 ${nRange} 실제 ${range}`)
    if (ext !== ctrls) add("ctrl-count", `${where} 글 ${ext} 머리 ${ctrls}`)
    // 머리의 제어 마스크: 글에 든 제어 문자(문단 끝·줄 나눔은 저장본마다 달라 뺀다)
    if (textLen && ((mask ^ realMask) >>> 0) & 0x00ffdbfe) add("ctrl-mask", `${where} ${mask.toString(16)} ≠ ${(realMask >>> 0).toString(16)}`)
  }
  for (const [id, c] of instances) if (c > 1) add("para-id-dup", `${at} ${id} ×${c}`)
  // 표: 행마다 칸 수·칸 주소
  for (let i = 0; i < recs.length; i++) {
    const t = recs[i]
    if (t.tag !== 0x4d || t.data.length < 18) continue
    const rows = t.data.readUInt16LE(4), cols = t.data.readUInt16LE(6), where = `${at} 표 레코드 ${i} ${rows}×${cols}`
    if (!rows || !cols || t.data.length < 18 + rows * 2 + 2) { add("tbl-head", where); continue }
    const perRow = Array.from({ length: rows }, (_, k) => t.data.readUInt16LE(18 + k * 2))
    const bf = t.data.readUInt16LE(18 + rows * 2)
    if (bf > n.border) add("tbl-border", `${where} ${bf}`)
    const occ = new Uint8Array(rows * cols), got = Array<number>(rows).fill(0)
    let over = 0, out = 0
    for (let j = i + 1; j < recs.length && recs[j].level >= t.level; j++) {
      const c = recs[j]
      if (c.level !== t.level || c.tag !== 0x48 || c.data.length < 34) continue
      const col = c.data.readUInt16LE(8), row = c.data.readUInt16LE(10), cspan = c.data.readUInt16LE(12), rspan = c.data.readUInt16LE(14), cb = c.data.readUInt16LE(32)
      if (cb > n.border) add("cell-border", `${where} (${row},${col}) ${cb}`)
      if (!cspan || !rspan || row + rspan > rows || col + cspan > cols) { out++; continue }
      got[row]++
      for (let y = row; y < row + rspan; y++) for (let x = col; x < col + cspan; x++) { if (occ[y * cols + x]) over++; occ[y * cols + x] = 1 }
    }
    const holes = occ.reduce((a, x) => a + (x ? 0 : 1), 0)
    if (out) add("tbl-out", `${where} ${out}칸`)
    if (over) add("tbl-overlap", `${where} ${over}칸`)
    if (holes) add("tbl-hole", `${where} ${holes}칸`)
    if (perRow.some((x, k) => x !== got[k])) add("tbl-rowcells", `${where} 적힌 ${perRow.join(",").slice(0, 60)} 실제 ${got.join(",").slice(0, 60)}`)
  }
}

export function checkHwp(file: Uint8Array): CheckIssue[] {
  const issues: CheckIssue[] = []
  const add: Add = (code, at) => { issues.push({ code, at }) }
  const streams = readCfb(file, add), by = new Map(streams.map(s => [s.path, s]))
  const fh = by.get("FileHeader")?.data
  if (!fh || fh.length < 40 || !fh.subarray(0, 17).toString("latin1").startsWith("HWP Document File")) { add("fileheader", ""); return issues }
  const flags = fh.readUInt32LE(36)
  // 암호·배포용은 본문이 암호문이라 컨테이너만 본다
  if (flags & 0b10110) return issues
  const inflate = (s: CfbStream): Buffer | null => {
    if (!(flags & 1)) return s.data
    try { return inflateRawSync(s.data, { maxOutputLength: 1 << 30 }) } catch { add("inflate", s.path); return null }
  }
  const di = by.get("DocInfo"), diData = di && inflate(di)
  if (!diData) { add("docinfo", ""); return issues }
  const info = readRecs(diData, "DocInfo", add)
  const count = (tag: number): number => info.filter(r => r.tag === tag).length
  const n: Counts = { char: count(0x15), para: count(0x19), style: count(0x1a), border: count(0x14) }
  const map = info.find(r => r.tag === 0x11)?.data
  if (!map) add("idmap", "없음")
  else {
    for (const [k, tag, name] of MAPPED) if (map.length >= k * 4 + 4 && map.readUInt32LE(k * 4) !== count(tag)) add("idmap", `${name} 적힌 ${map.readUInt32LE(k * 4)} 실제 ${count(tag)}`)
    const faces = [1, 2, 3, 4, 5, 6, 7].reduce((a, k) => a + (map.length >= k * 4 + 4 ? map.readUInt32LE(k * 4) : 0), 0)
    if (faces !== count(0x13)) add("idmap", `글꼴 적힌 ${faces} 실제 ${count(0x13)}`)
  }
  const sections = streams.filter(s => /^BodyText\/Section\d+$/.test(s.path))
  const prop = info.find(r => r.tag === 0x10)?.data
  if (prop && prop.length === 26 && prop.readUInt16LE(0) !== sections.length) add("sec-count", `적힌 ${prop.readUInt16LE(0)} 실제 ${sections.length}`)
  for (const s of sections) {
    const data = inflate(s)
    if (!data) continue
    const recs = readRecs(data, s.path.slice(9), add)
    checkBody(recs, s.path.slice(9), n, add)
  }
  for (const r of info) if (r.tag === 0x12 && r.data.length >= 4 && (r.data.readUInt16LE(0) & 15) !== 0) {
    const id = r.data.readUInt16LE(2).toString(16).toUpperCase().padStart(4, "0")
    if (!streams.some(s => s.path.toUpperCase().startsWith(`BINDATA/BIN${id}.`))) add("bin-missing", `BIN${id}`)
  }
  return issues
}
