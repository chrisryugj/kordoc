/** HWP 5.x 컨트롤 ID 정규화와 필드 컨트롤(하이퍼링크·누름틀·메모) 명령 해석 (body.ts 에서 나눔) */

import {
  TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_LIST_HEADER, TAG_MEMO_LIST, fileTimeText, extractText, type HwpRecord,
} from "./record.js"
import type { MemoNote } from "../types.js"
import type { Hwp5Ctx, ParsedCtrl } from "./body-state.js"

// ─── 컨트롤 ID (u32 LE 정규화) ───────────────────────
// HWP는 ctrl_id를 DWORD(LE)로 저장한다. "tbl "은 파일에 [0x20,0x6c,0x62,0x74](" lbt")로
// 기록되므로, readUInt32LE로 읽으면 BE 문자열 상수 0x74626c20과 일치한다 (rhwp tags.rs 방식).

/** 4바이트 ASCII 문자열 → u32 컨트롤 ID 상수 ("tbl " → 0x74626c20) */
function cid(s: string): number {
  return ((s.charCodeAt(0) << 24) | (s.charCodeAt(1) << 16) | (s.charCodeAt(2) << 8) | s.charCodeAt(3)) >>> 0
}

export const CTRL_TBL = cid("tbl ")    // 표
export const CTRL_GSO = cid("gso ")    // 그리기 개체 (그림/글상자)
export const CTRL_PIC = cid("$pic")    // 그리기 개체 첫 SHAPE_COMPONENT 의 그림 표지 (묶음은 "$con")
export const CTRL_EQED = cid("eqed")   // 수식
export const CTRL_HEAD = cid("head")   // 머리말
export const CTRL_FOOT = cid("foot")   // 꼬리말
export const CTRL_FN = cid("fn  ")     // 각주
export const CTRL_EN = cid("en  ")     // 미주
export const CTRL_ATNO = cid("atno")   // 자동 번호
export const CTRL_NWNO = cid("nwno")   // 새 번호
export const CTRL_PGNP = cid("pgnp")   // 쪽 번호 위치
export const CTRL_PGHD = cid("pghd")   // 감추기
export const CTRL_IDXM = cid("idxm")   // 찾아보기 표식
export const CTRL_BOKM = cid("bokm")   // 책갈피
export const CTRL_TCPS = cid("tcps")   // 글자 겹침
export const CTRL_TDUT = cid("tdut")   // 덧말
export const CTRL_TCMT = cid("tcmt")   // 숨은 설명
export const CTRL_SECD = cid("secd")   // 구역 정의
export const CTRL_COLD = cid("cold")   // 단 정의
export const CTRL_FORM = cid("form")   // 양식 개체
export const CTRL_OLE = cid("ole ")    // OLE 개체
const FIELD_HLK = cid("%hlk")   // 필드: 하이퍼링크
const FIELD_CLK = cid("%clk")   // 필드: 누름틀
const FIELD_UNK = cid("%unk")   // 필드: 그 밖(메모 "MEMO/…" 명령)
/**
 * HWPX run-spans 가 강조를 내지 않는 문단의 컨트롤 — run 자식이 되는 개체(표·그리기·수식·양식·OLE·글자 겹침·덧말)와 글을 담은 ctrl:
 * 찾아보기 표식·필드('%' 로 시작)는 열쇠·매개변수 글을 늘 담고, 각주·미주·머리말·꼬리말·숨은 설명은 안쪽 문단에 글이 있을 때만
 */
export const NO_SPAN_CTRLS = new Set([cid("tbl "), cid("gso "), cid("eqed"), cid("form"), cid("ole "), cid("tcps"), cid("tdut"), cid("idxm")])
export const TEXT_CTRLS = new Set([cid("fn  "), cid("en  "), cid("head"), cid("foot"), cid("tcmt")])

const KNOWN_CTRL_IDS = new Set([
  CTRL_TBL, CTRL_GSO, CTRL_EQED, CTRL_HEAD, CTRL_FOOT, CTRL_FN, CTRL_EN,
  CTRL_ATNO, CTRL_NWNO, CTRL_PGNP, CTRL_PGHD, CTRL_IDXM, CTRL_BOKM,
  CTRL_TCPS, CTRL_TDUT, CTRL_TCMT, CTRL_SECD, CTRL_COLD, CTRL_FORM, CTRL_OLE,
])

/** 필드 컨트롤 여부 (첫 바이트 '%') */
export function isFieldCtrlId(id: number): boolean {
  return (id >>> 24) === 0x25
}

/** 바이트 순서 뒤집기 — 비표준 작성기의 BE 저장 ctrl_id 방어 */
function swap32(id: number): number {
  return (((id & 0xff) << 24) | (((id >>> 8) & 0xff) << 16) | (((id >>> 16) & 0xff) << 8) | ((id >>> 24) & 0xff)) >>> 0
}

/** LE로 읽은 ctrl_id를 정규화 — 알려진 ID/필드가 아니고 스왑하면 일치할 때만 스왑 */
export function normalizeCtrlId(raw: number): number {
  if (KNOWN_CTRL_IDS.has(raw) || isFieldCtrlId(raw)) return raw
  const sw = swap32(raw)
  if (KNOWN_CTRL_IDS.has(sw) || isFieldCtrlId(sw)) return sw
  return raw
}

/**
 * 메모 글 — 구역 마지막 문단 밑의 메모 목록(MEMO_LIST 번호 → 크기 없는 LIST_HEADER → 문단들)에서 번호로 찾아 채운다 (#180,
 * HWP→HWPX 변환기 sectionXml 과 같은 읽기)
 */
export function fillMemoTexts(records: HwpRecord[], memos: MemoNote[], ctx: Hwp5Ctx): void {
  const texts = new Map<number, string>()
  for (let i = 0; i < records.length; i++) {
    if (records[i].tagId !== TAG_MEMO_LIST || records[i].data.length < 4) continue
    const num = records[i].data.readUInt32LE(0), level = records[i].level
    let k = i + 1
    if (records[k]?.tagId !== TAG_LIST_HEADER || records[k].level !== level) continue
    // 메모 문단마다 PARA_TEXT 글만 (문단 머리 번호를 풀지 않는다: 본문 번호 카운터를 건드리지 않게)
    const paras: string[] = []
    for (k++; k < records.length && records[k].level >= level && records[k].tagId !== TAG_MEMO_LIST; k++) {
      if (records[k].tagId !== TAG_PARA_HEADER || records[k].level !== level) continue
      let t = ""
      for (let e = k + 1; e < records.length && records[e].level > level; e++) if (records[e].tagId === TAG_PARA_TEXT) t += extractText(records[e].data)
      t = t.replace(/[\u0000-\u0008\u000b-\u001f]/g, "").replace(/[ \t]+/g, " ").trim()
      if (t) paras.push(t)
    }
    texts.set(num, paras.join("\n"))
  }
  for (const m of memos) if (m.number !== undefined && texts.has(m.number)) m.text = texts.get(m.number)!
}

/** WCHAR 1글자 읽기 (0이면 빈 문자열) */
export function wcharAt(data: Buffer, offset: number): string {
  const code = data.readUInt16LE(offset)
  return code > 0 ? String.fromCharCode(code) : ""
}

/** 필드 컨트롤(%hlk/%clk 등) — command 파싱 (rhwp parse_field_control, 표 154) */
export function applyFieldEffect(ctrl: ParsedCtrl): void {
  if (ctrl.id === FIELD_HLK) {
    const command = parseFieldCommand(ctrl.data)
    if (command) {
      const url = hyperlinkUrlFromCommand(command)
      if (url) ctrl.href = url
    }
  } else if (ctrl.id === FIELD_CLK) {
    // 누름틀 — 속성 bit 15(내용 수정됨)가 꺼진 미기입 필드는 한컴이 안내문(command Direction)을 본문 run 으로
    // 저장해 두고 화면에만 흐리게 그린다(인쇄·PDF 에 없음). 같은 글이면 값이 아니므로 parseParagraph 가 지운다
    // (rhwp clear_initial_field_texts 와 같은 이중 조건 — 수정됨 비트 + 안내문 일치)
    const guide = unfilledClickHereGuide(ctrl.data)
    if (guide) ctrl.guide = guide
  } else if (ctrl.id === FIELD_UNK) {
    const command = parseFieldCommand(ctrl.data)
    if (command?.startsWith("MEMO/")) {
      const [, , num = "", low = "0", high = "0", author = ""] = command.split("/")
      const memo: NonNullable<ParsedCtrl["memo"]> = {}
      if (/^\d+$/.test(num)) memo.number = Number(num)
      if (author) memo.author = author
      if (Number(low) || Number(high)) memo.createdAt = fileTimeText(Number(low) >>> 0, Number(high) >>> 0)
      ctrl.memo = memo
    }
  }
  // 그 밖의 필드: anchor 텍스트는 PARA_TEXT에 있으므로 그대로 보존됨
}

/** 미기입 누름틀(%clk, 속성 bit 15 = 0)이면 그 안내문, 아니면 undefined — patch 소스맵도 이 규칙으로 안내문을 뺀다 */
export function unfilledClickHereGuide(ctrlData: Buffer): string | undefined {
  if (ctrlData.length < 8 || normalizeCtrlId(ctrlData.readUInt32LE(0)) !== FIELD_CLK || ctrlData.readUInt32LE(4) & (1 << 15)) return undefined
  const command = parseFieldCommand(ctrlData)
  return command ? clickHereGuide(command) : undefined
}

/** 누름틀 값 자리 글이 안내문 그대로인가 (끝 공백 차이는 같다고 본다) */
export function isClickHereGuideText(text: string, guide: string): boolean {
  return text === guide || text.trimEnd() === guide
}

/** 누름틀 command 의 안내문 — `Direction:wstring:<N>:` 뒤 N자 (UTF-16) */
function clickHereGuide(command: string): string | undefined {
  const m = /Direction:wstring:(\d+):/.exec(command)
  if (!m) return undefined
  const start = m.index + m[0].length
  return command.slice(start, start + Number(m[1])) || undefined
}

/** 필드 CTRL_HEADER 데이터에서 command 추출 — ctrl_id(4) + 속성(4) + 기타(1) + len(u16) + UTF-16LE */
function parseFieldCommand(data: Buffer): string | null {
  if (data.length < 11) return null
  const cmdLen = data.readUInt16LE(9)
  if (cmdLen === 0) return null
  const start = 11
  const end = start + cmdLen * 2
  if (end > data.length) return null
  return data.subarray(start, end).toString("utf16le").replace(/\0+$/, "")
}

/** %hlk command에서 URL 추출 — 첫 ';' 구분 토큰 ('\;' 이스케이프 존중). mailto/책갈피(#) 포함 */
function hyperlinkUrlFromCommand(command: string): string | null {
  let url = ""
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (c === "\\" && i + 1 < command.length) {
      url += command[i + 1]
      i++
      continue
    }
    if (c === ";") break
    url += c
  }
  url = url.trim()
  return url.length > 0 && url.length < 2000 ? url : null
}
