/**
 * 변경 추적 문서 HWP 패치의 지움 수락. 패치는 고친 본문을 한글이 그리도록 FileHeader 의 추적 비트(14)를 끈다. 본문(BodyText)에는
 * 추적으로 지운 글이 영역 태그 종류 0x11 구간으로 남아 있는데, 파서는 그 비트가 선 문서에서만 지운 구간을 숨기므로 비트를 끈 패치본을
 * 다시 읽으면 지운 글이 되살아났다. 비트를 끄기 전에 지운 구간의 글을 실제로 지운다(지움 수락: 지금 내용만 남는다). 넣은 글의
 * 영역 태그 등 다른 태그는 자리만 옮겨 둔다.
 *
 * 문단마다: 파서가 지운 구간에서 숨기는 것(글자·탭·강제 줄바꿈, 표·그리기 개체 컨트롤은 그 CTRL_HEADER 묶음째)을 빼고, 글자 모양 위치를
 * 당기고, 지움 영역 태그를 빼고, 줄 나눔 정보(LINE_SEG)는 지운다(글을 고친 문단처럼 한글이 다시 짠다). 문단 끝·필드·각주 같은 다른 제어
 * 문자는 파서처럼 남긴다. 문단 글이 여러 레코드로 나뉘었거나 글을 낱자로 못 나누거나 개체 컨트롤의 짝 CTRL_HEADER 가 맞지 않으면 그 문단은
 * 손대지 않고 failed 로 센다. 칸·글상자 안 문단도 같은 규칙(레코드 수준으로 문단을 찾는다)
 */
import { TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_CHAR_SHAPE, TAG_PARA_LINE_SEG, TAG_PARA_RANGE_TAG, TAG_CTRL_HEADER, RANGE_TRACK_DELETE, isExtendedOnlyCtrlChar } from "../hwp5/record.js"

interface Rec { tagId: number; level: number; data: Buffer }

const id4 = (s: string): number => ((s.charCodeAt(0) << 24) | (s.charCodeAt(1) << 16) | (s.charCodeAt(2) << 8) | s.charCodeAt(3)) >>> 0
const swap32 = (v: number): number => (((v & 0xff) << 24) | (((v >>> 8) & 0xff) << 16) | (((v >>> 16) & 0xff) << 8) | (v >>> 24)) >>> 0
/** 지운 구간에서 묶음째 뺄 개체 컨트롤: 표·그리기 개체 */
const DROPPABLE = new Set([id4("tbl "), id4("gso ")])

/** PARA_TEXT 의 낱자: 바이트 범위·코드(appendParaText 의 전진 규칙: 탭·인라인·확장 컨트롤 16바이트, 짝 서로게이트 4바이트, 나머지 2바이트) */
function tokens(data: Buffer): Array<{ start: number; end: number; ch: number }> | null {
  const out: Array<{ start: number; end: number; ch: number }> = []
  let i = 0
  while (i + 1 < data.length) {
    const ch = data.readUInt16LE(i), start = i
    i += 2
    if (ch >= 0xd800 && ch <= 0xdbff && i + 1 < data.length && (data.readUInt16LE(i) & 0xfc00) === 0xdc00) i += 2
    else if (ch < 0x20 && (isExtendedOnlyCtrlChar(ch) || (ch >= 4 && ch <= 9) || ch === 19 || ch === 20)) {
      if (i + 14 > data.length) return null
      i += 14
    }
    out.push({ start, end: i, ch })
  }
  return i === data.length ? out : null
}

/** 레코드 j 와 그 아래(더 깊은 수준) 레코드의 끝 */
function groupEnd(recs: Rec[], j: number): number {
  let e = j + 1
  while (e < recs.length && recs[e].level > recs[j].level) e++
  return e
}

/** 문단 머리 h 의 지운 구간을 수락하는 레코드 바꾸기(null 은 빼기). 지운 구간이 없으면 undefined, 못 하면 null */
function acceptPara(recs: Rec[], h: number): Map<number, Buffer | null> | null | undefined {
  const level = recs[h].level, end = groupEnd(recs, h)
  const kids: number[] = []
  for (let j = h + 1; j < end; j++) if (recs[j].level === level + 1) kids.push(j)
  const rt = kids.find(j => recs[j].tagId === TAG_PARA_RANGE_TAG)
  if (rt === undefined) return undefined
  const tags: Array<[number, number, number]> = []
  for (let o = 0; o + 12 <= recs[rt].data.length; o += 12) tags.push([recs[rt].data.readUInt32LE(o), recs[rt].data.readUInt32LE(o + 4), recs[rt].data.readUInt32LE(o + 8)])
  const isDel = ([s, e, t]: [number, number, number]): boolean => t >>> 24 === RANGE_TRACK_DELETE && e > s
  const del = tags.filter(isDel)
  if (!del.length) return undefined
  const texts = kids.filter(j => recs[j].tagId === TAG_PARA_TEXT)
  if (texts.length !== 1) return null
  const data = recs[texts[0]].data
  const toks = tokens(data)
  if (!toks) return null
  // 지운 구간을 시작 순으로 합쳐 두고 낱자 자리 순으로 커서 하나만 민다. 종전엔 낱자마다 구간 전체를 훑어 낱자 × 구간 제곱 시간이었다
  // (문단 13만 자·구간 6.5만 개 HWP 250KB 수락 17.4초)
  const spans: Array<[number, number]> = []
  for (const [s, e] of [...del].sort((a, b) => a[0] - b[0])) {
    const last = spans[spans.length - 1]
    if (last && s <= last[1]) last[1] = Math.max(last[1], e)
    else spans.push([s, e])
  }
  let cur = 0
  const inDel = (pos: number): boolean => {
    while (cur < spans.length && spans[cur][1] <= pos) cur++
    return cur < spans.length && spans[cur][0] <= pos
  }
  // 확장 컨트롤 차례 = 직속 CTRL_HEADER 차례
  const ctrls = kids.filter(j => recs[j].tagId === TAG_CTRL_HEADER)
  let ext = 0
  const out = new Map<number, Buffer | null>()
  const removed: Array<[number, number]> = []  // 뺀 [WCHAR 시작, 끝)
  const removedCodes = new Set<number>()
  const gone = new Uint8Array(toks.length)  // 뺀 낱자 표시
  for (let ti = 0; ti < toks.length; ti++) {
    const t = toks[ti]
    const extended = t.ch < 0x20 && isExtendedOnlyCtrlChar(t.ch)
    const k = extended ? ext++ : -1
    if (!inDel(t.start / 2)) continue
    // 파서가 지운 구간에서 숨기는 것만 뺀다(글자·탭·줄바꿈 0x0a·묶음 빈칸 0x1e·고정폭 빈칸 0x1f, 표·그리기 개체). 문단 끝·필드·각주 같은
    // 다른 제어 문자는 남긴다
    if (extended) {
      const c = ctrls[k], cid = data.readUInt32LE(t.start + 2)
      if (!(DROPPABLE.has(cid) || DROPPABLE.has(swap32(cid)))) continue
      const hid = c !== undefined && recs[c].data.length >= 4 ? recs[c].data.readUInt32LE(0) : -1
      if (c === undefined || !(hid === cid || swap32(hid) === cid)) return null
      // 묶음 끝은 한 번만 잰다(for 조건에서 매번 재면 묶음 레코드 수의 제곱: 50열 표 164KB 37.6초)
      const end = groupEnd(recs, c)
      for (let j = c; j < end; j++) out.set(j, null)
    } else if (t.ch < 0x20 && t.ch !== 0x09 && t.ch !== 0x0a && t.ch !== 0x1e && t.ch !== 0x1f) continue
    if (t.ch < 0x20) removedCodes.add(t.ch)
    gone[ti] = 1
    const last = removed[removed.length - 1]
    if (last && last[1] === t.start / 2) last[1] = t.end / 2
    else removed.push([t.start / 2, t.end / 2])
  }
  // 뺀 구간은 자리 순이고 겹치지 않는다: 앞 구간들의 뺀 길이 합을 두고 이분 탐색(자리마다 구간 전체를 훑지 않게)
  const before: number[] = []
  let sum = 0
  for (const [s, e] of removed) { before.push(sum); sum += e - s }
  /** 옛 WCHAR 자리 → 새 자리(뺀 구간 안 자리는 구간 시작으로) */
  const map = (p: number): number => {
    let lo = 0, hi = removed.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (removed[mid][0] < p) lo = mid + 1; else hi = mid }
    if (lo === 0) return p
    const [s, e] = removed[lo - 1]
    return p >= e ? p - before[lo - 1] - (e - s) : s - before[lo - 1]
  }
  const keep = toks.filter((_, ti) => !gone[ti])
  const text = Buffer.concat(keep.map(t => data.subarray(t.start, t.end)))
  out.set(texts[0], text)
  const header = Buffer.from(recs[h].data)
  header.writeUInt32LE(((header.readUInt32LE(0) & 0x80000000) | (text.length / 2)) >>> 0, 0)
  // 뺀 제어 문자 중 남은 글에 더 없는 것은 컨트롤 마스크에서 뺀다
  let mask = header.readUInt32LE(4)
  for (const c of removedCodes) if (!keep.some(t => t.ch === c)) mask &= ~(1 << c)
  header.writeUInt32LE(mask >>> 0, 4)
  for (const j of kids) {
    const r = recs[j]
    if (r.tagId === TAG_CHAR_SHAPE && !out.has(j)) {
      const pairs: Array<[number, number]> = []
      for (let o = 0; o + 8 <= r.data.length; o += 8) {
        const p = map(r.data.readUInt32LE(o)), id = r.data.readUInt32LE(o + 4), last = pairs[pairs.length - 1]
        if (last && last[0] === p) last[1] = id
        else pairs.push([p, id])
      }
      const kept = pairs.filter((x, k) => k === 0 || x[1] !== pairs[k - 1][1])
      const buf = Buffer.alloc(kept.length * 8)
      kept.forEach(([p, id], k) => { buf.writeUInt32LE(p >>> 0, k * 8); buf.writeUInt32LE(id >>> 0, k * 8 + 4) })
      header.writeUInt16LE(kept.length, 12)
      out.set(j, buf)
    } else if (r.tagId === TAG_PARA_LINE_SEG) { out.set(j, null); header.writeUInt16LE(0, 16) }
    else if (j === rt) {
      const rest = tags.filter(x => !isDel(x)).map(([s, e, t]): [number, number, number] => [map(s), map(e), t])
      header.writeUInt16LE(rest.length, 14)
      const buf = Buffer.alloc(rest.length * 12)
      rest.forEach(([s, e, t], k) => { buf.writeUInt32LE(s >>> 0, k * 12); buf.writeUInt32LE(e >>> 0, k * 12 + 4); buf.writeUInt32LE(t >>> 0, k * 12 + 8) })
      out.set(j, rest.length ? buf : null)
    }
  }
  out.set(h, header)
  return out
}

/** 구역 레코드의 추적 지움을 모두 수락한 레코드 목록. 지운 구간이 없으면 null. paras: 수락한 문단 수, failed: 손대지 못한 문단 수 */
export function acceptTrackedDeletes(recs: Rec[]): { records: Rec[]; paras: number; failed: number } | null {
  const repl = new Map<number, Buffer | null>()
  let paras = 0, failed = 0
  for (let h = 0; h < recs.length; h++) {
    if (recs[h].tagId !== TAG_PARA_HEADER || recs[h].data.length < 18 || repl.get(h) === null) continue
    const ch = acceptPara(recs, h)
    if (ch === undefined) continue
    if (ch === null) { failed++; continue }
    paras++
    for (const [j, d] of ch) repl.set(j, d)
  }
  if (!paras && !failed) return null
  const records: Rec[] = []
  recs.forEach((r, j) => {
    const d = repl.get(j)
    if (d !== null) records.push(d ? { ...r, data: d } : r)
  })
  return { records, paras, failed }
}
