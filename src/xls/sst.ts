/**
 * BIFF8 Shared String Table 디코더.
 *
 * SST 레코드(0x00FC)는 데이터가 8224B를 초과하면 직후 CONTINUE(0x003C) 레코드로 분할됨.
 * 단순히 데이터를 이어붙이는 게 아니라, **각 CONTINUE 경계의 첫 바이트는 새 flags
 * 바이트로 재해석**해야 한다 (MS-XLS §2.4.265 ~ §2.4.272).
 *
 * 본 모듈은 SST + 후속 CONTINUE를 통합 버퍼로 만든 후, segments 경계를 활용해
 * XLUnicodeRichExtendedString을 순차 디코딩한다.
 *
 * 참조: docs/biff8-spec.md §3.3
 */

import { decodeCompressed, decodeUtf16Le } from "./encoding.js"
import { combineWithContinue, type BiffRecord, OP_SST } from "./record.js"
import type { ScriptKind } from "../script-tags.js"
import { MAX_RICH_STRINGS } from "../xlsx/invisible.js"
import type { XlsHiding } from "./invisible.js"

/** 서식 run: [글자 자리 ich, 첨자 종류]. 그 자리부터 다음 run 앞까지 ([MS-XLS] 2.5.129 FormatRun) */
export type SstRun = [number, ScriptKind | null]

interface ParseStringResult {
  text: string
  consumed: number
  /** 서식 run 의 [글자 자리 ich, FontIndex] (readRuns 일 때만) */
  runs?: Array<[number, number]>
}

/**
 * 단일 XLUnicodeRichExtendedString 디코딩.
 *
 * 구조 (가변):
 *   cch          u16     문자 수
 *   flags        u8      bit 0 fHighByte (1=UTF-16LE, 0=compressed)
 *                        bit 2 fExtSt
 *                        bit 3 fRichSt
 *   [cRun        u16]    rich text run 수 (fRichSt=1일 때만)
 *   [cbExtRst    u32]    확장 데이터 길이 (fExtSt=1일 때만)
 *   rgb          가변     문자 데이터 (compressed: cch바이트, uncompressed: 2*cch바이트)
 *   [richRuns    4*cRun] (fRichSt=1)
 *   [extRst      cbExtRst] (fExtSt=1)
 *
 * **CONTINUE 경계 처리**: 본 함수는 segments 정보를 받아 문자 데이터(rgb)가 경계를
 * 가로지르면 경계 직후 1바이트(새 flags)를 스킵하고 인코딩이 바뀌면 재해석한다.
 */
function parseString(
  buf: Buffer,
  offset: number,
  segments: number[],
  segCursor: { idx: number },
  readRuns: boolean,
): ParseStringResult | null {
  if (offset + 3 > buf.length) return null

  const cch = buf.readUInt16LE(offset)
  let flags = buf.readUInt8(offset + 2)
  let off = offset + 3

  let highByte = (flags & 0x01) !== 0
  const extSt = (flags & 0x04) !== 0
  const richSt = (flags & 0x08) !== 0

  let cRun = 0
  let cbExtRst = 0
  if (richSt) {
    if (off + 2 > buf.length) return null
    cRun = buf.readUInt16LE(off)
    off += 2
  }
  if (extSt) {
    if (off + 4 > buf.length) return null
    cbExtRst = buf.readUInt32LE(off)
    off += 4
  }

  // 문자 데이터 읽기 — CONTINUE 경계마다 새 flags 재해석
  // segments는 결합 버퍼 기준 경계 오프셋들. 첫 segment는 SST의 끝, 그 다음부터 CONTINUE 경계.
  // segCursor는 문자열 간 단조 전진 커서 — 매 문자열 선형 스캔(O(n×m)) 방지.
  const charBytes: Buffer[] = []
  let charsRead = 0

  while (charsRead < cch) {
    // 지나온 경계 스킵 (off는 단조 증가)
    while (segCursor.idx < segments.length && segments[segCursor.idx] < off) segCursor.idx++
    // rgb가 CONTINUE 경계 정각에서 시작하면 첫 바이트는 새 flags — 선소비
    // (미소비 시 flags가 문자로 흡수돼 이후 전체 문자열 인덱스가 밀림)
    if (segCursor.idx < segments.length && segments[segCursor.idx] === off) {
      if (off >= buf.length) return null
      flags = buf.readUInt8(off)
      highByte = (flags & 0x01) !== 0
      off += 1
      segCursor.idx++
    }
    const nextBoundary = segCursor.idx < segments.length ? segments[segCursor.idx] : buf.length

    const remainChars = cch - charsRead
    const bytesPerChar = highByte ? 2 : 1
    const bytesAvail = nextBoundary - off
    const charsInThisRun = Math.min(remainChars, Math.floor(bytesAvail / bytesPerChar))
    const bytesToRead = charsInThisRun * bytesPerChar

    if (bytesToRead > 0) {
      const slice = buf.subarray(off, off + bytesToRead)
      // highByte=0 (compressed) 처리: utf16le 통일을 위해 0x00 패딩 후 합칠 수도 있으나
      // 디코딩은 latin1로 따로 처리 후 string concat이 명확.
      charBytes.push(highByte ? slice : padToUtf16(slice))
      off += bytesToRead
      charsRead += charsInThisRun
    } else if (nextBoundary < buf.length) {
      // 경계 직전 잔여 바이트(기형 파일) — 경계로 건너뛰어 진행 보장
      off = nextBoundary
    } else {
      // 더 읽을 데이터가 없음 — 무한 루프 방지
      return null
    }
  }

  // 모든 charBytes는 utf16le로 통일된 상태 → 합쳐서 디코딩
  const text = decodeUtf16Le(Buffer.concat(charBytes))

  // rich runs: FormatRun = ich(2) + ifnt(2). 글자 뒤에 와서 CONTINUE 경계에 새 flags 바이트가 없다
  let runs: Array<[number, number]> | undefined
  if (richSt && readRuns && off + 4 * cRun <= buf.length) {
    const list: Array<[number, number]> = []
    for (let k = 0; k < cRun; k++) {
      const ich = buf.readUInt16LE(off + 4 * k)
      if (ich < cch) list.push([ich, buf.readUInt16LE(off + 4 * k + 2)])
    }
    // run 은 ich 오름차순이어야 한다: 어긋난 파일도 글자가 겹치거나 빠지지 않게 정렬
    if (list.length) runs = list.sort((a, b) => a[0] - b[0])
  }
  if (richSt) off += 4 * cRun
  // extRst 스킵
  if (extSt) off += cbExtRst

  // 안전장치: 경계 넘침 방지
  if (off > buf.length) off = buf.length

  return { text, consumed: off - offset, ...(runs ? { runs } : {}) }
}

/** compressed (1바이트/문자) → utf16le (2바이트/문자) 패딩. */
function padToUtf16(compressed: Buffer): Buffer {
  const out = Buffer.alloc(compressed.length * 2)
  for (let i = 0; i < compressed.length; i++) {
    out[i * 2] = compressed[i]
    out[i * 2 + 1] = 0
  }
  return out
}

/**
 * 레코드 배열에서 SST를 찾아 디코딩한다.
 * SST가 없으면 빈 배열 반환.
 */
export function decodeSST(records: BiffRecord[]): string[] {
  return decodeSSTRuns(records).strings
}

/**
 * SST 디코딩 + 첨자 run. scriptOf 는 FontIndex → 첨자 종류(Font.sss), 주지 않으면 첨자를 보지 않는다.
 * runs 는 첨자 run 이 든 문자열(isst)만 담는다. hiding 을 주면 안 보이는 글꼴의 조각이 든 문자열을 그 styles.runs 에 채운다
 */
export function decodeSSTRuns(records: BiffRecord[], scriptOf?: (ifnt: number) => ScriptKind | null, hiding?: XlsHiding): { strings: string[]; runs: Map<number, SstRun[]> } {
  const runs = new Map<number, SstRun[]>()
  const sstIndex = records.findIndex(r => r.opcode === OP_SST)
  if (sstIndex < 0) return { strings: [], runs }

  const { combined, segments } = combineWithContinue(records, sstIndex)
  if (combined.length < 8) return { strings: [], runs }

  // const cstTotal = combined.readUInt32LE(0)  // 참조 횟수 (사용 안 함)
  const cstUnique = combined.readUInt32LE(4)

  const strings: string[] = []
  let off = 8
  const segCursor = { idx: 0 } // 문자열 간 공유 단조 커서
  for (let i = 0; i < cstUnique && off < combined.length; i++) {
    const r = parseString(combined, off, segments, segCursor, !!scriptOf || !!hiding?.pieces)
    if (!r) break
    if (r.runs) {
      const scripts = scriptOf ? r.runs.map(([ich, ifnt]): SstRun => [ich, scriptOf(ifnt)]) : []
      if (scripts.some(([, kind]) => kind)) runs.set(strings.length, scripts)
      const pieces = hiding?.pieces && hiding.styles.runs.size < MAX_RICH_STRINGS ? hiding.pieces(r.text, r.runs) : undefined
      if (pieces) hiding!.styles.runs.set(strings.length, pieces)
    }
    strings.push(r.text)
    off += r.consumed
  }

  return { strings, runs }
}

// _ unused export silencer
void decodeCompressed
