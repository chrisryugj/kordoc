/**
 * HWPX 문단 하나의 글 읽기 (section-walker.ts 에서 나눔): run·탭·줄 나눔·하이퍼링크·누름틀·메모·각주·머리말·수식·덧말·변경 추적.
 * 각주와 머리말 안의 문단·표는 섹션 워커가 읽는다. 그 함수를 인자로 받아 워커를 다시 import 하지 않는다.
 */

import { collectImageRefs, DELETABLE_OBJECT_TAGS, inIndependentDeletionStory } from "./section-shape.js"
import { escapeLinkLabel, sanitizeHref } from "../utils.js"
import { escapeLiteralTags, wrapScript, tidyScriptTags } from "../script-tags.js"
import { escapeLiteralDollar } from "../table/builder.js"
import type { IRBlock, IRSpan, InlineStyle, MemoNote } from "../types.js"
import { hwpEquationToLatex } from "../hwp5/equation.js"
import { mathSpan } from "../math-span.js"
import { extractTextFromNode, findChildByLocalName, MAX_XML_DEPTH, type WalkCtx, warnDepthCut } from "./parser-shared.js"
import { hasPageAutoNum, isInlineTbl, formButtonText, formFieldText, PH_OPEN, PH_CLOSE, clickHereGuide, extractHyperlinkHref, isInDeletedRange, runHasOnlyText, runTextIsFlat, stripPlaceholderMarks, memoOf, hiddenCommentText } from "./section-nodes.js"
import type { HwpxStyleMap } from "./styles.js"
import { takeTocLeaders, TOC_LEADER } from "../toc-entry.js"
import { noteAttrsOf, noteAutoNumOf, noteRefMark } from "./notes.js"
import { composeText } from "../shared/pua.js"
import type { ParagraphInfo, SubListContent } from "./section-results.js"
import { hwpxSwitchBranch } from "./chart-switch.js"
import { faintPieces, noteFaint, type FaintRun } from "./invisible.js"

/** 각주·머리말 안의 문단과 표를 읽는 함수 (section-walker 의 collectSubListContent) */
type ReadSubList = (el: Node, ctx: WalkCtx, depth?: number, sep?: string) => SubListContent

export function readParagraphInfo(para: Element, readSubList: ReadSubList, styleMap?: HwpxStyleMap, ctx?: WalkCtx): ParagraphInfo {
  let text = ""
  let href: string | undefined
  let footnote: string | undefined
  let noteBlocks: IRBlock[] | undefined
  let noteHasTable = false
  let charPrId: string | undefined

  // 하이퍼링크 필드 범위 — fieldBegin/fieldEnd의 텍스트 오프셋을 추적해 필드 extent만
  // 인라인 [anchor](url)로 방출 (HWP5 fieldRanges와 동일 모델). extent를 못 닫으면
  // (문단 경계 걸침 등) 기존 문단 전체 href로 폴백.
  const linkRanges: Array<{ url: string; start: number; end?: number }> = []
  type MemoDraft = Pick<MemoNote, "text" | "author" | "createdAt" | "number">
  const openFields: Array<{ id: string | null; rangeIdx?: number; guide?: string; start?: number; memo?: MemoDraft }> = []
  const memos: Array<MemoDraft & { raw: string }> = []
  const onFieldBegin = (el: Element) => {
    const id = el.getAttribute("id")
    const url = extractHyperlinkHref(el)
    if (url) {
      linkRanges.push({ url, start: text.length })
      openFields.push({ id, rangeIdx: linkRanges.length - 1 })
      if (!href) href = url
    } else if (ctx && (el.getAttribute("type") || "").toUpperCase() === "MEMO") {
      // 메모 — 같은 문단을 두 번 읽어도 한 번만 (#180)
      const memo = ctx.shared.memos.seen.has(el) ? undefined : memoOf(el, p => readParagraphInfo(p, readSubList, ctx.styleMap, ctx).text)
      ctx.shared.memos.seen.add(el)
      openFields.push(memo ? { id, memo, start: text.length } : { id })
    } else {
      const guide = clickHereGuide(el)
      openFields.push(guide ? { id, guide, start: text.length } : { id })
    }
  }
  const onFieldEnd = (el: Element) => {
    // fieldEnd 는 beginIDRef 로 제 fieldBegin 과 짝짓는다. 범위가 엇갈린 필드(앞 필드보다 먼저 끝나는 뒤 필드)를 마지막에 연 필드와
    // 짝지으면 두 필드의 붙은 글이 서로 바뀐다. 짝이 열려 있지 않으면(참조 없음·맞는 id 없음) 종전처럼 마지막에 연 필드
    const ref = el.getAttribute("beginIDRef")
    let at = openFields.length - 1
    if (ref) for (let i = openFields.length - 1; i >= 0; i--) if (openFields[i].id === ref) { at = i; break }
    const open = at >= 0 ? openFields.splice(at, 1)[0] : undefined
    if (open?.memo && open.start !== undefined) memos.push({ ...open.memo, raw: text.slice(open.start) })
    if (open?.rangeIdx !== undefined) linkRanges[open.rangeIdx].end = text.length
    // 미기입 누름틀: 값 자리 글이 안내문 그대로면 표지로 감싼다 (글은 IR 에 남고 마크다운에서만 빠진다)
    if (open?.guide !== undefined && open.start !== undefined) {
      const value = text.slice(open.start).replace(/\\([$<])/g, "$1")
      if (value && (value === open.guide || value.trimEnd() === open.guide)) {
        text = text.slice(0, open.start) + PH_OPEN + text.slice(open.start) + PH_CLOSE
      }
    }
  }

  // 문단의 스타일 참조 → charPr로 간접 조회
  // HWPX <p>에는 paraPrIDRef/styleIDRef가 있고, charPrIDRef는 <r> 요소에 있음
  // 여기서는 일단 null — <r> 요소에서 charPrIDRef를 가져옴

  // 각주/미주 — 개체 자리에 본문 참조 부호(한컴 실렌더 "액체1)와"), 주석 본문은 문단 모델로
  // (수식 LaTeX·필드 매개변수 제외·표 구분, HWP5 applyNoteEffect 와 같은 표기 — notes.ts)
  const addNote = (noteEl: Element, tag: string) => {
    if (isInDeletedRange(ctx)) return
    const endnote = tag === "endNote" || tag === "en"
    text += noteRefMark(noteAttrsOf(noteEl), endnote ? ctx?.noteFormats?.endnote : ctx?.noteFormats?.footnote)
    const sub = ctx ? readSubList(noteEl, ctx, 0, " ") : undefined
    const noteText = sub ? sub.text : extractTextFromNode(noteEl)
    if (noteText) footnote = (footnote ? footnote + "; " : "") + noteText
    // 주석 안 표 — 평탄화 글엔 " / " 로 섞여 원문 "/" 와 칸 구분을 가를 수 없다. 구조 블록도 남긴다 (#149)
    if (sub) {
      for (const b of sub.blocks) (noteBlocks ??= []).push(b)
      if (sub.hasStructure) noteHasTable = true
    }
  }

  /** <hp:ctrl> 자식 선별 순회 — 머리말/꼬리말/각주/미주/하이퍼링크/변경추적 (v3.0) */
  const handleCtrl = (ctrlEl: Element) => {
    const kids = ctrlEl.childNodes
    if (!kids) return
    for (let j = 0; j < kids.length; j++) {
      const k = kids[j] as Element
      if (k.nodeType !== 1) continue
      const ktag = (k.tagName || k.localName || "").replace(/^[^:]+:/, "")
      if (isInDeletedRange(ctx) && DELETABLE_OBJECT_TAGS.has(ktag)) {
        ctx!.shared.track.deletedObjects.add(k)
        collectImageRefs(k, ctx!.shared.track.deletedImageRefs)
        continue
      }
      switch (ktag) {
        // 머리말/꼬리말 — 문서당 1회 수집, 본문 앞/뒤 배치
        // 페이지 번호 크롬(autoNum PAGE + 문자 없는 잔여 텍스트, 예: "- 1 -")은 본문 정보가
        // 아니므로 방출하지 않는다
        case "header": case "footer": {
          // 변경 추적으로 지운 머리말·꼬리말은 내지 않는다 — 안쪽 글은 독립 이야기(inIndependentDeletionStory)라 바깥 삭제 깊이를 0 으로 두어 되살아났다
          if (!ctx || isInDeletedRange(ctx)) break
          const t = inIndependentDeletionStory(ctx.shared.track, () => readSubList(k, ctx).text)
          if (t && hasPageAutoNum(k) && !/\p{L}/u.test(t)) break
          if (t) {
            const bucket = ktag === "header" ? ctx.shared.pageText.headers : ctx.shared.pageText.footers
            if (!bucket.includes(t)) bucket.push(t)
          }
          break
        }

        // 각주/미주 — 개체 자리에 참조 부호, 본문은 해당 문단의 footnote로 인라인 보존
        case "footNote": case "endNote": addNote(k, ktag); break

        // 하이퍼링크 — fieldBegin type=HYPERLINK의 Path 파라미터 (extent 오프셋 추적)
        case "fieldBegin": onFieldBegin(k); break
        case "fieldEnd": onFieldEnd(k); break

        // 변경추적 — 삭제 구간(deleteBegin~End)의 텍스트는 출력 제외 (최종본 상태 재현)
        case "deleteBegin":
          if (ctx && !ctx.shared.track.orphanBegins?.has(k)) ctx.shared.track.deleteDepth++
          break
        case "deleteEnd":
          if (ctx && ctx.shared.track.deleteDepth > 0) ctx.shared.track.deleteDepth--
          break
        case "insertBegin": case "insertEnd": break  // 삽입분은 최종본에 포함

        // 숨은 설명 — 본문 혼입 차단
        case "hiddenComment": {
          if (!isInDeletedRange(ctx)) ctx?.shared.hiddenComments?.set(k, hiddenCommentText(k))
          if (ctx?.warnings && extractTextFromNode(k)) {
            ctx.warnings.push({ page: ctx.page, message: "숨은 설명 텍스트 제외: hiddenComment", code: "HIDDEN_TEXT_FILTERED" })
          }
          break
        }

        // 자동번호 — 주석 머리 번호("1)"·"문1）")·캡션 번호("<그림 1>")만 그린다. 쪽번호 등은 종전대로 미방출
        case "autoNum":
          if (!isInDeletedRange(ctx)) text += noteAutoNumOf(k)
          break

        // 콘텐츠 없는 제어 요소 — 스킵
        case "bookmark": case "pageNum": case "pageNumCtrl": case "pageHiding":
        case "newNum": case "indexmark": case "colPr":
          break

        // 캡션 — walkParagraphChildren의 caption 분기가 보존하므로 손실 경고 대상 아님
        case "caption":
          break

        // 미지원 요소 — 텍스트를 가졌으면 무음 손실 대신 경고
        default: {
          if (ctx?.warnings && extractTextFromNode(k)) {
            ctx.warnings.push({ page: ctx.page, message: `미지원 제어 요소의 텍스트 손실: ${ktag}`, code: "UNSUPPORTED_ELEMENT" })
          }
        }
      }
    }
  }

  const faint: FaintRun[] = [] // 보이지 않는 글 후보(흰 글자·3pt 미만) 실행이 더한 자리
  const walk = (node: Node, depth: number = 0) => {
    if (depth > MAX_XML_DEPTH) return warnDepthCut(node, ctx)
    const children = node.childNodes
    if (!children) return
    for (let i = 0; i < children.length; i++) {
      const child = children[i] as Element
      // CDATA(4)도 텍스트 — 빠뜨리면 CDATA로 저장된 문단이 통째로 사라진다 (shared/xml.ts isTextNode 참조)
      if (child.nodeType === 3 || child.nodeType === 4) {
        const t = child.textContent || ""
        // 글자는 hp:t 안에만 있다 — 들여 써 저장한 XML(다른 제작기)의 hp:run 사이 줄바꿈·들여쓰기 공백은 글이 아니다
        // (issue2019 별지 서식: 낱말마다 run 을 갈라 줄바꿈 공백이 낱말 사이 빈 줄로 나왔다)
        if (child.nodeType === 3 && !/\S/.test(t) && ((node as Element).localName ?? "").replace(/^[^:]+:/, "") !== "t") continue
        if (isInDeletedRange(ctx)) {
          if (t && ctx && !ctx.shared.track.warned) {
            ctx.shared.track.warned = true
            ctx.warnings?.push({ page: ctx.page, message: "변경추적 삭제 텍스트 출력 제외", code: "HIDDEN_TEXT_FILTERED" })
          }
        } else {
          // \x1E는 인라인 표 경계 마커로 예약(원문 혼입 방지, #49/#50). \x1C·\x1D(누름틀 안내문 표지)·\x1F(채움 탭 표지)도
          // 내부 표지라 원문 글자는 뺀다(보이지 않는 제어 글자). 종전엔 원문 \x1C…\x1D 사이 글이 안내문으로 읽혀 빠졌다.
          // 리터럴 $ 는 \$ — $…$ 는 아래 수식 스팬 전용 (escapeLiteralDollar), 태그 모양 글자 "<sub>" 는 \<sub> (escapeLiteralTags, #122)
          text += escapeLiteralTags(escapeLiteralDollar(t.replace(/[\x1C-\x1F]/g, "")))
        }
        continue
      }
      if (child.nodeType !== 1) continue

      const tag = (child.tagName || child.localName || "").replace(/^[^:]+:/, "")
      // 현재 위치의 삭제 상태를 기록한다 — 구조 pass 시점에는 deleteEnd를 이미 지난다.
      if (isInDeletedRange(ctx) && DELETABLE_OBJECT_TAGS.has(tag)) {
        ctx!.shared.track.deletedObjects.add(child)
        collectImageRefs(child, ctx!.shared.track.deletedImageRefs)
        continue
      }
      // 지운 구간의 탭·줄 나눔·빈칸 요소도 글자다: 최종본에 내지 않는다(HWP 5.x 지운 구간의 탭·줄 나눔·묶음 빈칸과 같다).
      // 종전엔 hp:t 글만 숨겨 "앞글<지움>삭제<hp:tab/>글</지움>뒷글" 이 "앞글 뒷글"(줄 나눔이면 "앞글\n뒷글")이 됐다
      if (/^(?:tab|br|lineBreak|fwSpace|hwSpace|nbSpace)$/.test(tag) && isInDeletedRange(ctx)) continue
      switch (tag) {
        case "t": walk(child, depth + 1); break  // 자식 순회 (tab 등 하위 요소 처리)
        // 탭 — 채움(leader≠0, 목차 점선) 탭도 보통 탭. 채움선은 글이 아니라 내지 않고 뒤 글은 남긴다(PDF tab-leaders 가
        // 점 채움을 탭 하나로 바꾸고 쪽 번호를 남기는 것과 같다). 종전엔 채움 탭 뒤를 쪽 번호로 보고 잘라, 목차 쪽 번호만이 아니라
        // 일정표 "사용자 의견조사 ····· '26년 8~9월"(gate-fill 36646162)의 일정, 줄바꿈 뒤 다음 목차 항목
        // "<참고2> 직종별사업체노동력조사 개요"(rhwp issue6044)까지 사라졌다
        // (채움 탭은 목차 항목 판정까지 TOC_LEADER 표지로 들고 가다 보통 탭으로 바꾼다 — toc-entry.ts)
        case "tab": text += /^(?:|0|NONE)$/i.test(child.getAttribute("leader") ?? "") ? "\t" : TOC_LEADER; break
        case "br":
          if ((child.getAttribute("type") || "line") === "line") text += "\n"
          break
        case "lineBreak": text += "\n"; break // 강제 줄바꿈 — ref 추출기·소스맵 스캐너와 동일 모델
        // 고정폭·묶음 빈칸 — 묶음 빈칸(nbSpace)을 빠뜨리면 "2026.<nbSpace/>9." 가 "2026.9." 로 붙는다
        case "fwSpace": case "hwSpace": case "nbSpace": text += " "; break
        // 테이블 자체는 walkSection에서 처리 — 글자취급(inline) 표만 경계 마커를 남겨
        // 표 앞뒤 텍스트를 문서 순서대로 분할 방출할 수 있게 한다 (#49/#50).
        // float·페이지 앵커 표는 텍스트 흐름 불참(reflow 모델 정합) — 종전대로 텍스트 뒤 방출
        case "tbl":
          if (isInlineTbl(child)) text += "\x1E"
          break

        // 글자 겹치기 — 겹친 글은 composeText 속성에 있어 종전엔 통째로 빠졌다(법령 서식 원 번호 ⑯·⑰, 시험지 네모 번호 10)
        case "compose":
          if (!isInDeletedRange(ctx)) text += escapeLiteralTags(escapeLiteralDollar(composeText(child.getAttribute("composeText") ?? "", (child.getAttribute("circleType") ?? "CHAR") !== "CHAR")))
          break

        // 양식 선택 상자·라디오 단추 — 한컴이 그리는 상자 기호와 캡션 글 (종전엔 통째로 빠졌다: form-002 "원천기술형"·서울 결재 "부분공개")
        // 지운 구간의 양식 단추·수식은 글처럼 내지 않는다 (최종본). 캡션의 리터럴 $·태그 모양 글자는 본문 글과 같은 표지로(수식·첨자가 되지 않게)
        case "checkBtn": case "radioBtn": if (!isInDeletedRange(ctx)) text += escapeLiteralTags(escapeLiteralDollar(formButtonText(child, tag === "radioBtn"))); break
        // 명령 단추 이름, 콤보 상자에 보이는 글도 한컴이 찍는다(calendar_year PDF "2010 달력 보기"). 입력 상자는 암호 칸만 바꿔 낸다
        case "btn": case "comboBox": if (!isInDeletedRange(ctx)) text += escapeLiteralTags(escapeLiteralDollar(formFieldText(child, tag))); break
        case "edit":
          if (!child.getAttribute("passwordChar")) walk(child, depth + 1)
          else if (!isInDeletedRange(ctx)) text += escapeLiteralTags(escapeLiteralDollar(formFieldText(child, tag)))
          break

        // 글맵시: 글은 text 속성(OWPML 글맵시 요소의 내용 속성)에만 있고 자식은 모양·글꼴 설정뿐이라 종전엔 경고 없이 빠졌다. 앞뒤 글과 띄운다.
        // 자식은 종전대로 걷는다(캡션 글은 나오고 모양 설명 shapeComment 는 빠진다)
        case "textart": {
          const art = (child.getAttribute("text") ?? "").replace(/[\x1C-\x1F]/g, "").trim()
          if (art && !isInDeletedRange(ctx)) text += (text && !/\s$/.test(text) ? " " : "") + escapeLiteralTags(escapeLiteralDollar(art)) + " "
          walk(child, depth + 1)
          break
        }

        // 하이퍼링크
        case "hyperlink": {
          const url = child.getAttribute("url") || child.getAttribute("href") || ""
          if (url) {
            // XSS 방지: 추출 시점에서 href 살균
            const safe = sanitizeHref(url)
            if (safe) href = safe
          }
          // 하이퍼링크 내 텍스트 추출
          walk(child, depth + 1)
          break
        }

        // 각주/미주
        case "footNote": case "endNote": case "fn": case "en": addNote(child, tag); break

        // 대체 표현 묶음 — 한컴은 지원하는 hp:case 하나만 그린다(차트, 없으면 hp:default 의 OLE).
        // 둘 다 순회하면 같은 캡션이 두 번 나온다 (1790387 [그림 5] 이중 방출)
        case "switch": {
          const branch = ctx?.shared.chartCases
            ? hwpxSwitchBranch(child)
            : findChildByLocalName(child, "case") ?? findChildByLocalName(child, "default")
          if (branch) walk(branch, depth + 1)
          break
        }

        // 제어 요소 — 선별 순회 (머리말/꼬리말/각주/하이퍼링크/변경추적, v3.0)
        case "ctrl": handleCtrl(child); break

        // run 직계 fieldBegin (비표준 경로) — 하이퍼링크 URL·extent 추적
        case "fieldBegin": onFieldBegin(child); break

        // run 직계 변경추적 마커 (비표준 경로)
        case "deleteBegin": if (ctx && !ctx.shared.track.orphanBegins?.has(child)) ctx.shared.track.deleteDepth++; break
        case "deleteEnd": if (ctx && ctx.shared.track.deleteDepth > 0) ctx.shared.track.deleteDepth--; break
        case "insertBegin": case "insertEnd": break

        case "fieldEnd": onFieldEnd(child); break
        case "parameters": case "stringParam": case "integerParam":
        case "boolParam": case "floatParam":
        case "secPr":  // 섹션 속성 (페이지 설정 등)
        case "colPr":  // 다단 속성
        case "linesegarray": case "lineseg":  // 레이아웃 정보
        // 도형/이미지 요소 — 대체텍스트("사각형입니다." 등) 누출 방지 (walkParagraphChildren에서 처리)
        case "pic": case "shape": case "drawingObject":
        case "shapeComment": case "drawText":
          break

        // 수식: <hp:equation> 내부의 <hp:script> 에 HULK-style equation
        // 스크립트가 담겨 있음. hml-equation-parser 로 LaTeX 변환 후 `$...$`
        // 로 래핑. 실패/빈 스크립트면 무시 (대체 텍스트 누출 방지).
        case "equation": {
          if (isInDeletedRange(ctx)) break
          // 수식 캡션: 차트·OLE 캡션처럼 글자 걷기로(위·왼쪽 캡션은 수식 앞, 아래·오른쪽은 뒤). 종전엔 스크립트만 읽어 캡션이 빠졌다
          const eqCaption = findChildByLocalName(child, "caption")
          const captionFirst = /^(?:TOP|LEFT)$/.test(eqCaption?.getAttribute("side") ?? "")
          if (eqCaption && captionFirst) { walk(eqCaption, depth + 1); text += " " }
          const script = findChildByLocalName(child, "script")
          const raw = script ? extractTextFromNode(script) : ""
          if (raw.trim()) {
            try {
              // HWP5·HWP3·렌더와 같은 변환 — 같은 한컴 수식 언어라 소문자 명령(le·left·sin)·맨 첨자("2^3-1" = 2^{3-1})도 같게 읽는다
              const latex = hwpEquationToLatex(raw).trim()
              if (latex) text += " " + mathSpan(latex) + " "
            } catch {
              // 변환 실패 시 드롭 — 깨진 대체 텍스트 누출 방지. 드롭 사실은 경고로 남긴다
              if (ctx?.warnings) {
                ctx.warnings.push({
                  page: ctx.page,
                  message: `수식 LaTeX 변환 실패 — 수식 텍스트 제외: ${raw.trim().slice(0, 40)}`,
                  code: "PARTIAL_PARSE",
                })
              }
            }
          }
          if (eqCaption && !captionFirst) { text += " "; walk(eqCaption, depth + 1) }
          break
        }

        // 덧말(hp:dutmal): 본말(mainText) 뒤에 빈칸을 두고 덧말(subText)을 낸다. 종전엔 둘을 바로 이어 한 낱말로 붙었다
        // ("팀단위 훈련전술훈련 30%"). 덧말은 문서 글이라(채점 정답도 담는다) 버리지 않는다
        case "dutmal": {
          const main = findChildByLocalName(child, "mainText"), sub = findChildByLocalName(child, "subText")
          if (main) walk(main, depth + 1)
          if (sub) {
            const before = text.length
            if (text && !/\s$/.test(text)) text += " "
            const at = text.length
            walk(sub, depth + 1)
            if (text.length === at) text = text.slice(0, before)
          }
          break
        }

        // run 요소: 첫 run 의 charPrIDRef 를 문단 대표 스타일로(한글 저장본은 hp:run, 종전엔 hp:r 만 읽어 글자 크기 제목이 없었다). 첨자 글자 모양이면 이 run 이 더한 글을 <sup>·<sub> 로
        // (개체·각주 등 컨트롤을 품은 run·필드 경계가 걸친 run 은 글 위치가 섞여 감싸지 않는다)
        case "r": case "run": {
          const runCharPr = child.getAttribute("charPrIDRef")
          if (runCharPr && !charPrId) charPrId = runCharPr
          const runProp = runCharPr ? styleMap?.charProperties.get(runCharPr) : undefined, script = runProp?.script
          // 첨자 run 은 앞 글을 떼어 두고 읽는다: 문단 글 전체를 run 마다 다시 자르면 첨자 run 수만 개인 문단에서 시간이 제곱으로 는다
          const before = script && runHasOnlyText(child) && runTextIsFlat(child) ? text : ""
          if (before) text = ""
          const start = text.length, nLinks = linkRanges.length, nOpen = openFields.length
          walk(child, depth + 1)
          if (script && linkRanges.length === nLinks && openFields.length === nOpen && runHasOnlyText(child)) {
            const added = text.slice(start)
            // 글만 든 run 의 $ 는 리터럴(\$)이라 감싸도 된다(수식은 글만 든 run 이 아니다). 종전엔 $ 가 든 첨자 글을 감싸지 않아 "x<sup>\$a\$</sup>" 가 "x\$a\$"
            if (added && !/[\x1E\n]/.test(added)) text = text.slice(0, start) + wrapScript(added, script)
          }
          text = before + text
          if (runProp?.invisible) faint.push({ run: child, reason: runProp.invisible, from: before.length + start, to: text.length })
          break
        }

        default: walk(child, depth + 1); break
      }
    }
  }
  walk(para)
  const hidden = faint.length ? faintPieces(faint, text) : undefined

  // 하이퍼링크 extent 인라인 적용 — 시작 내림차순 치환(HWP5와 동일), 겹침 금지.
  // anchor가 줄바꿈·표 경계 마커를 품으면 문법이 깨지므로 그 필드는 건너뛴다. 대괄호는 문자 참조로(escapeLinkLabel) :
  // 종전엔 대괄호 든 필드를 건너뛰어 문단 전체 href 폴백이 "[전 a]b 후](주소)" 로 문단째 깨진 링크를 냈다
  {
    // 뒤에서부터 바꾼 조각을 모아 한 번에 합친다. 바꾼 범위와 겹치는지는 그 가운데 맨 앞의 시작(from)만 보면 된다
    const parts: string[] = []
    let from = Infinity
    const closed = linkRanges
      .filter(r => r.end !== undefined && r.end > r.start)
      .sort((a, b) => b.start - a.start)
    for (const r of closed) {
      if (r.end! > from) continue
      const anchor = text.slice(r.start, r.end!)
      if (!anchor.trim() || /[\n\x1E]/.test(anchor)) continue
      parts.push(text.slice(r.end!, from), `[${escapeLinkLabel(anchor)}](${r.url})`)
      from = r.start
    }
    if (parts.length) {
      text = text.slice(0, from) + parts.reverse().join("")
      href = undefined // 문단 전체 href 중복 방지
    }
  }

  // run 마다 감싼 첨자 태그 정리(이웃 합치기·공백은 밖으로) — 링크 치환이 글 위치를 다 쓴 뒤
  text = tidyScriptTags(text)

  // 목차 항목(채움 탭 + 쪽 번호 줄) 판정 — 채움 탭 표지는 여기서 보통 탭이 된다 (#121)
  const toc = takeTocLeaders(text)
  text = toc.text
  const tocEntry = toc.tocEntry

  const cleanParaText = (raw: string): string => {
    let t = raw.replace(/[ \t]+/g, " ").trim()
    // 한글 이미지 OLE 대체 텍스트 필터링 ("그림입니다. 원본 그림의 이름: ...")
    if (/^그림입니다\.?\s*원본\s*그림의\s*(이름|크기)/.test(t)) t = ""
    // 멀티라인으로 삽입된 OLE 대체 텍스트도 제거
    t = t.replace(/그림입니다\.?\s*원본\s*그림의\s*(이름|크기)[^\n]*(\n[^\n]*원본\s*그림의\s*(이름|크기)[^\n]*)*/g, "").trim()
    // HWP 도형/개체 대체텍스트 제거 ("사각형입니다.", "개체 입니다." 등)
    // 행 전체 일치(^…$m)로 한정 — 무앵커면 "붙임 문서는 표 입니다." 같은 본문 중간을 오삭제한다.
    // NOTE: "수식" 은 제거 목록에서 빠져있음 — <hp:equation> 파싱으로 LaTeX 본문이 이미
    // `$...$` 형태로 삽입되기 때문에 여기서 지울 alt-text 는 존재하지 않는다.
    return t.replace(/^(?:모서리가 둥근 |둥근 )?(?:사각형|직사각형|정사각형|원|타원|삼각형|선|직선|곡선|화살표|오각형|육각형|팔각형|별|십자|구름|마름모|도넛|평행사변형|사다리꼴|개체|그리기\s?개체|묶음\s?개체|글상자|표|그림|OLE\s?개체)\s?입니다\.?$/gm, "").trim()
  }

  // 인라인 표 경계(\x1E)로 분할 — 표 전후 텍스트를 문서 순서대로 방출 (#49/#50).
  // text는 마커 제거 후 기존과 동일 파이프라인 (표 없는 문단은 바이트 동일)
  let segments: string[] | undefined
  if (text.includes("\x1E")) {
    // 인라인 표 문단은 조각 방출이라 안내문 표시 없이 원문 유지
    segments = text.split("\x1E").map(s => cleanParaText(stripPlaceholderMarks(s)))
    text = text.replace(/\x1E/g, "")
  }
  let cleanText = cleanParaText(segments ? stripPlaceholderMarks(text) : text)
  let placeholderSpans: IRSpan[] | undefined
  if (cleanText.includes(PH_OPEN)) {
    placeholderSpans = []
    for (const part of cleanText.split(/(\x1C[^\x1C\x1D]*\x1D)/)) {
      if (!part) continue
      if (part.startsWith(PH_OPEN)) placeholderSpans.push({ text: part.slice(1, -1), placeholder: true })
      else placeholderSpans.push({ text: stripPlaceholderMarks(part) })
    }
    cleanText = stripPlaceholderMarks(cleanText)
    // includeFieldPlaceholders(#92) 면 안내문도 보이는 글 — 표시 span 을 두지 않는다
    if (ctx?.shared.includeFieldPlaceholders || !placeholderSpans.some(s => s.placeholder && s.text)) placeholderSpans = undefined
  }

  // 스타일 정보 조회
  let style: InlineStyle | undefined
  if (styleMap && charPrId) {
    const charProp = styleMap.charProperties.get(charPrId)
    if (charProp) {
      style = {}
      if (charProp.fontSize) style.fontSize = charProp.fontSize
      if (charProp.bold) style.bold = true
      if (charProp.italic) style.italic = true
      if (charProp.fontName) style.fontName = charProp.fontName
      if (!style.fontSize && !style.bold && !style.italic) style = undefined
    }
  }

  // 메모 — 문단을 넘어가는 메모(끝을 못 만난 것)는 문단 끝까지를 붙은 글로 (#180)
  for (const open of openFields) if (open.memo && open.start !== undefined) memos.push({ ...open.memo, raw: text.slice(open.start) })
  if (memos.length && ctx) {
    const unescape = (s: string): string => s.replace(/\\([$<])/g, "$1")
    const paragraph = unescape(cleanText)
    for (const { raw, ...memo } of memos) {
      const anchor = unescape(stripPlaceholderMarks(raw).replace(/\x1E/g, "").replace(/[ \t]+/g, " ").trim())
      ctx.shared.memos.list.push({ ...memo, anchor, paragraph, offset: Math.max(0, paragraph.indexOf(anchor)) })
    }
  }

  if (hidden && ctx) noteFaint(para, hidden, cleanText, ctx)
  return { text: cleanText, href, footnote, footnoteBlocks: noteHasTable ? noteBlocks : undefined, style, segments, placeholderSpans, ...(tocEntry ? { tocEntry } : {}) }
}
