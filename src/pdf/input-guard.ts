/**
 * PDF 입력 상한: 엔진(hayro wasm)에 넘기기 전에 바이트를 한 번 훑어 엔진이 오래 붙잡히거나 메모리를 크게 쓰는 두 꼴을 푼다.
 * 엔진 호출은 동기라 한번 들어가면 끊을 수 없다(이벤트 루프가 그동안 멈춘다).
 *
 * 1. 너무 깊게 겹친 사전·배열(MAX_NESTING 단 넘게): 엔진은 512단 넘는 객체를 못 읽고, 그 객체가 Catalog 면 파일 전체를 다시 훑으며
 *    `<<` 자리마다 512단까지 다시 읽었다(7.2MB 에 17.3초). 쪽 사전의 쓰지 않는 키 값이 깊어도 쪽 사전째 못 읽어 "페이지가 없습니다" 였다.
 *    넘는 자리부터 짝이 닫히는 데까지를 같은 길이의 `null` 과 공백으로 덮는다(바이트 위치가 그대로라 상호 참조 표가 맞다).
 * 2. 내용 스트림 압축 폭탄: 풀면 MAX_CONTENT_BYTES 를 넘는 내용 스트림(쪽 내용처럼 /Type·/Subtype 없는 FlateDecode 스트림). 엔진이
 *    풀린 내용을 통째로 두 배씩 늘려 담아 0.9MB PDF(풀면 256MB)가 RSS 2GB 였다. 첫 바이트를 잘못된 deflate 블록으로 바꿔 엔진이 빈 내용으로 읽게 한다.
 *    훑기(guardPdfInput)는 후보만 모으고, 푼 크기는 checkContentBombs 가 흘려 풀며 세기만 한다(풀린 바이트를 들지 않고 이벤트 루프를 막지 않는다).
 *    문서 하나에서 세는 양은 MAX_GUARD_INFLATE 까지: 종전엔 쓰지 않는 스트림까지 하나씩 64MB 를 다 풀어 10MB PDF 가 3.46초 이벤트 루프를 막았다.
 *    예산을 넘은 뒤의 후보는 엔진이 스스로 64MB 에서 멈춘다(hayro-syntax MAX_DECODED_LEN).
 *
 * 문자열·주석·스트림 본문 안의 괄호는 세지 않는다. 고친 자리는 edits 로 돌려준다(엔진 인스턴스를 다시 열 때 같은 자리를 다시 고친다).
 */

import { createInflate, constants as zlibConstants } from "zlib"

/** 사전·배열 겹침 상한. 코퍼스 PDF 1,911개(764MB)의 가장 깊은 겹침은 5단이다(훑기는 문서 합 2.1초, 가장 오래 걸린 문서 0.16초) */
export const MAX_NESTING = 64
/** 풀린 내용 스트림 하나의 상한(코퍼스 PDF 1,911개에서 넘는 스트림 없음) */
export const MAX_CONTENT_BYTES = 64 * 1024 * 1024
/** 문서 하나에서 내용 스트림 후보를 풀어 세는 양의 합 상한 */
export const MAX_GUARD_INFLATE = 256 * 1024 * 1024

export interface PdfInputGuard {
  /** 고친 자리: [시작, 덮어쓸 바이트] */
  edits: Array<[number, Uint8Array]>
  /** 깊어서 null 로 덮은 객체 값 수 */
  deepValues: number
  /** 풀면 상한을 넘어 읽지 않은 내용 스트림 수 */
  contentBombs: number
  /** 본 가장 깊은 겹침 */
  maxDepth: number
  /** 내용 스트림 후보(FlateDecode 하나만 건 사전): [본문 시작, 끝]. checkContentBombs 가 푼 크기를 센다 */
  contentCandidates: Array<[number, number]>
}

const NULL_BYTES = [0x6e, 0x75, 0x6c, 0x6c] // "null"
const isWhite = (c: number) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0x00
const isDelim = (c: number) => isWhite(c) || c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x2f || c === 0x25
const ascii = (b: Uint8Array, at: number, word: string) => {
  for (let k = 0; k < word.length; k++) if (b[at + k] !== word.charCodeAt(k)) return false
  return true
}
const STREAM = new TextEncoder().encode("endstream")
/** 내용 스트림처럼 보는 사전: 이 이름들 밖의 이름이 있으면(그림·글꼴·폼·객체 스트림 등) 보지 않는다 */
const CONTENT_DICT_NAMES = new Set(["Length", "Filter", "FlateDecode", "Fl"])

/**
 * PDF 바이트를 제자리에서 고친다. b 는 엔진에 넘길 사본(엔진 메모리)이다
 */
export function guardPdfInput(b: Uint8Array): PdfInputGuard {
  const out: PdfInputGuard = { edits: [], deepValues: 0, contentBombs: 0, maxDepth: 0, contentCandidates: [] }
  const n = b.length
  let depth = 0
  /** MAX_NESTING 단을 넘은 값의 시작(없으면 −1) */
  let deepStart = -1
  /** 바깥 사전(0 → 1단)의 시작·끝: 스트림 사전 */
  let dictStart = -1, dictEnd = -1
  const cover = (from: number, to: number) => {
    const fill = new Uint8Array(to - from).fill(0x20)
    fill.set(NULL_BYTES.slice(0, fill.length))
    b.set(fill, from)
    out.edits.push([from, fill])
    out.deepValues++
  }
  const open = (at: number) => {
    if (depth === MAX_NESTING && deepStart < 0) deepStart = at
    if (depth === 0) dictStart = at
    depth++
    if (depth > out.maxDepth) out.maxDepth = depth
  }
  const close = (end: number) => {
    if (depth === 0) return
    depth--
    if (depth === 0) dictEnd = end
    if (depth === MAX_NESTING && deepStart >= 0) { cover(deepStart, end); deepStart = -1 }
  }
  /** 객체가 끝났다: 닫히지 않은 깊은 값은 여기까지 덮는다 */
  const reset = (at: number) => {
    if (deepStart >= 0) cover(deepStart, at)
    deepStart = -1
    depth = 0
    dictStart = dictEnd = -1
  }
  let i = 0
  while (i < n) {
    const c = b[i]!
    if (c === 0x25) { // % 주석
      while (i < n && b[i] !== 0x0a && b[i] !== 0x0d) i++
    } else if (c === 0x28) { // ( 글
      let p = 1
      i++
      while (i < n && p > 0) {
        const d = b[i]!
        if (d === 0x5c) i++
        else if (d === 0x28) p++
        else if (d === 0x29) p--
        i++
      }
    } else if (c === 0x3c) {
      if (b[i + 1] === 0x3c) { open(i); i += 2 } else { // < 16진 글 >
        while (i < n && b[i] !== 0x3e) i++
        i++
      }
    } else if (c === 0x3e) {
      if (b[i + 1] === 0x3e) { i += 2; close(i) } else i++
    } else if (c === 0x5b) { open(i); i++ }
    else if (c === 0x5d) { i++; close(i) }
    // 이름 "/stream" 은 낱말이 아니다(종전엔 "/K /stream" + 줄바꿈 뒤를 스트림 본문으로 보아 그 뒤 깊은 사전을 훑지 않았다)
    else if (c === 0x73 && ascii(b, i, "stream") && (i === 0 || (isDelim(b[i - 1]!) && b[i - 1] !== 0x2f)) && (b[i + 6] === 0x0a || b[i + 6] === 0x0d)) {
      let data = i + 6
      if (b[data] === 0x0d) data++
      if (b[data] === 0x0a) data++
      // 끝은 /Length(바로 적힌 수)가 맞으면 그 자리, 아니면 endstream 을 찾는다(본문 바이트 안 "endstream" 에서 멈추지 않게)
      const own = depth === 0 && dictEnd >= 0 && dictEnd <= i
      const end = (own ? streamEnd(b, dictStart, dictEnd, data) : null) ?? indexOf(b, STREAM, data)
      if (own) checkContent(b, dictStart, dictEnd, data, end < 0 ? n : end, out)
      if (end < 0) break
      i = end + STREAM.length
    } else if (c === 0x65 && ascii(b, i, "endobj") && (i === 0 || isDelim(b[i - 1]!))) {
      reset(i)
      i += 6
    } else i++
  }
  reset(n)
  return out
}

/** 스트림 사전의 /Length 가 바로 적힌 수이고 그 뒤(공백 다음)가 endstream 이면 그 자리 */
function streamEnd(b: Uint8Array, dictStart: number, dictEnd: number, data: number): number | null {
  if (dictStart < 0 || dictEnd - dictStart > 4096) return null
  const m = /\/Length\s+(\d+)(?![\d\s]*R\b)/.exec(Buffer.from(b.buffer, b.byteOffset + dictStart, dictEnd - dictStart).toString("latin1"))
  if (!m) return null
  let at = data + Number(m[1])
  while (at < b.length && isWhite(b[at]!)) at++
  return at < b.length && ascii(b, at, "endstream") ? at : null
}

function indexOf(b: Uint8Array, needle: Uint8Array, from: number): number {
  return Buffer.from(b.buffer, b.byteOffset, b.byteLength).indexOf(needle, from)
}

/** 스트림 사전이 내용 스트림 꼴(FlateDecode 하나)이면 후보로 모은다(푼 크기는 checkContentBombs) */
function checkContent(b: Uint8Array, dictStart: number, dictEnd: number, data: number, end: number, out: PdfInputGuard): void {
  if (end - data < 2 || dictEnd - dictStart > 512) return
  const dict = Buffer.from(b.buffer, b.byteOffset + dictStart, dictEnd - dictStart).toString("latin1")
  const names = [...dict.matchAll(/\/([^\s/<>[\]()%{}]+)/g)].map(m => m[1]!)
  if (!names.some(x => x === "FlateDecode" || x === "Fl") || names.some(x => !CONTENT_DICT_NAMES.has(x))) return
  out.contentCandidates.push([data, end])
}

/**
 * 후보 내용 스트림을 흘려 풀며 크기만 센다: 상한을 넘으면 첫 바이트를 잘못된 deflate 블록으로 고친다(b 와 guard.edits).
 * 문서 하나에서 세는 양은 budget 까지(넘은 뒤 후보는 엔진의 풀린 크기 상한에 맡긴다). 푸는 일은 zlib 스레드에서 한다. 센 바이트 합을 돌려준다
 */
export async function checkContentBombs(b: Uint8Array, guard: PdfInputGuard, budget = MAX_GUARD_INFLATE): Promise<number> {
  let counted = 0
  for (const [data, end] of guard.contentCandidates) {
    if (counted >= budget) break
    const n = await inflatedBytes(b.subarray(data, end), Math.min(MAX_CONTENT_BYTES, budget - counted))
    counted += n
    if (n <= MAX_CONTENT_BYTES) continue
    // 엔진은 zlib 머리가 아니면 날 deflate 로 읽는다: BFINAL=1·BTYPE=11(예약) 블록은 곧바로 오류라 빈 내용이 된다
    const fix = Uint8Array.of(0x07)
    b.set(fix, data)
    guard.edits.push([data, fix])
    guard.contentBombs++
  }
  return counted
}

/** zlib 본문을 풀어 나온 바이트 수(limit 을 넘으면 거기서 멈추고 limit 보다 큰 값). 풀 수 없는 자리에서 멈추면 거기까지 */
function inflatedBytes(body: Uint8Array, limit: number): Promise<number> {
  return new Promise(resolve => {
    const z = createInflate({ finishFlush: zlibConstants.Z_SYNC_FLUSH, chunkSize: 64 * 1024 })
    let n = 0, settled = false
    const done = () => { if (!settled) { settled = true; resolve(n) } }
    z.on("data", (d: Buffer) => {
      n += d.length
      if (n > limit) { done(); z.destroy() }
    })
    z.on("end", done)
    z.on("error", done)
    z.on("close", done)
    z.end(Buffer.from(body.buffer, body.byteOffset, body.byteLength))
  })
}
