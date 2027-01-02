/**
 * 왕복 채널 run-span 판독 (section-walker.ts에서 분리) — 인라인 강조 span·인용 paraPr·gongmun
 * 들여쓰기 depth 역산. 자사 생성 파일(content.hpf kordoc-layout) + 외래 실속성 볼드/이탤릭.
 */

import type { IRSpan } from "../types.js"
import { extractTextFromNode, type WalkCtx } from "./parser-shared.js"
import { escapeLiteralDollar } from "../table/builder.js"
import { escapeLiteralTags } from "../script-tags.js"
import { wrapScript, tidyScriptTags } from "../script-tags.js"
import { escapeLinkLabel } from "../utils.js"
import { clickHereGuide, extractHyperlinkHref } from "./section-nodes.js"

/** kordoc 생성 default 레이아웃의 인라인 코드 charPr id (gen-ids CHAR_CODE와 동기) */
const KORDOC_CHAR_CODE = "4"
/** kordoc 생성 default 레이아웃의 인용문 paraPr id (gen-ids PARA_QUOTE와 동기) */
export const KORDOC_PARA_QUOTE = "6"

/**
 * run-span 채널 모드 (v4.0.5 확장) — kordoc: 자사 default 레이아웃(고정 id 규약 전부),
 * gongmun: 자사 공문서 레이아웃(기본 charPr 0~10 블록은 default와 동일 — id4 code 유효.
 * 단 구조 볼드(report 1단계 □ 전체 CHAR_BOLD 등)가 있어 혼합 가드 필수),
 * foreign: 메타 없는 외래 한컴 문서(실속성 볼드/이탤릭만 — id 규약 없음).
 * 미지의 자사 레이아웃 값은 null — 채널 꺼짐 (id 재배치 오검출 가드).
 */
export type SpanMode = "kordoc" | "gongmun" | "foreign"

export function spanModeOf(layout: string | null | undefined): SpanMode | null {
  if (layout === "default") return "kordoc"
  if (layout === "gongmun") return "gongmun"
  if (!layout) return "foreign"
  return null
}

/**
 * 문단 직계 run들의 인라인 강조 span 추출. 볼드/이탤릭은 charPr id가
 * 아니라 styleMap 실속성(<hh:bold/> 등)으로 읽고, 코드만 고정 id로 식별한다(자사 한정).
 * 개체(표·이미지·수식 등)나 run 외 요소가 섞인 문단, 서식 span이 하나도 없는 문단은
 * null — 평문 경로 유지 (마커 재방출 이득이 없으면 켜지 않는다).
 * requireMixed: 무서식 span과 서식 span이 공존할 때만 인정 — 전체가 서식인 문단은
 * 구조적 서식(gongmun 1단계 볼드, 표 헤더행 볼드 등)일 개연성이 높아 마커를 억제한다.
 */
/** ctrl 의 자식이 필드 머리·끝뿐인가 — 덜 채운 누름틀(안내문)은 아니다: 안내문은 평문 경로가 인쇄 안 되는 글로 따로 다룬다 */
function fieldMarksOnly(ctrl: Element): boolean {
  const kids = ctrl.childNodes
  let any = false
  for (let i = 0; i < (kids?.length ?? 0); i++) {
    const k = kids![i] as Element
    if (k.nodeType !== 1) continue
    const tag = (k.tagName || k.localName || "").replace(/^[^:]+:/, "")
    if (tag !== "fieldBegin" && tag !== "fieldEnd") return false
    if (tag === "fieldBegin" && clickHereGuide(k) !== undefined) return false
    any = true
  }
  return any
}

/** hp:t 안에서 글을 내지 않는 표지: 형광펜 시작·끝, 차례에 넣을 제목 표시, 줄이 나뉠 때만 보이는 붙임표 */
const TEXTLESS_MARKS = new Set(["markpenBegin", "markpenEnd", "titleMark", "hypen", "hyphen", "insertBegin", "insertEnd"])

/** 링크 필드가 걸친 조각 범위 [from, to). 이 문단에서 끝나지 않은 필드는 to 가 0 이다 */
interface LinkRange { href: string; from: number; to: number }

/**
 * 링크 글의 조각들을 링크 표기 "[글](주소)" 한 조각으로 바꾼다. 고르는 규칙(뒤에서부터, 겹치면 건너뜀, 빈 글·줄바꿈 든 글 제외)은 문단 글을
 * 만드는 paragraph-info 와 같다. 글 전체에 걸린 굵게·기울임·취소선만 남긴다. 밑줄은 링크의 기본 모양이라 뺀다(PDF mergeLinkRuns 와 같다)
 */
function withLinks(spans: IRSpan[], links: LinkRange[]): IRSpan[] {
  const parts: IRSpan[][] = []
  let from = spans.length
  for (const l of links.sort((a, b) => b.from - a.from)) {
    const label = l.to > from ? [] : spans.slice(l.from, l.to), text = label.map(s => s.text).join("")
    if (!text.trim() || text.includes("\n")) continue
    const link: IRSpan = { text: `[${escapeLinkLabel(text)}](${l.href})` }
    for (const k of ["bold", "italic", "strike"] as const) if (label.every(s => s[k] || !s.text.trim())) link[k] = true
    parts.push(spans.slice(l.to, from), [link])
    from = l.from
  }
  return parts.length ? [...spans.slice(0, from), ...parts.reverse().flat()] : spans
}

/** deleted 는 문단이 시작할 때의 변경 추적 삭제 깊이. 지운 글은 평문 경로처럼 뺀다 */
export function extractRunSpans(para: Element, ctx: WalkCtx, mode: SpanMode, requireMixed: boolean, deleted = 0): IRSpan[] | null {
  const styleMap = ctx.styleMap
  if (!styleMap) return null
  /** 글 없는 표지인가. 변경 추적 삭제 표지면 깊이를 옮긴다. 종전엔 표지가 하나라도 있으면 그 문단의 강조를 모두 버렸다 */
  const passMark = (tag: string, el: Element): boolean => {
    if (tag === "deleteBegin") { if (!ctx.shared.track.orphanBegins?.has(el)) deleted++ }
    else if (tag === "deleteEnd") deleted = Math.max(0, deleted - 1)
    else return TEXTLESS_MARKS.has(tag) && !el.firstChild
    return true
  }
  let spans: IRSpan[] = []
  const links: LinkRange[] = [], openFields: Array<{ id: string | null; link?: LinkRange }> = []
  const kids = para.childNodes
  if (!kids) return null
  for (let i = 0; i < kids.length; i++) {
    const child = kids[i] as Element
    if (child.nodeType !== 1) continue
    const tag = (child.tagName || child.localName || "").replace(/^[^:]+:/, "")
    if (tag === "linesegarray") continue // 조판 캐시 — 텍스트 무관
    if (tag !== "run" && tag !== "r") return null
    const prId = child.getAttribute("charPrIDRef") ?? ""
    const cp = styleMap.charProperties.get(prId)
    let text = ""
    /** 지금까지 읽은 이 run 의 글을 조각으로 넣는다 */
    const flush = (): void => {
      if (!text) return
      const span: IRSpan = { text }
      if (mode !== "foreign" && prId === KORDOC_CHAR_CODE) span.code = true
      else {
        if (cp?.script) span.text = wrapScript(text, cp.script) // 첨자: 평문 경로(section-walker)와 같은 태그
        if (cp?.bold) span.bold = true
        if (cp?.italic) span.italic = true
        if (cp?.strike) span.strike = true
        if (cp?.underline) span.underline = true
      }
      spans.push(span)
      text = ""
    }
    const rkids = child.childNodes
    for (let j = 0; j < (rkids?.length ?? 0); j++) {
      const rc = rkids![j] as Element
      if (rc.nodeType !== 1) continue
      const rtag = (rc.tagName || rc.localName || "").replace(/^[^:]+:/, "")
      if (rtag === "t") {
        const tkids = rc.childNodes
        for (let k = 0; k < (tkids?.length ?? 0); k++) {
          const tk = tkids![k]
          if (tk.nodeType === 3 || tk.nodeType === 4) { if (!deleted) text += escapeLiteralTags(escapeLiteralDollar(tk.textContent || "")) } // 평문 경로와 같은 IR 규약
          else if (tk.nodeType === 1) {
            // 탭·빈칸 컨트롤은 공백(평문 경로와 같은 모델 — 항목부호 뒤 탭 run 이 강조 복원을 막지 않게), 강제 줄바꿈은 "\n"
            // (종전엔 줄바꿈이 하나라도 있으면 그 문단의 강조를 모두 버렸다), 나머지는 평문 경로
            const ttag = ((tk as Element).tagName || (tk as Element).localName || "").replace(/^[^:]+:/, "")
            if (passMark(ttag, tk as Element) || deleted) continue
            if (ttag === "tab" || ttag === "fwSpace" || ttag === "hwSpace" || ttag === "nbSpace") text += " "
            else if (ttag === "lineBreak" || (ttag === "br" && ((tk as Element).getAttribute("type") || "line") === "line")) text += "\n"
            else return null
          }
        }
      } else if (rtag === "secPr" || rtag === "colPr") {
        // 첫 run이 나르는 섹션 속성 — 텍스트 무관
      } else if (rtag === "ctrl") {
        // 필드 머리·끝(누름틀·하이퍼링크 등)은 매개변수만 담는다 — 보이는 글은 run 의 hp:t 에 있다(보도자료 본문 누름틀)
        if (!deleted && !fieldMarksOnly(rc) && extractTextFromNode(rc)) return null
        for (let k = 0; k < (rc.childNodes?.length ?? 0); k++) {
          const mark = rc.childNodes[k] as Element
          if (mark.nodeType !== 1) continue
          const mtag = (mark.tagName || mark.localName || "").replace(/^[^:]+:/, "")
          if (mtag === "fieldBegin") {
            flush()
            const href = extractHyperlinkHref(mark), link = href ? { href, from: spans.length, to: 0 } : undefined
            if (link) links.push(link)
            openFields.push({ id: mark.getAttribute("id"), link })
          } else if (mtag === "fieldEnd") {
            flush()
            // 짝짓기는 paragraph-info onFieldEnd 와 같다: beginIDRef 의 필드, 없으면 마지막에 연 필드
            const ref = mark.getAttribute("beginIDRef")
            let at = openFields.length - 1
            if (ref) for (let f = at; f >= 0; f--) if (openFields[f].id === ref) { at = f; break }
            const [open] = openFields.splice(at, 1)
            if (open?.link) open.link.to = spans.length
          } else passMark(mtag, mark)
        }
      } else if (!passMark(rtag, rc) && !deleted) {
        return null // 표·이미지·수식 등 개체 동반 문단
      }
    }
    flush()
  }
  spans = withLinks(spans, links)
  if (!spans.some(s => s.bold || s.italic || s.strike || s.underline || s.code)) return null
  // 인접 동일 서식 span 병합 — 한컴은 편집 이력 경계에서 같은 서식 run을 임의 분할
  // 하므로(외래 문서) 그대로 두면 run마다 마커 쌍이 생긴다('**안****녕**' 오염)
  const merged: IRSpan[] = []
  for (const s of spans) {
    const last = merged[merged.length - 1]
    if (last && !!last.bold === !!s.bold && !!last.italic === !!s.italic && !!last.strike === !!s.strike && !!last.underline === !!s.underline && !!last.code === !!s.code) {
      last.text += s.text
    } else {
      merged.push(s)
    }
  }
  // requireMixed(구조적 서식 억제)는 bold/italic 에만 적용 — 취소선·밑줄은 전체 문단이
  // 통째로 그어진 경우(법령 개정문 삭제 조문·개정 표시)가 정상 패턴이라 억제하지 않는다
  if (requireMixed && !merged.some((s) => s.strike || s.underline) && !merged.some((s) => !(s.bold || s.italic || s.code) && !/^\s*\n\s*$/.test(s.text))) return null // 굵은 줄 사이의 줄바꿈뿐인 run 은 보통 글이 아니다
  for (const s of merged) s.text = tidyScriptTags(s.text)
  return merged
}

/**
 * gongmun levelIndent 역산 (v4.0.5) — left = depth × 본문크기(standard/report) 또는
 * 개조식 반계단(1.0/1.5/2.0, 이후 +0.5/단계) × 본문크기 HWPUNIT. 단위는 문단 첫 run의
 * charPr 글자크기(pt×100 = HWPUNIT)로 도출 — 생성기 levelIndent가 bodyHeight를 쓰는
 * 것의 미러. 부호 시퀀스상 md 충돌 부호('-'·'*'·'N)')는 전부 법정 2단계에서만 나오므로
 * 역산 결과는 사실상 2 — 그래도 파일 자체가 정본이 되게 지문으로 산출한다.
 */
export function gongmunDepthFromIndent(para: Element, left: number, ctx: WalkCtx): number | null {
  const styleMap = ctx.styleMap
  if (!styleMap) return null
  let unit = 0
  const kids = para.childNodes
  for (let i = 0; i < (kids?.length ?? 0); i++) {
    const child = kids[i] as Element
    if (child.nodeType !== 1) continue
    const tag = (child.tagName || child.localName || "").replace(/^[^:]+:/, "")
    if (tag !== "run" && tag !== "r") continue
    const size = styleMap.charProperties.get(child.getAttribute("charPrIDRef") ?? "")?.fontSize
    if (size) unit = size * 100
    break
  }
  if (!unit) return null
  const r = left / unit
  const nearInt = Math.round(r)
  // 정수배 = standard/report(depth=r), x.5 계단 = 개조식(depth = 2r-1: 1.5→2, 2.5→4)
  const depth = Math.abs(r - nearInt) < 0.2 ? nearInt : Math.round(2 * r - 1)
  return depth >= 1 && depth < 8 ? depth : null
}
