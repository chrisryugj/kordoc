/**
 * 공문서 생성 엔진 v5 — 아웃라인(outline.ts) + 위계 스킴(gongmun-scheme.ts) → section0.xml.
 *
 * 담당 프리셋: 기안문(official)·보고서(report)·계획서(plan)·통지(notice)·회의록(minutes)·업무보고(ministry).
 * (개조식 gaejosik = 중앙부처 표지·목차 양식, 보도자료 press, 범용 마크다운은 gen-section.ts)
 * 업무보고(ministry)는 재경부 실측 골격(gen-frame-ministry.ts) — 장 띠·절 띠·소제목 박스·항목 띠·요약박스·별첨 띠.
 *
 * 원칙
 *   - 입력 형태(#/##/-/□/1.)와 무관하게 아웃라인 depth 하나로 정규화하고 스킴이 부호·글꼴을 정한다.
 *   - □ 대항목·제목·장 제목은 한 줄 강제(fit-line). 실측 95%가 한 줄.
 *   - 두문·결문·제목표·요약박스는 실측 골격표(gen-frame-seoul.ts).
 *   - charPr/paraPr는 StyleRegistry 동적 발급 — 손계산 id 파티션 없음.
 */

import { type MdBlock, generateParagraph, generateRuns, inlinePlain as plain } from "./md-runs.js"
import { type ResolvedGongmun, GongmunNumberer, computeSuppression, mmToHwpunit } from "./gongmun.js"
import { type Scheme, type LevelStyle, pickScheme, taHu } from "./gongmun-scheme.js"
import { buildOutline, removedCodesWarning, tableCodesWarning, CHAPTER_LABEL_RE, legalMarkerDepth, type Outline, type OutlineNode } from "./outline.js"
import { buildSeoulChecklist, buildBangchimToc } from "./gen-frame-seoul-front.js"
import { StyleRegistry, inlineMapper } from "./style-registry.js"
import { TableBfRegistry } from "./gen-table-bf.js"
import { fitOneLine, fitParagraph, fitCharBreaks } from "./fit-line.js"
import { faceClassForGen } from "./text-metrics.js"
import { markerLayout, markerRunXml } from "./gen-marker.js"
import { polishGongmunText } from "./gongmun-typo.js"
import { generateTable, generateHtmlTableXml, requiredTableWidth, placeTotalRow, resolveTotalRow, DATA_TABLE_INSET, resetTableIds, type GongmunTableStyle } from "./gen-table.js"
import { type ProfileRemap } from "./gen-profile.js"
import { ImageRegistry, splitImageRefs } from "./gen-image.js"
import { type ResolvedPage } from "./gen-page.js"
import { type ChartPart, generateSecPr } from "./gen-section.js"
import { generateEquationParagraph } from "./equation-generate.js"
import { parseChartFence, buildChartSpaceXml, buildChartElementXml } from "./chart-gen.js"
import { CHART_TABLE_ID_BASE } from "./geometry.js"
import { PARA_CODE, CHAR_CODE, NS_SECTION, NS_PARA, escapeXml, newPageNumCtrl, pageHidingCtrl } from "./gen-ids.js"
import { hasEndMark, normalizeEndMark } from "./gen-gongmun-extra.js"
import { buildNoticeHead, buildNoticeFoot, isInternalApproval, type NoticeFrameIds } from "./gen-docframe.js"
import {
  type FrameCtx, buildDocHeadTable, buildDocFootTable, buildReportTitleTable, buildSummaryBox, summaryWarnings,
  buildApprovalSeoul, buildReportCover, splitTitleName, resetFrameTableIds, buildChapterBand, CHAPTER_BAND_DEFAULT,
  buildBangchimTitleTable, buildBangchimSummary, buildSquareChapter, buildBangchimSectionBand, buildBangchimSubhead,
  buildGwangjinTitleTable, buildCalloutBox,
} from "./gen-frame-seoul.js"
import { formatGaejosikDate, gaejosikBodyWidth } from "./gaejosik.js"
import { GJ_CAPTION_RE, GJ_UNIT_RE } from "./gen-gaejosik.js"
import {
  buildMinistryCover, buildMinistryToc, buildMinistryChapterBand, buildMinistrySectionBand, buildMinistrySubheadBox,
  buildMinistryItemBand, buildMinistrySummaryBox, buildMinistryAttachBand, isAttachHeading, ministryRuns, romanOf, MINISTRY,
  type MinistryTocChapter,
} from "./gen-frame-ministry.js"

export const V5_PRESETS = new Set(["official", "report", "plan", "notice", "minutes", "ministry", "bangchim", "gwangjin"])
export function usesV5Engine(preset: string): boolean { return V5_PRESETS.has(preset) }

export interface GongmunEngineDeps {
  reg: StyleRegistry
  bfReg: TableBfRegistry
  remap: ProfileRemap | null
  images: ImageRegistry | null
  page: ResolvedPage | null
  chartParts: ChartPart[]
}

export interface GongmunEngineResult {
  xml: string
  warnings: string[]
  /** 실제 적용된 스킴 (헤더 본문 글꼴 결정용) */
  scheme: Scheme
}

const ROMAN = ["Ⅰ", "Ⅱ", "Ⅲ", "Ⅳ", "Ⅴ", "Ⅵ", "Ⅶ", "Ⅷ", "Ⅸ", "Ⅹ", "Ⅺ", "Ⅻ"]
export function chapterLabel(index: number, style: "roman" | "number"): string {
  return style === "roman" ? `${ROMAN[(index - 1) % 12]}.` : `${index}.`
}

export function buildGongmunSectionV5(blocks: MdBlock[], gongmun: ResolvedGongmun, deps: GongmunEngineDeps, theme: import("./gen-ids.js").ResolvedTheme): GongmunEngineResult {
  resetTableIds(); resetFrameTableIds()
  const { reg, bfReg, remap, images, page } = deps
  const warnings: string[] = []
  const g = gongmun
  const preset = g.preset
  const isBangchim = preset === "bangchim"
  const isGwangjin = preset === "gwangjin"
  const isReport = preset === "report" || preset === "plan" || isBangchim || isGwangjin
  const isMinistry = preset === "ministry"
  const W = gaejosikBodyWidth(g.margins)
  // 서울 방침서: 제목(#) 바로 뒤 "- … -" 한 줄은 제목표 부제, ☎ 가 든 줄은 담당자 행 — 아웃라인 전에 빼야 그 뒤 인용문이 요약박스가 된다
  let bangchimSub: string | null = null, bangchimContact: string | null = null
  if (isBangchim) {
    const h1 = blocks.findIndex((b) => b.type === "heading" && (b.level ?? 1) === 1)
    let k = h1 + 1
    while (h1 >= 0 && k < blocks.length && k <= h1 + 2) {
      const b = blocks[k], t = (b.text ?? "").trim()
      if (b.type !== "paragraph" && b.type !== "list_item") break
      const sub = b.type === "list_item" ? `- ${t}` : t
      if (!bangchimSub && /^-\s*\S.*\s-$/.test(sub) && sub.length < 60) bangchimSub = sub
      else if (!bangchimContact && /☎/.test(t)) bangchimContact = t
      else break
      k++
    }
    if (k > h1 + 1) blocks = [...blocks.slice(0, h1 + 1), ...blocks.slice(k)]
  }
  // 광진구 보고서: 제목(#) 바로 뒤 날짜 줄("2026. 10. 28.(수)")과 담당 줄(☎·"담당:")은 머리 표 둘째 줄: 아웃라인 전에 뺀다.
  // 날짜 줄을 이스케이프 없이 쓰면 마크다운 번호 목록("2026." + "10. 28.(수)")으로 읽힌다
  let gwangjinDate: string | null = null, gwangjinContact: string | null = null
  if (isGwangjin) {
    const h1 = blocks.findIndex((b) => b.type === "heading" && (b.level ?? 1) === 1)
    let k = h1 + 1
    const DATE_LINE = /^\d{4}\.\s*\d{1,2}\.\s*\d{1,2}\.(?:\s*\([월화수목금토일]\))?$/
    while (h1 >= 0 && k < blocks.length && k <= h1 + 2) {
      const b = blocks[k], t = (b.text ?? "").trim()
      if (b.type !== "paragraph" && b.type !== "list_item") break
      const full = (b.type === "list_item" && b.ordered && b.marker && /^\d{4}\.$/.test(b.marker) ? `${b.marker} ${t}` : t).replace(/\\(?=\.)/g, "")
      if (!gwangjinDate && DATE_LINE.test(full)) gwangjinDate = full
      else if (!gwangjinContact && /☎|담당\s*[:：]/.test(t)) gwangjinContact = t
      else break
      k++
    }
    if (k > h1 + 1) blocks = [...blocks.slice(0, h1 + 1), ...blocks.slice(k)]
  }
  // 보고서·계획서: 제목(#) 바로 뒤 담당자 줄은 reportInfo 와 같은 자리(제목표 담당자 행)다. 본문에 두면 그 뒤 인용문이 요약박스가 되지 못한다.
  // ☎·"담당:" 이 없으면 부서·직위나 날짜가 든 짧은 줄이고 바로 뒤가 인용문일 때만("공원녹지과 ○○○ 주무관, 2026. 10. 28.")
  let reportContact: string | null = null
  if (preset === "report" || preset === "plan") {
    const h1 = blocks.findIndex((b) => b.type === "heading" && (b.level ?? 1) === 1)
    const b = h1 < 0 ? undefined : blocks[h1 + 1], t = b?.type === "paragraph" ? (b.text ?? "").trim() : ""
    const byline = blocks[h1 + 2]?.type === "blockquote" && t.length <= 60 && /^[가-힣(\d]/.test(t) && !/^[가-하]\.|\D[.!?]$/.test(t) &&
      /(?:과|팀|국|실|관|소|센터)(?=[\s,(·/]|$)|\d{4}\.\s*\d{1,2}\./.test(t)
    if ((byline || /☎|담당\s*[:：]/.test(t)) && (!g.reportInfo || polishGongmunText(t) === polishGongmunText(g.reportInfo))) {
      reportContact = t
      blocks = blocks.filter((x) => x !== b)
    }
  }
  // 1차 아웃라인(스킴 미정) — 본문 □ 부호 자동감지용. 업무보고는 h3~h6 을 서식 틀로, 인용문은 어디서나 요약박스로
  const pre = buildOutline(blocks, isMinistry
    ? { gaejosik: true, consumeTitle: true, summaryFromQuote: true, quoteBox: true, headingFrames: true, keepMarkers: true }
    : { gaejosik: true, consumeTitle: true, summaryFromQuote: isReport, ...(isBangchim ? { headingFrames: true, keepMarkers: true, numbered: true, dashUnderHeading: true } : {}), ...(isGwangjin ? { callouts: true, listUnderMarker: true } : {}) })
  const scheme = pickScheme(g, pre.hasBoxMarkers, pre.numbered)
  const gaejosik = scheme.kind === "gaejosik"
  const raw: Outline = gaejosik ? pre : buildOutline(blocks, { gaejosik: false, consumeTitle: true, summaryFromQuote: false })
  // 문자 다듬기(날짜·금액 묶음 빈칸, ‘’“”) — 폭 계산·방출이 같은 문자열을 보도록 조판 전에
  const outline: Outline = { ...raw, title: raw.title && polishGongmunText(raw.title), nodes: raw.nodes.map(polishNode) }
  if (outline.overDepth) warnings.push(`항목이 8단계보다 깊어 8단계로 맞췄습니다(${outline.overDepth}개). 항목 부호는 8단계(1. 가. 1) 가) (1) (가) ① ㉮)까지입니다(시행규칙 제2조): 단계를 줄이세요`)
  warnings.push(...removedCodesWarning(outline.removed), ...tableCodesWarning(blocks))
  // 끝 표시를 켠 문서: 원고가 직접 쓴 본문 끝 "끝." 도 앞 글과 2타(한 칸·세 칸·붙여 쓴 것). 마지막 글 노드는 아래 lastTextNode 와 같은 기준
  if (g.endMark) {
    let k = outline.nodes.length - 1
    for (; k >= 0; k--) {
      const n = outline.nodes[k]
      if (n.kind !== "title" && n.kind !== "summary" && n.kind !== "callout" && (n.kind !== "block" || n.block.type === "table" || n.block.type === "html_table")) break
    }
    const last = outline.nodes[k]
    if (last && (last.kind === "item" || last.kind === "para" || last.kind === "attach" || last.kind === "ref")) outline.nodes[k] = { ...last, text: normalizeEndMark(last.text) }
  }

  // 요약 박스 바탕 옵션(summaryFill): "none" 이면 바탕 없음
  const frame: FrameCtx = { reg, bf: bfReg, frame: g.summaryFill ? { ...scheme.frame, summaryFill: g.summaryFill } : scheme.frame, W }
  const lineHu = (st: LevelStyle) => Math.round(st.pt * 100 * ((st.lineSp ?? scheme.lineSp) / 100))
  const paras: string[] = []
  let pendingPageBreak = false
  /** 목차를 만들었으면 장 머리·붙임 문단 앞에 `<!--kordoc-toc:N-->` 를 단다(쪽 번호 측정용, 최종 XML 에서 지움) */
  let tocMarks = false

  // 표 스타일 (실측: 한컴돋움 12 헤더 bold·#DFE6F7·라벨열 #F2F2F2, 외곽 0.4/내부 0.12/헤더 이중선)
  const tblCharPr = reg.char({ font: scheme.table.font, pt: scheme.table.pt })
  const tableStyle: GongmunTableStyle = {
    totalWidth: W,
    charPr: tblCharPr,
    boldCharPr: reg.char({ font: scheme.table.font, pt: scheme.table.pt, bold: true }),
    charHeight: scheme.table.pt * 100,
    headerBf: bfReg.get({ t: "thin", b: "thin", l: "thin", r: "thin", fill: scheme.table.headerFill }),
    centerParaPr: reg.para({ align: "CENTER", lineSp: scheme.lineSp }),
    tblCenterParaPr: reg.para({ align: "CENTER", lineSp: 130 }),
    tblLeftParaPr: reg.para({ align: "LEFT", lineSp: 130 }),
    bfRegistry: bfReg,
    rightParaPr: reg.para({ align: "RIGHT", lineSp: scheme.lineSp }),
    headerFill: scheme.table.headerFill,
    labelFill: scheme.table.labelFill,
    faceClass: faceClassForGen(scheme.table.font),
    // 광진구 보고서: 비교 표의 "우리 구"·"광진구" 줄은 강조 바탕 #FFFAEB
    ...(isGwangjin ? { highlightRow: (cells: string[]) => (/우리\s*구|광진/.test(cells[0] ?? "") ? "#FFFAEB" : undefined) } : {}),
  }

  /** 전면부가 남긴 직전 요소 — 본문 첫 □ 의 앞 간격 판정(제목표 바로 아래 첫 □ 는 반 줄) */
  let frontKind: "start" | "title" | "summary" = "start"
  // 요약박스 — 한 문장 3줄 이내, 넘치면 경고
  const pushSummary = (t: string) => {
    frontKind = "summary"
    const box = (isBangchim ? buildBangchimSummary : buildSummaryBox)(polishGongmunText(t), frame)
    warnings.push(...summaryWarnings(plain(t), box.lines))
    paras.push(box.xml)
  }
  /** 공고문 두문·결문(공고번호 좌 굵게·날짜 우·발신명의 우 굵게): 본문 글꼴·크기(스펙 (h)), 서식 번호는 레지스트리 발급 */
  const noticeIds = (): NoticeFrameIds => ({
    para: reg.para({ align: "LEFT", lineSp: scheme.lineSp }), right: reg.para({ align: "RIGHT", lineSp: scheme.lineSp }),
    char: reg.char({ font: scheme.body.font, pt: scheme.body.pt }), bold: reg.char({ font: scheme.body.font, pt: scheme.body.pt, bold: true }),
  })
  // ─── 전면부 ───────────────────────────────────────
  // 제목 표·소제목은 글자만 담는다: 강조·링크·이스케이프 표지를 걷고 그림은 대체 글로("1\~2월"·"![로고](a.png)" 이 그대로 찍히던 것)
  const titleMd = polishGongmunText(g.docHead?.title ?? outline.title ?? "")
  const docTitle = plain(titleMd)
  const reportInfo = g.reportInfo && polishGongmunText(g.reportInfo)
  if (preset === "official") {
    if (g.docHead) paras.push(buildDocHeadTable({ ...g.docHead, title: docTitle }, frame))
    else if (outline.title) paras.push(generateParagraph(outline.title, reg.para({ align: "CENTER", lineSp: scheme.lineSp, after: lineHu(scheme.body) }), reg.char({ font: scheme.body.font, pt: scheme.body.pt + 2, bold: true }), undefined, 1))
    if (reportInfo) paras.push(generateParagraph(reportInfo, reg.para({ align: "RIGHT", lineSp: scheme.lineSp }), reg.char({ font: scheme.body.font, pt: 12 })))
    if (g.approval) paras.push(buildApprovalSeoul(g.approval, null, frame))
  } else if (isMinistry) {
    // 표지 → 목차 → 첫 장 띠(쪽번호 1). 표지·목차는 쪽번호 숨김
    if (g.cover) {
      const cover = buildMinistryCover({ title: docTitle, date: g.cover.date ?? formatGaejosikDate(new Date()), org: g.cover.org || undefined, label: g.cover.label }, frame)
      if (g.pageNumbers) cover[0] = cover[0].replace(/<hp:run charPrIDRef="(\d+)">/, `<hp:run charPrIDRef="$1">${pageHidingCtrl()}`)
      paras.push(...cover)
      pendingPageBreak = true
    }
    if (g.toc && outline.chapters > 0) {
      const tocChapters: MinistryTocChapter[] = []
      for (const n of outline.nodes) {
        if (n.kind === "chapter") tocChapters.push({ title: plain(n.text), subs: [], attach: isAttachHeading(n.text) })
        else if (n.kind === "heading" && n.level === 3 && tocChapters.length) tocChapters[tocChapters.length - 1].subs.push(plain(n.text))
      }
      const toc = buildMinistryToc(tocChapters, frame)
      if (g.pageNumbers) toc[0] = toc[0].replace(/<hp:run charPrIDRef="(\d+)">/, `<hp:run charPrIDRef="$1">${pageHidingCtrl()}`)
      paras.push(...toc)
      pendingPageBreak = true
    }
    if (!g.cover && !g.toc && docTitle) {
      paras.push(generateParagraph(titleMd, reg.para({ align: "CENTER", lineSp: scheme.lineSp, after: lineHu(scheme.body) }), reg.char({ font: scheme.frame.titleFont, pt: 20 }), undefined, 1))
      frontKind = "title"
    }
  } else if (isReport) {
    if (g.cover) {
      const cover = buildReportCover({
        title: docTitle, date: g.cover.date ?? formatGaejosikDate(new Date()).replace(/\s\d+\.$/, ""), org: g.cover.org || undefined,
        dept: g.cover.dept, docInfo: g.docInfo ?? undefined, approval: g.approval ?? undefined,
        bodyH: (page?.heightHU ?? 84188) - mmToHwpunit(g.margins.top) - mmToHwpunit(g.margins.bottom) - 2 * g.headerFooter,
      }, frame)
      // 표지 쪽은 쪽번호를 찍지 않는다(점검표·목차와 같음)
      if (g.pageNumbers) cover[0] = cover[0].replace(/<hp:run charPrIDRef="(\d+)">/, `<hp:run charPrIDRef="$1">${pageHidingCtrl()}`)
      paras.push(...cover)
      pendingPageBreak = true
    } else if (g.approval) {
      paras.push(buildApprovalSeoul(g.approval, null, frame))
    }
    // 사전 검토항목 점검표 — 표지 다음 쪽(실측 16건), 쪽번호 없는 쪽
    if (g.checklist) {
      let xml = buildSeoulChecklist(g.checklist, frame)
      if (g.pageNumbers) xml = xml.replace(/<hp:run charPrIDRef="(\d+)">/, `<hp:run charPrIDRef="$1">${pageHidingCtrl()}`)
      paras.push(pendingPageBreak ? xml.replace(/^<hp:p /, `<hp:p pageBreak="1" `) : xml)
      pendingPageBreak = true
    }
    // 목차 — 점검표 다음 쪽(방침서 실측 16건 중 7). 서울 보고서 양식 목차와 같은 표(열 3650·39336·4464)라 보고서·계획서도 같은 틀
    if (g.toc && outline.chapters > 0) {
      const chs = outline.nodes.filter((n): n is Extract<OutlineNode, { kind: "chapter" }> => n.kind === "chapter")
        .map((n) => ({ label: n.label ?? chapterLabel(n.index, "roman").replace(/\.$/, ""), title: n.label ? plain(n.text).replace(CHAPTER_LABEL_RE, "") : plain(n.text) }))
      const toc = buildBangchimToc(chs, frame, outline.nodes.filter((n) => n.kind === "attach").map((n) => plain(n.text)))
      if (g.pageNumbers) toc[0] = toc[0].replace(/<hp:run charPrIDRef="(\d+)">/, `<hp:run charPrIDRef="$1">${pageHidingCtrl()}`)
      if (pendingPageBreak) toc[0] = toc[0].replace(/^<hp:p /, `<hp:p pageBreak="1" `)
      paras.push(...toc)
      // 쪽 칸은 generator 가 조판 뒤 채운다(fillTocPages) — 장 머리·붙임·본문 첫 쪽 문단 앞에 표시
      tocMarks = true
      pendingPageBreak = true
    }
    if (docTitle) {
      const own = bangchimContact ?? gwangjinContact ?? reportContact, ownContact = own && !isBangchim ? polishGongmunText(own) : own
      const contact = reportInfo ?? ownContact
      if (reportInfo && own && polishGongmunText(own) !== reportInfo) warnings.push(`원고의 담당자 줄 대신 reportInfo 값을 넣었습니다: "${own.slice(0, 40)}"`)
      const t = isBangchim ? buildBangchimTitleTable(docTitle, bangchimSub && plain(bangchimSub), contact && plain(contact), frame)
        : isGwangjin ? buildGwangjinTitleTable(docTitle, gwangjinDate && polishGongmunText(gwangjinDate), contact && plain(contact), frame)
        : buildReportTitleTable(docTitle, contact && plain(contact), frame)
      if (t.overflow) warnings.push(`제목이 길어 한 줄에 담지 못했습니다(20pt·장평 85%까지 축소) — 제목을 줄이세요: "${docTitle.slice(0, 30)}…"`)
      const bodyMark = tocMarks ? "<!--kordoc-toc:body-->" : ""
      if (pendingPageBreak) { paras.push(bodyMark + t.xml.replace(/^<hp:p /, `<hp:p pageBreak="1" `).replace(/<hp:run charPrIDRef="(\d+)">/, `<hp:run charPrIDRef="$1">${newPageNumCtrl(1)}`)); pendingPageBreak = false }
      else paras.push(bodyMark + t.xml)
      frontKind = "title"
    }
    // 제목 없는 보고서의 담당자 행 — 우상단 12pt (기안문 보고정보 행과 동일)
    if (!docTitle && reportInfo) paras.push(generateParagraph(reportInfo, reg.para({ align: "RIGHT", lineSp: scheme.lineSp }), reg.char({ font: scheme.body.font, pt: 12 })))
    if (g.summary) pushSummary(g.summary)
    else if (!outline.nodes.some((n) => n.kind === "summary")) warnings.push("보고서 요약박스가 없습니다 — 제목 직후 인용문(>)에 보고 목적을 한 문장(쉼표 허용) 3줄 이내 \"…하고자 함\"으로 넣거나 summary 옵션을 지정하세요")
  } else {
    // 통지·회의록 — 제목 가운데 굵게, 공고번호
    if (g.noticeHead) paras.push(...buildNoticeHead(g, noticeIds()))
    if (g.approval) paras.push(buildApprovalSeoul(g.approval, null, frame))
    if (outline.title) paras.push(generateParagraph(outline.title, reg.para({ align: "CENTER", lineSp: scheme.lineSp, before: 400, after: lineHu(scheme.body) }), reg.char({ font: scheme.frame.titleFont, pt: 20, bold: true }), undefined, 1))
  }

  // ─── 본문 ─────────────────────────────────────────
  const numberer = new GongmunNumberer("standard", g.bullet2)
  // 형제 집계는 번호를 매기는 차례(renderItem 의 itemSeq)와 같은 순서여야 한다. 법정 스킴은 장(##)도 1. 항목으로 번호를 받는다.
  // 장을 빼고 세면 생략 대상이 장 수만큼 밀려 형제 둘인 항목의 부호가 빠지고 하나뿐인 항목에 부호가 붙었다
  const itemDepths = outline.nodes.flatMap((n) => n.kind === "item" && !n.legalMarker ? [Math.min(n.depth, 7)] : n.kind === "chapter" && !gaejosik ? [0] : [])
  const suppress = !gaejosik && g.suppressSingle ? computeSuppression(itemDepths) : null
  let itemSeq = 0
  /** □ 앞 간격(HWPUNIT). 빈 문단(15pt×180%=27pt)을 두면 ㅇ→□ 기준선 55pt 로 본문 행간(30pt)의 1.8배 구멍이 난다(실렌더 캡처).
   *  10pt 면 ㅇ→□ 37pt·잉크 간격 22pt — 실결재의 그룹 사이 흰 공간(본문 13~17pt 대비 23~25pt, 1.5배) 비율 */
  const BOX_BLANK_HU = 1000
  /** 띠 제목 아래 첫 □·요약박스 뒤 띠 간격 */
  const BOX_GAP_AFTER_BAND = 1200
  /** 본문 뒤 띠 제목 앞 간격 */
  const BAND_BEFORE_HU = 2000
  let prevKind: OutlineNode["kind"] | "start" = frontKind
  /** 직전 항목의 depth — 연속 □(하위 항목 없이 □ 다음 □) 사이엔 빈 줄을 넣지 않는다 (실측 52:48 반반, 실무자 요청) */
  let prevItemDepth = -1
  /** 다음 노드 — □ 의 keepWithNext 는 다음이 하위 항목·※ 일 때만. □→□→□→표 사슬이 이어지면 표가 안 들어갈 때 장 전체가 다음 쪽으로 밀린다(실렌더) */
  let nextNode: OutlineNode | undefined
  let tableSeq = 0
  let tocChapter = 0, tocAttach = 0
  /** 업무보고 서식 틀 번호 — 절(장마다 리셋)·소제목(절마다)·항목 띠(소제목마다) */
  let sectionSeq = 0, subheadSeq = 0, itemBandSeq = 0
  /** 업무보고 첫 본문 문단에 쪽번호 1 리셋 */
  let pendingNewPageNum = isMinistry && (!!g.cover || !!g.toc)
  let chapterStyle: "band" | "roman" | "number" | "box" | "none" | "square" = g.h2Marker === "box" || g.h2Marker === "number" || g.h2Marker === "none" || g.h2Marker === "band" || g.h2Marker === "square" ? g.h2Marker : "roman"
  if (!gaejosik) chapterStyle = "number" // 기안문 본문의 h2는 1. 항목이 된다 (아래 chapter 분기)

  const leadLeft = (depth: number, pt: number) => (scheme.levels[Math.min(depth, 7)]?.leadTa ?? 0) * taHu(pt)

  const renderItem = (node0: Extract<OutlineNode, { kind: "item" }>, styleId = 0): string => {
    // 광진구 보고서: 두 글자 □ 제목("현    황")과 「두 글자 항목: 값」("기    간: …")은 네 글자 폭으로 띄운다.
    // 원고의 연속 공백은 앞 단계(outline)에서 한 칸으로 줄어 있으므로 "현 황"·"기 간:"·"기간:" 모두 여기서 다시 맞춘다
    const t0 = node0.text.trim()
    const two = isGwangjin ? (node0.depth === 0 ? t0.match(/^([가-힣])\s*([가-힣])$/u) : null) : null
    const lab = isGwangjin && !two ? t0.match(/^([가-힣])\s*([가-힣])\s*([:：])\s*(.*)$/su) : null
    const node = two ? { ...node0, text: `${two[1]}    ${two[2]}` } : lab ? { ...node0, text: `${lab[1]}    ${lab[2]}${lab[3]}${lab[4] ? ` ${lab[4]}` : ""}` } : node0
    const depth = Math.min(node.depth, 7)
    const sub = gaejosik && node.legalMarker
    // 법정 부호 단계는 아웃라인과 같은 함수로 센다(㉮ = 여덟째). 따로 둔 함수가 ㉮ 를 ① 과 같은 일곱째로 보았다
    const st: LevelStyle = sub ? { ...scheme.sub, leadTa: (() => { const d = node.legalMarker ? legalMarkerDepth(node.legalMarker) : 0; return 2 * d })() } : scheme.levels[depth]
    let marker: string
    if (sub) marker = node.legalMarker!
    else if (gaejosik) marker = scheme.marker(depth, 0)
    else { const sup = suppress ? suppress[itemSeq] : false; marker = numberer.next(depth, sup, node.written); itemSeq++ }
    // ❶⇒↳(업무보고 보존 부호)는 스킴 부호 대신 그 글리프
    const mk = (isMinistry || isBangchim) && node.marker ? node.marker : marker
    const lay = markerLayout(st.font, st.pt, st.leadTa, mk)
    // 첫 줄(탭 뒤)과 둘째 줄 이후 내용 폭이 같다 — 둘 다 left + hang 에서 시작
    const textW = W - lay.left - lay.hang
    let ratio = 100, spacing = 0, charBreaks = false
    let oneLineFit = false
    if (st.oneLine) {
      // □ 는 크기를 줄이지 않는다(형제 □ 끼리 크기·굵기가 달라 보이던 결함, 라운드 3) — 장평 90·자간 -5 까지만.
      // 그래도 넘치면 억지로 우겨넣지 않고 줄바꿈(내어쓰기) + 경고: 문장을 줄이는 게 정답. 꺾이는 □ 도 다른 항목처럼
      // 여러 줄 맞춤(긴 어절은 글자 단위, 고아 줄·벌어진 줄 압축)을 한다: 자연 줄바꿈만 하면 공백이 42배 벌어진 줄이 났다
      const fit = fitOneLine(plain(node.text), st.font, st.pt, textW, st.pt, 90, g.autoFitSafety)
      if (fit.overflow) warnings.push(`□ 항목이 한 줄에 담기지 않아 두 줄로 꺾입니다 — 문장을 줄이세요(장평 90%·자간 -5 로도 초과): "${node.text.slice(0, 30)}…"`)
      else { ratio = fit.ratio; spacing = fit.spacing; oneLineFit = true }
    }
    if (!oneLineFit) {
      // 한 줄보다 긴 어절(가운뎃점 목록 등)이 있으면 글자 단위 + 목록 구분자 뒤에서만 끊는 압축. 그 밖엔 짧은 꼬리 줄 올리기·
      // 벌어진 줄 완화(자간 -1%씩 Shift+Alt+N 관행·장평 조합). autoFit false 면 압축 없이 줄나눔만 고른다
      const t = plain(node.text)
      const cb = fitCharBreaks(t, st.font, st.pt, textW, textW, g.autoFitMinRatio ?? 101, g.autoFitSafety)
      const f = cb ?? (g.autoFitMinRatio !== null ? fitParagraph(t, st.font, st.pt, textW, textW, g.autoFitMinRatio, undefined, g.autoFitSafety) : null)
      if (f) { ratio = f.ratio; spacing = f.spacing }
      charBreaks = !!cb
    }
    // 압축은 내용 run 에만 — 부호는 형제 항목과 같은 모양(부호 폭이 줄어도 내용 시작은 탭이 고정)
    const base = { font: st.font, pt: st.pt, bold: st.bold, ratio, spacing }
    // □ 앞 빈 줄(실측 76%) — 장·제목·요약 직후 첫 □ 와 **연속 □**(직전이 하위 항목 없는 □, 실측 52%·실무자 요청) 는 제외.
    // 띠 표 장 제목 바로 아래 첫 □ 는 밑줄에 붙지 않게 반 줄
    const consecutiveBox = prevKind === "item" && prevItemDepth === 0 && depth === 0
    // 하위 항목 뒤 □ 앞 간격은 BOX_BLANK_HU(10pt) — 빈 문단 27pt 는 본문 행간의 1.8배 구멍(실렌더, 라운드 3).
    // 띠 제목·제목표 바로 아래 첫 □ 는 반 줄(12pt): 제목표 하변 괘선에 □ 가 붙어 보이는 것을 막는다(시각 픽스처 gongmun-report)
    const afterBand = depth === 0 && ((prevKind === "chapter" && (chapterStyle === "band" || chapterStyle === "square")) || (prevKind === "title" && !!st.blankBefore))
    const before = afterBand ? BOX_GAP_AFTER_BAND
      : st.blankBefore && !consecutiveBox && prevKind !== "chapter" && prevKind !== "start" && prevKind !== "summary" ? BOX_BLANK_HU : 0
    // 어절 줄바꿈(BREAK_WORD — 이름 역전 주의) + 양쪽정렬 + 외톨이줄 보호. 글자 단위(라운드 2)는 "동대/문"·"실/국"처럼
    // 낱말을 쪼갰다(유저 지시 2026-09-23). 긴 어절이 넘어가 앞 줄이 벌어지는 것은 fitParagraph 가 자간으로 완화한다.
    const keepNext = !!st.keepWithNext && !!nextNode && ((nextNode.kind === "item" && nextNode.depth > depth) || nextNode.kind === "ref")
    const paraSpec = { align: st.align ?? "JUSTIFY", left: lay.left, indent: -lay.hang, before, lineSp: st.lineSp ?? scheme.lineSp, keepWithNext: keepNext, keepWord: !charBreaks, autoTab: lay.hang > 0, widowOrphan: true }
    const markerRun = mk ? markerRunXml(mk, reg.char({ font: st.font, pt: st.pt, bold: st.bold }), lay) : ""
    if (isMinistry) {
      // 실측: 문단 뒤 6~7pt(줄피치 21.7 → 문단 간 27.6~29). (키워드)는 □·❶ 파랑 bold / ㅇ 이하 검정 bold
      const paraId = reg.para({ ...paraSpec, after: 600 })
      const runs = markerRun + ministryRuns("", node.text, frame, base, depth === 0 ? MINISTRY.blue : null)
      return `<hp:p paraPrIDRef="${paraId}" styleIDRef="${styleId}">${runs}</hp:p>`
    }
    const paraId = reg.para(paraSpec)
    return `<hp:p paraPrIDRef="${paraId}" styleIDRef="${styleId}">${markerRun}${generateRuns(node.text, reg.char(base), inlineMapper(reg, base))}</hp:p>`
  }

  const renderRef = (node: Extract<OutlineNode, { kind: "ref" }>): string => {
    const st = scheme.ref
    // 업무보고 각주는 * (실측 맑은 고딕 12, 선두 4칸) — ※ 는 원문에 없다
    const marker = isMinistry ? "*" : "※"
    const lay = markerLayout(st.font, st.pt, 0, marker)
    const left = isMinistry ? st.leadTa * taHu(st.pt) : leadLeft(node.depth, st.pt)
    const textW = W - left - lay.hang
    const t = plain(node.text)
    const cb = fitCharBreaks(t, st.font, st.pt, textW, textW, g.autoFitMinRatio ?? 101, g.autoFitSafety)
    const f = cb ?? (g.autoFitMinRatio !== null ? fitParagraph(t, st.font, st.pt, textW, textW, g.autoFitMinRatio, undefined, g.autoFitSafety) : null)
    const base = { font: st.font, pt: st.pt, bold: st.bold, ratio: f?.ratio ?? 100, spacing: f?.spacing ?? 0 }
    const paraId = reg.para({ align: (node.star ? scheme.noteAlign : undefined) ?? st.align ?? "JUSTIFY", left, indent: -lay.hang, after: isMinistry ? 400 : 0, lineSp: isMinistry ? 130 : st.lineSp ?? scheme.lineSp, keepWord: !cb, autoTab: true, widowOrphan: true })
    const markerRun = markerRunXml(marker, reg.char({ font: st.font, pt: st.pt, bold: st.bold }), lay)
    return `<hp:p paraPrIDRef="${paraId}" styleIDRef="0">${markerRun}${generateRuns(node.text, reg.char(base), inlineMapper(reg, base))}</hp:p>`
  }

  const renderPara = (node: Extract<OutlineNode, { kind: "para" }>): string => {
    const st = scheme.body
    if (images) {
      const { text: rest, urls } = splitImageRefs(node.text)
      if (urls.length > 0 && !rest.trim()) {
        const pics = urls.map((u) => { const part = images.take(u); return part ? images.inlinePicXml(part) : null })
        const captionNext = nextNode?.kind === "para" && nextNode.picture === "caption"
        if (pics.every(Boolean)) return `<hp:p paraPrIDRef="${reg.para({ align: "CENTER", lineSp: scheme.lineSp, keepWithNext: captionNext })}" styleIDRef="0"><hp:run charPrIDRef="${reg.char({ font: st.font, pt: st.pt })}">${pics.join("")}</hp:run></hp:p>`
      }
    }
    // 서울 보고서 계열 캡션 줄 — "< 표 제목 >" 한컴돋움 13 굵게 가운데, "【 소제목 】" HY헤드라인M 15 (방침서 정답지 8줄: 굵게 6·가운데 4,
    // 글꼴은 작성자마다 다름). "(단위: …)" 는 표 글꼴 -2pt 오른쪽(코퍼스 183건 중 오른쪽 180). "자료 :"·"출처 :" 는 아웃라인이 ※ 참고로 바꾼다
    if (isReport && !node.align) {
      const t = plain(node.text)
      const cap = GJ_CAPTION_RE.test(t) ? { font: "한컴돋움", pt: 13, bold: true, align: "CENTER" as const }
        : /^【[^】]{1,30}】/.test(t) ? { font: "HY헤드라인M", pt: 15, bold: false, align: "LEFT" as const }
        : GJ_UNIT_RE.test(t) ? { font: scheme.table.font, pt: scheme.table.pt - 2, bold: false, align: "RIGHT" as const } : null
      if (cap) {
        const base = { font: cap.font, pt: cap.pt, bold: cap.bold }
        return generateParagraph(node.text, reg.para({ align: cap.align, lineSp: scheme.lineSp, keepWithNext: true }), reg.char(base), inlineMapper(reg, base))
      }
    }
    let ratio = 100, spacing = 0, charBreaks = false
    if (!node.align) {
      const t = plain(node.text)
      const cb = fitCharBreaks(t, st.font, st.pt, W, W, g.autoFitMinRatio ?? 101, g.autoFitSafety)
      const f = cb ?? (g.autoFitMinRatio !== null ? fitParagraph(t, st.font, st.pt, W, W, g.autoFitMinRatio, undefined, g.autoFitSafety) : null)
      if (f) { ratio = f.ratio; spacing = f.spacing }
      charBreaks = !!cb
    }
    const base = { font: st.font, pt: st.pt, bold: st.bold, ratio, spacing }
    // 그림 설명 줄은 가운데 (실문서 본문 설명 줄 39건 모두 가운데)
    const align = node.align ?? (node.picture === "caption" ? "CENTER" : "JUSTIFY")
    const paraId = reg.para({ align, lineSp: scheme.lineSp, keepWord: !charBreaks, widowOrphan: true })
    return generateParagraph(node.text, paraId, reg.char(base), inlineMapper(reg, base))
  }

  const renderChapter = (node: Extract<OutlineNode, { kind: "chapter" }>): string => {
    const st = scheme.chapter
    if (isMinistry) {
      sectionSeq = 0; subheadSeq = 0; itemBandSeq = 0
      // 실측: 장(Ⅰ·Ⅱ·Ⅲ)·별첨은 전부 새 쪽 첫머리 — 첫 장 외엔 쪽 나눔
      const first = prevKind === "start" || prevKind === "title"
      const xml = isAttachHeading(node.text)
        ? buildMinistryAttachBand(node.text, frame, 0)
        : (() => {
          const band = buildMinistryChapterBand(romanOf(node.index), node.text, frame, 0)
          if (band.overflow) warnings.push(`장 제목이 띠 한 줄에 담기지 않아 축소했습니다 — 제목을 줄이세요: "${node.text.slice(0, 30)}…"`)
          return band.xml
        })()
      return first ? xml : xml.replace(/^<hp:p /, `<hp:p pageBreak="1" `)
    }
    if (chapterStyle === "square") {
      sectionSeq = 0; subheadSeq = 0
      const before = prevKind === "start" || prevKind === "title" ? 0 : prevKind === "summary" ? BOX_GAP_AFTER_BAND : BAND_BEFORE_HU
      // 번호칸은 작성자가 쓴 번호(Ⅰ·1·가) — 없으면 로마 숫자. "가. " 는 stripChapterNumber 가 남기므로 여기서 벗긴다
      const title = node.label ? plain(node.text).replace(CHAPTER_LABEL_RE, "") : plain(node.text)
      const box = buildSquareChapter(node.label ?? chapterLabel(node.index, "roman").replace(/\.$/, ""), title, frame, st, before, { underline: isGwangjin })
      if (box.overflow) warnings.push(`장 제목이 한 줄에 담기지 않아 축소했습니다 — 제목을 줄이세요: "${node.text.slice(0, 30)}…"`)
      return box.xml
    }
    if (chapterStyle === "band") {
      // 요약박스 직후엔 반 줄(붙지 않게), 본문 뒤엔 실측 빈 줄보다 조금 넉넉히(20pt)
      const before = prevKind === "start" || prevKind === "title" ? 0 : prevKind === "summary" ? BOX_GAP_AFTER_BAND : BAND_BEFORE_HU
      const band = buildChapterBand(chapterLabel(node.index, "roman").replace(/\.$/, ""), plain(node.text), frame, { ...CHAPTER_BAND_DEFAULT, color: g.bandColor, textColor: g.bandTextColor, titleFont: st.font, titlePt: st.pt }, before)
      if (band.overflow) warnings.push(`장 제목이 띠 표 한 줄에 담기지 않아 축소했습니다 — 제목을 줄이세요: "${node.text.slice(0, 30)}…"`)
      return band.xml
    }
    const label = chapterStyle === "none" ? "" : chapterLabel(node.index, chapterStyle === "number" ? "number" : "roman")
    const text = label ? `${label} ${node.text}` : node.text
    const fit = fitOneLine(plain(text), st.font, st.pt, W, st.pt - 2, undefined, g.autoFitSafety)
    const base = { font: st.font, pt: fit.pt, bold: st.bold, ratio: fit.ratio, spacing: fit.spacing }
    const before = prevKind === "start" || prevKind === "title" || prevKind === "summary" ? 0 : lineHu(scheme.body)
    const paraId = reg.para({ align: "LEFT", before, after: Math.round(lineHu(scheme.body) * 0.3), lineSp: st.lineSp ?? scheme.lineSp, keepWithNext: true })
    return generateParagraph(text, paraId, reg.char(base), inlineMapper(reg, base), 2)
  }

  /** @param single 붙임 블록에 번호 줄("2. …")이 없다. 편람: 첨부물이 하나면 번호 없이 "붙임  계획서 1부." */
  const renderAttach = (node: Extract<OutlineNode, { kind: "attach" }>, first: boolean, single: boolean): string => {
    const st = scheme.attach
    // 편람: '붙임' 뒤 쌍점 없이 2타. 둘째 줄부터의 선행 공백은 실측(99%) 그대로 보존
    let text = node.text
    if (/^\s*붙\s*임/.test(text)) {
      text = text.replace(/^\s*붙\s*임\s*[:：]?\s*/, "붙임  ")
      if (single) text = text.replace(/^붙임 {2}1\.\s+/, "붙임  ")
    } else {
      text = text.trimEnd()
      // 들여 쓰지 않은 번호 줄 "2. …" 은 "붙임  1." 의 번호에 맞춰 6칸(붙임 2자 + 2타) 들인다. 실측도 공백으로 맞춘다
      if (/^\d{1,2}\.\s/.test(text)) text = `      ${text}`
    }
    const paraId = reg.para({ align: "LEFT", before: first ? lineHu(scheme.body) : 0, lineSp: st.lineSp ?? scheme.lineSp })
    const base = { font: st.font, pt: st.pt, bold: st.bold }
    return generateParagraph(text, paraId, reg.char(base), inlineMapper(reg, base))
  }

  const renderBlock = (node: Extract<OutlineNode, { kind: "block" }>, idx: number): string => {
    const b = node.block
    switch (b.type) {
      case "table": {
        if (!b.rows) return ""
        // 셀 글자 자동 축소 — 12pt로 한 줄에 안 들어가면 11·10pt (실측 셀 pt 분포 10:44·11:40·12:33)
        let style = tableStyle
        const face = faceClassForGen(scheme.table.font)
        const avail = W - DATA_TABLE_INSET
        for (const pt of [scheme.table.pt, scheme.table.pt - 1, scheme.table.pt - 2]) {
          if (pt < 9) break
          if (requiredTableWidth(b.rows, pt * 100, face) <= avail || pt === scheme.table.pt - 2) {
            if (pt !== scheme.table.pt) style = { ...tableStyle, charPr: reg.char({ font: scheme.table.font, pt }), boldCharPr: reg.char({ font: scheme.table.font, pt, bold: true }), charHeight: pt * 100 }
            break
          }
        }
        return generateTable(placeTotalRow(b.rows, resolveTotalRow(g.totalRow, !!remap)), theme, style, remap, tableSeq++, images)
      }
      case "html_table": {
        const tbl = generateHtmlTableXml(b.text || "", theme, tableStyle.totalWidth - DATA_TABLE_INSET, tableStyle, remap, tableSeq++, images)
        if (tbl) return `<hp:p paraPrIDRef="${tableStyle.rightParaPr}" styleIDRef="0"><hp:run charPrIDRef="${tblCharPr}">${tbl}</hp:run></hp:p>`
        const txt = (b.text || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
        return txt ? renderPara({ kind: "para", depth: 0, text: txt }) : ""
      }
      case "code_block": {
        if ((b.lang || "").toLowerCase() === "chart") {
          const fence = parseChartFence(b.text || "")
          if (fence) {
            const partName = `Chart/chart${deps.chartParts.length + 1}.xml`
            deps.chartParts.push({ name: partName, xml: buildChartSpaceXml(fence) })
            const el = buildChartElementXml(partName, fence.widthHu, fence.heightHu, CHART_TABLE_ID_BASE + idx)
            return `<hp:p paraPrIDRef="${tableStyle.centerParaPr}" styleIDRef="0"><hp:run charPrIDRef="${tblCharPr}">${el}</hp:run></hp:p>`
          }
        }
        return (b.text || "").split("\n").map((line) => `<hp:p paraPrIDRef="${PARA_CODE}" styleIDRef="0"><hp:run charPrIDRef="${CHAR_CODE}"><hp:t>${escapeXml(line || " ")}</hp:t></hp:run></hp:p>`).join("\n  ")
      }
      case "equation": return generateEquationParagraph(b.text || "", idx)
      case "hr": return `<hp:p paraPrIDRef="${reg.para({ lineSp: scheme.lineSp })}" styleIDRef="0"><hp:run charPrIDRef="${reg.char({ font: scheme.body.font, pt: scheme.body.pt })}"><hp:t></hp:t></hp:run></hp:p>`
      default: return ""
    }
  }

  // forEach 콜백 안에서 대입되므로 흐름 분석이 null 로 좁히지 않게 as 로 선언
  let lastTextNode = null as OutlineNode | null
  let prevAttach = false
  let lastItemFromHeading = false
  /** 헤딩(장 ## · 절 ###+)이 차지한 법정 단계 수: 서술 문단의 번호 재시작은 그 아래 단계만 */
  let headingLevels = 0
  outline.nodes.forEach((node, idx) => {
    nextNode = outline.nodes[idx + 1]
    let xml = ""
    switch (node.kind) {
      case "title": break
      case "summary":
        if (isMinistry) { xml = buildMinistrySummaryBox(node.text, frame); break }
        if (isReport && !g.summary) { pushSummary(node.text); prevKind = node.kind; return }
        xml = renderRef({ kind: "ref", depth: 0, text: node.text })
        break
      case "heading": {
        // 업무보고 서식 틀 — h3 절 띠(숫자칸) / h4 소제목 박스 / h5+ 항목 띠 ①. 서울 방침서 — h3 절 띠 / h4+ 과제 소제목(❶, 장 안에서 이어 셈).
        // 다른 프리셋은 outline 이 heading 을 내지 않는다
        const before = prevKind === "chapter" || prevKind === "heading" || prevKind === "start" ? 0 : BAND_BEFORE_HU
        if (isBangchim) {
          if (node.level <= 3) {
            const band = buildBangchimSectionBand(++sectionSeq, plain(node.text), frame, before)
            if (band.overflow) warnings.push(`절 제목이 띠 한 줄에 담기지 않아 축소했습니다 — 제목을 줄이세요: "${node.text.slice(0, 30)}…"`)
            xml = band.xml
          } else xml = buildBangchimSubhead(++subheadSeq, plain(node.text), frame, prevKind === "heading" ? 0 : Math.round(before / 2))
          lastItemFromHeading = true
          lastTextNode = node
          break
        }
        if (node.level <= 3) { subheadSeq = 0; itemBandSeq = 0; xml = buildMinistrySectionBand(++sectionSeq, node.text, frame, before) }
        else if (node.level === 4) { itemBandSeq = 0; xml = buildMinistrySubheadBox(++subheadSeq, node.text, frame, before) }
        else xml = buildMinistryItemBand(++itemBandSeq, node.text, frame, before)
        lastItemFromHeading = true
        lastTextNode = node
        break
      }
      case "chapter":
        lastItemFromHeading = true
        headingLevels = 1
        if (!gaejosik) {
          // 기안문 본문: 장 제목은 1. 항목 (법정 8단계 최상위) — 스타일 "개요 2"로 h2 왕복 보존
          xml = renderItem({ kind: "item", depth: 0, text: node.text }, 2)
        } else if (chapterStyle === "box") {
          xml = renderItem({ kind: "item", depth: 0, text: node.text })
        } else xml = renderChapter(node)
        lastTextNode = node
        break
      case "item":
        xml = renderItem(node); lastTextNode = node; lastItemFromHeading = !!node.fromHeading
        if (node.fromHeading) headingLevels = Math.min(node.depth, 7) + 1
        break
      case "ref": xml = renderRef(node); lastTextNode = node; break
      case "callout": {
        const ref = node.box === "ref"
        const text = ref && !/^※/.test(node.text) ? `※ ${node.text}` : node.text
        xml = buildCalloutBox(text, node.box, frame, ref ? { font: scheme.ref.font, pt: scheme.ref.pt } : { font: scheme.frame.summaryFont, pt: scheme.levels[1].pt, bold: true })
        break
      }
      // 마크다운 리스트 사이에 본문 문단이 끼면 번호 재시작(리스트 run 종료). 원고가 "2." 로 이어 쓴 목록은 numberer.next 의 written 이 잇는다. 헤딩(##/###)에서 온
      // 항목은 그 아래 서술 문단이 내용이므로 번호를 잇는다 (기안문 "1. 개요 / 내용 / 2. 성과").
      // 재시작도 헤딩이 차지한 단계 아래만: 장 안 목록 뒤 서술 문단이 장 번호까지 지워 다음 장이 다시 "1." 이 되었다.
      // 그림과 그 설명 줄은 표처럼 번호를 잇는다 ("가. 항목 / 그림 / 나. 항목" 의 뒤 항목이 다시 "가." 였다)
      case "para": xml = renderPara(node); if (!node.align && !node.picture && !lastItemFromHeading) numberer.reset(headingLevels); lastTextNode = node; break
      case "attach": {
        // 같은 붙임 블록(다음 붙임 머리 전까지)에 번호 줄 "2. …" 이 있는가
        let more = false
        for (let j = idx + 1; j < outline.nodes.length && !more; j++) {
          const n = outline.nodes[j]
          if (n.kind !== "attach" || /^\s*붙\s*임/.test(n.text)) break
          more = /^\s*\d{1,2}\.\s/.test(n.text)
        }
        // 붙임 뒤 번호 줄("붙임 1. … / 빈 줄 / 2. …")은 본문 항목의 다음이 아니다: 원고 번호로 새로 센다
        numberer.reset(headingLevels)
        xml = renderAttach(node, !prevAttach, !more); lastTextNode = node; break
      }
      case "block": xml = renderBlock(node, idx); if (node.block.type === "table" || node.block.type === "html_table") lastTextNode = node; break
    }
    prevAttach = node.kind === "attach"
    if (!xml) return
    if (pendingPageBreak) { xml = xml.replace(/^<hp:p /, `<hp:p pageBreak="1" `); pendingPageBreak = false }
    if (pendingNewPageNum) { xml = xml.replace(/<hp:run charPrIDRef="(\d+)">/, `<hp:run charPrIDRef="$1">${newPageNumCtrl(1)}`); pendingNewPageNum = false }
    // 목차 쪽 칸 차례 — 장 다음 붙임
    if (tocMarks && node.kind === "chapter") xml = `<!--kordoc-toc:${tocChapter++}-->${xml}`
    else if (tocMarks && node.kind === "attach") xml = `<!--kordoc-toc:${outline.chapters + tocAttach++}-->${xml}`
    paras.push(xml)
    prevKind = node.kind
    if (node.kind === "item") prevItemDepth = node.depth
    else if (node.kind === "chapter" && gaejosik && chapterStyle === "box") prevItemDepth = 0
  })

  // ─── 후면부 ───────────────────────────────────────
  // 끝 표시는 본문 마지막 단락 뒤, 공고문 날짜·발신명의(결문)보다 앞(스펙 (d))
  if (g.endMark && paras.length > 0) {
    const lastText = lastTextNode && (lastTextNode.kind === "item" || lastTextNode.kind === "para" || lastTextNode.kind === "attach" || lastTextNode.kind === "ref") ? lastTextNode.text : ""
    if (!hasEndMark(lastText)) {
      const st = scheme.body
      paras.push(generateParagraph("  끝.", reg.para({ align: "LEFT", lineSp: scheme.lineSp }), reg.char({ font: st.font, pt: st.pt })))
    }
  }
  if (g.noticeHead) paras.push(...buildNoticeFoot(g, noticeIds()))
  if (preset === "official" && g.docFoot) {
    const f = g.docFoot
    const approvers = (f.approvers ?? [f.drafter, f.reviewer, f.approver].filter((x): x is string => !!x)).map(splitTitleName)
    const cooperators = (f.cooperator ? f.cooperator.split(/[,、·]/).map((s) => s.trim()).filter(Boolean) : []).map(splitTitleName)
    paras.push(buildDocFootTable({
      sender: f.sender, approvers, cooperators, recipients: f.recipients,
      docNum: f.docNum, receive: f.receive, zip: f.zip, address: f.address, site: f.site,
      phone: f.phone, fax: f.fax, email: f.email, disclosure: f.disclosure,
    }, frame, isInternalApproval(g.docHead?.to)))
  }

  if (paras.length === 0) paras.push(`<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t></hp:t></hp:run></hp:p>`)
  // 섹션 첫 문단 첫 run에 페이지 설정 — 실결재도 두문표와 같은 run에 secPr·colPr을 싣는다
  // (함수로 넘긴다: 머리말·꼬리말의 "$1"·"$&" 를 치환 기호로 읽지 않게)
  paras[0] = paras[0].replace(/<hp:run charPrIDRef="\d+">/, (run) => run + generateSecPr(g, page))

  return {
    xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n<hs:sec xmlns:hs="${NS_SECTION}" xmlns:hp="${NS_PARA}">\n  ${paras.join("\n  ")}\n</hs:sec>`,
    warnings,
    scheme,
  }
}

/** 노드 텍스트·GFM 표 셀에 문자 다듬기 — HTML 표 원문(태그 속성 따옴표)은 건드리지 않는다 */
function polishNode(n: OutlineNode): OutlineNode {
  if (n.kind === "block") {
    const b = n.block
    return b.type === "table" && b.rows ? { ...n, block: { ...b, rows: b.rows.map((r) => r.map(polishGongmunText)) } } : n
  }
  return { ...n, text: polishGongmunText(n.text) }
}
