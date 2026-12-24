/**
 * 문서 파일 단위 PII 마스킹 — 본문 마크다운만이 아니라 파일 안 모든 글자 저장소를 가린다.
 *
 * 흐름: parse → 마크다운 탐지(표 머리글 문맥 포함, 리포트·리터럴용) → 컨테이너 직접 수술
 *   - HWPX: 모든 XML 의 <hp:p> 문단(본문·표·중첩표·글상자·머리말/꼬리말·각주/미주·캡션·메모),
 *     그 밖의 텍스트 노드·속성값(필드 명령·개체 설명·content.hpf 메타데이터), Preview/PrvText.txt,
 *     미리보기 이미지(빈 이미지로 교체)            → redact-hwpx.ts
 *   - HWP5: BodyText 전 레코드(PARA_TEXT 문단 + 필드·개체 설명 문자열), DocInfo, PrvText,
 *     \x05HwpSummaryInformation(제목=첫 줄·작성자), Scripts·기타 스트림, PrvImage   → redact-hwp5.ts
 *   - 그 외 포맷(PDF·DOCX·XLSX·HWP3·이미지…): 원본 파일은 건드리지 않고 마스킹된 마크다운만
 *
 * 왜 patchHwpx/patchHwp(마크다운 편집 역반영)를 쓰지 않나: 그 경로는 마크다운에 없는 곳(머리말·각주·
 * 미리보기·메타데이터)을 못 가리고, 매핑 실패 문단(강제 줄바꿈·표 개수 불일치·탭 포함 HWP5 문단)은
 * 원문을 남긴 채 skip 한다. 여기서는 같은 길이 글자 치환만 하므로 문단 구조·run·글자모양이 그대로다.
 *
 * 마스킹 뒤 결과를 두 갈래로 다시 검사해 남은 PII(residual)를 보고한다 — 0 이 아니면 호출자가 실패로
 * 다뤄야 한다. (1) 결과 파일을 같은 컨테이너 검사기로 훑기(가리지 못한 OLE 개체·압축 메타데이터 포함),
 * (2) 결과 파일을 파서로 다시 읽은 본문에 탐지 룰·본문에서 찾은 값이 남았는지 — 컨테이너 검사기와
 * 독립된 경로라 문단 조립·마스킹 splice 의 결함도 드러난다. 리포트에는 원본 PII 를 담지 않는다(masked 만).
 */

// 본문 마크다운만 쓴다: 쪽별 마크다운은 짓지 않는다 (markdown 은 parse 와 같다)
import { parseWithoutPages as parse } from "./parse.js"
import { detectFormat, detectZipFormat, detectOle2Format } from "./detect.js"
import { redactMarkdown, normalizeForDetect, mdMarkerRanges, DEFAULT_REDACT_RULES, type RedactHit, type RedactOptions, type RedactRule } from "./redact.js"
import { sharedPiiModel, type PiiModel, type PiiModelOptions } from "./redact-model.js"
import { literalsFromMarkdown, findLiterals, type Literal, type ScrubCtx, type RedactFileHit } from "./redact-scrub.js"
import { crossCellPii, brokenPii } from "./redact-cells.js"
import { markdownTableRows } from "./redact-table.js"
import { scrubHwpx, type KnownEntryText } from "./redact-hwpx.js"
import { withKnownEntryTexts } from "./hwpx/parser.js"
import { scrubHwp5 } from "./redact-hwp5.js"
import { redactKeepMatcher } from "./redact-keep.js"
import { KordocError } from "./utils.js"
import type { ParseWarning } from "./types.js"

export type { RedactFileHit, RedactWhere } from "./redact-scrub.js"

export interface RedactDocumentOptions extends RedactOptions {
  /** 파일 경로 (파서 힌트 — 확장자·OCR 캐시) */
  filePath?: string
  /** 탐지만 하고 결과 파일 바이트를 만들지 않는다 */
  dryRun?: boolean
  /**
   * 인명·주소를 학습 모델(schift-ko-pii-ax-v1, redact-model.ts)로도 찾는다 — true·옵션이면 공용 모델을(처음 한 번 받아)
   * 열고, loadPiiModel() 로 연 모델을 넘겨도 된다. 켜면 rules 에 name·address 가 없어도 더한다. 본문 마크다운에서 찾은
   * 값은 사전 룰 값과 똑같이 리터럴로 파일 전체(머리말·미리보기·메타데이터)에 퍼진다
   */
  model?: boolean | PiiModelOptions | PiiModel
}

export interface RedactDocumentResult {
  /** 세분화 포맷 (hwpx·hwp·pdf·docx·xlsx …) */
  format: string
  /** 마스킹된 원본 형식 파일 — HWPX/HWP 만. 그 외 포맷·dryRun 은 undefined */
  data?: Uint8Array
  /** HWPX/HWP 결과 파일이 원본과 다른가 (가림·미할당 영역 비움 포함) — 다를 때만 저장할 가치가 있다 */
  changed: boolean
  /** 마스킹된 본문 마크다운 (모든 포맷) */
  markdown: string
  /** 본문 마크다운 기준 탐지 (index 는 마크다운 오프셋) */
  markdownHits: RedactHit[]
  /** 파일 안에서 실제로 가린 곳 (HWPX/HWP) — 같은 값이 본문·미리보기·메타데이터에 있으면 각각 1건 */
  fileHits: RedactFileHit[]
  /** 마스킹 결과를 다시 훑어 남은 PII (결과 파일 컨테이너 + 재파싱 본문) — 비어 있어야 정상 */
  residual: RedactFileHit[]
  /** 글자가 있을 자리인데 검사하지 못한 파트·결과 재파싱 실패, PDF 등에서 글을 읽지 못한 쪽. 비어 있어야 정상 (잔존과 같은 실패) */
  unscanned: string[]
  /** 검사하지 못한 부분·주의 사항 (이미지 속 글자 등) */
  warnings: string[]
  /** keep 을 줬을 때: 본문 마크다운에서 걸렸지만 남길 글이라 가리지 않은 곳 수 */
  kept?: number
}

// ─── 진입점 ──────────────────────────────────────────

async function resolveModel(m: RedactDocumentOptions["model"]): Promise<PiiModel | undefined> {
  if (!m) return undefined
  if (typeof m === "object" && "detect" in m) return m
  return sharedPiiModel(m === true ? undefined : m)
}

/** 모델을 켜면 인명·주소 룰도 켠다 — 모델 스팬은 그 룰 자리에서만 쓰인다 */
function withModelRules(rules: readonly RedactRule[], on: boolean): readonly RedactRule[] {
  if (!on) return rules
  const out = [...rules]
  for (const r of ["name", "address"] as const) if (!out.includes(r)) out.push(r)
  return out
}

/** 세분화 포맷 판정 — ZIP·OLE 내부 구조까지 (PPTX·XLS 를 hwpx·hwp 로 오인하지 않게) */
async function preciseFormat(buffer: ArrayBuffer): Promise<string> {
  let format: string = detectFormat(buffer)
  if (format === "hwpx") { const z = await detectZipFormat(buffer); if (z !== "unknown") format = z }
  else if (format === "hwp") { const o = detectOle2Format(buffer); if (o !== "unknown") format = o }
  return format
}

/**
 * 문서 한 건을 마스킹한다. HWPX/HWP 는 원본 서식 그대로 같은 길이 글자 치환한 파일 바이트를,
 * 그 외 포맷은 마스킹된 마크다운만 돌려준다 (원본 파일은 수정하지 않음 — warnings 에 명시).
 */
export async function redactDocument(input: ArrayBuffer | Uint8Array, options?: RedactDocumentOptions): Promise<RedactDocumentResult> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const model = await resolveModel(options?.model)
  const rules = withModelRules(options?.rules ?? DEFAULT_REDACT_RULES, !!model)
  const maskChar = options?.maskChar ?? "●"
  const format = await preciseFormat(buffer)

  const parsed = await parse(buffer, { reflowPages: false, ...(options?.filePath ? { filePath: options.filePath } : {}) })
  // KordocError 라야 MCP·CLI 가 까닭(암호 HWP·HWP3 안내 등)을 그대로 보인다(일반 Error 는 "문서 처리 중 오류" 로 뭉개졌다)
  if (!parsed.success) throw new KordocError(`파싱 실패: ${parsed.error}`)
  // 이미지 data URI 줄은 마스킹 대상이 아니라 모델에도 넣지 않는다 (같은 길이 공백으로 — 오프셋 유지)
  const modelSpans = model
    ? await model.detect(parsed.markdown.split("\n").map((l) => l.includes("data:image/") ? " ".repeat(l.length) : l).join("\n"))
    : undefined
  // 남길 글은 본문 탐지·파일 수술·재검사 모두에서 뺀다 (가린 뒤 되살리지 않는다: 미리보기·머리말 같은 곳까지 같은 기준)
  const keep = redactKeepMatcher(options?.keep)
  const md = redactMarkdown(parsed.markdown, { rules, maskChar, modelSpans, keep: options?.keep })
  const roads = new Map<string, Map<string, Literal>>()
  const mdCtx: ScrubCtx = { rules, maskChar, literals: literalsFromMarkdown(parsed.markdown, md.hits, roads), roads, ...(keep ? { keep, keepList: options!.keep } : {}) }
  const lit = maskLiterals(md.text, mdCtx)
  const split = maskSplitRows(lit.text, mdCtx)
  const extra = splitLiterals(lit.text, split.hits, mdCtx.literals)
  let ctx: ScrubCtx = extra.length ? { ...mdCtx, literals: [...mdCtx.literals, ...extra] } : mdCtx
  const more = extra.length ? maskLiterals(split.text, { ...mdCtx, literals: extra }) : { text: split.text, hits: [] }
  const base = {
    format, markdown: more.text, markdownHits: [...md.hits, ...lit.hits, ...split.hits, ...more.hits].sort((a, b) => a.index - b.index),
    ...(keep ? { kept: md.kept ?? 0 } : {}),
  }

  if (format === "hwpx" || format === "hwp") {
    // HWPX 는 가리기가 결과 XML 글을 적어 두고 재검사가 그 글을 쓴다 (같은 엔트리를 다시 풀고 읽지 않게)
    const texts = new Map<string, KnownEntryText>()
    const scrub = (data: Uint8Array, mode: "mask" | "check") => format === "hwpx" ? scrubHwpx(data, ctx, mode, texts) : scrubHwp5(data, ctx, mode)
    const found = new Map<string, Literal>()
    ctx = { ...ctx, found } // 가리기·재검사가 같은 맥락을 쓴다 (짧은 글 탐지 기억이 맥락마다 따로라서)
    let r = await scrub(bytes, "mask")
    // 파일 안에서만 찾은 값(머리말·미리보기 글처럼 이름표가 그 자리에만 있는 번호)도 리터럴로 더해 다시 본다: 미리보기만 가리고 같은
    // 값이 든 본문 칸은 그대로 두면서 잔존 0 으로 끝나던 것
    const known = new Set(ctx.literals.map((l) => l.norm))
    const fresh = [...found.values()].filter((l) => !known.has(l.norm))
    if (fresh.length > 0) ctx = { ...ctx, literals: [...ctx.literals, ...fresh] }
    // 마스킹 결과를 같은 탐지기로 다시 훑는다 — 손대지 못한 파트가 있으면 여기서 드러난다
    let check = await scrub(r.data, "check")
    if (fresh.length > 0 && check.hits.length > 0) {
      const again = await scrub(r.data, "mask")
      if (again.hits.length > 0) {
        r = { ...again, hits: [...r.hits, ...again.hits], warnings: [...new Set([...r.warnings, ...again.warnings])], unscanned: [...new Set([...r.unscanned, ...again.unscanned])] }
        check = await scrub(r.data, "check")
      }
    }
    const spread = maskLiterals(base.markdown, { ...ctx, literals: fresh })
    if (spread.hits.length > 0) {
      base.markdown = spread.text
      base.markdownHits = [...base.markdownHits, ...spread.hits].sort((a, b) => a.index - b.index)
    }
    const residual = [...check.hits]
    const unscanned = [...r.unscanned]
    // 파서 경로 교차 검증 — 결과 파일을 다시 읽은 본문. 바뀐 게 없으면 원본 본문 그대로라 다시 읽지
    // 않는다 (본문에서 찾은 PII 를 파일에서 하나도 못 가렸다면 여기서 전부 잔존으로 드러난다)
    if (r.data === bytes) residual.push(...markdownLeftovers(parsed.markdown, ctx))
    else {
      // HWPX 구역은 가리기가 적어 둔 결과 글을 쓴다 (다시 풀고 읽지 않게, 글은 같다)
      const copy = r.data.buffer.slice(r.data.byteOffset, r.data.byteOffset + r.data.byteLength) as ArrayBuffer
      // 재검사가 결과 파일 바이트와 맞춰 본(verified) 글만 쓴다
      const verified = new Map([...texts].flatMap(([name, t]): Array<[string, string]> => (t.verified ? [[name, t.text]] : [])))
      const re = await parse(format === "hwpx" ? withKnownEntryTexts(copy, verified) : copy, { reflowPages: false })
      texts.clear()
      if (re.success) residual.push(...markdownLeftovers(re.markdown, ctx))
      else unscanned.push(`결과 파일 재파싱 실패 (${re.error}) — 결과 본문을 검증하지 못했습니다`)
    }
    return {
      ...base,
      data: options?.dryRun ? undefined : r.data,
      changed: r.data !== bytes,
      fileHits: r.hits,
      residual,
      unscanned,
      warnings: r.warnings,
    }
  }

  const warnings = [
    `${format} 원본 파일은 수정하지 않습니다 — 마스킹된 마크다운만 만듭니다. 원본의 텍스트 레이어·이미지·메타데이터에는 PII 가 그대로 남습니다.`,
  ]
  const read = parserGaps(parsed.warnings ?? [], format)
  warnings.push(...read.warnings)
  if (format === "pdf") warnings.push("PDF 를 공개하려면 PDF 편집기의 가림(redaction) 기능으로 텍스트를 실제로 지우거나, 마스킹된 마크다운으로 새 문서를 만드세요.")
  return { ...base, changed: false, fileHits: [], residual: markdownLeftovers(more.text, ctx), unscanned: read.unscanned, warnings }
}

/** 글을 빠뜨리지 않는 파서 알림 (그림 추출 안 함, 같은 파트 다시 안 읽음, 격자 밖 글을 합침 등) */
const NO_TEXT_LOST_RE = /그림은 추출하지|다시 읽지 않았|합쳤습니다|줄였습니다|순번을|해상도를 축소/

/**
 * 파서가 못 읽었다고 알린 곳. 글이 있는데 읽지 못한 쪽·표·개체는 개인정보도 검사하지 못했으므로 미검사(unscanned)로, 그림 속 글·뺀 머리말 같은
 * 나머지 알림은 주의 사항으로 낸다. 종전엔 파서 경고를 읽지 않아 스캔뿐인 PDF 가 "0건"·exit 0 으로 끝났다. 같은 알림은 쪽 번호를 모아 한 줄로
 */
function parserGaps(list: readonly ParseWarning[], format: string): { unscanned: string[]; warnings: string[] } {
  const groups = new Map<string, { gap: boolean; pages: number[] }>()
  let ocr = false
  for (const w of list) {
    const gap = w.code === "NEEDS_OCR" || w.code === "OCR_FAILED" || w.code === "UNSUPPORTED_ELEMENT"
      || ((w.code === "PARTIAL_PARSE" || w.code === "TRUNCATED_TABLE") && !NO_TEXT_LOST_RE.test(w.message))
    if (!gap && w.code !== "SKIPPED_IMAGE" && w.code !== "HIDDEN_TEXT_FILTERED" && w.code !== "PARTIAL_PARSE" && w.code !== "MALFORMED_XML") continue
    if (w.code === "NEEDS_OCR") ocr = true
    // 다시 파싱하라는 안내(ocr: true·charts)는 가리기에 없는 옵션이라 뺀다
    const text = w.code === "NEEDS_OCR" ? `글자를 읽지 못한 쪽: ${w.message.split(/: (?:OCR|텍스트 레이어)/)[0]}`
      : w.message.replace(/ \(\d+쪽[^)]*charts[^)]*\)$/, "").replace(/\(그림\/차트\/도장 내용 누락 가능.*\)/, "(그림 속 글자는 검사하지 못함)")
    const g = groups.get(text) ?? { gap, pages: [] }
    groups.set(text, g)
    if (w.page !== undefined && (format === "pdf" || format === "pptx") && !g.pages.includes(w.page)) g.pages.push(w.page)
  }
  const lines = (gap: boolean): string[] => [...groups].filter(([, g]) => g.gap === gap)
    .map(([text, { pages }]) => (pages.length ? `${text} (${pages.slice(0, 10).join(", ")}쪽${pages.length > 10 ? ` 외 ${pages.length - 10}쪽` : ""})` : text))
  return {
    unscanned: lines(true),
    warnings: [...lines(false), ...(ocr ? ["글자층이 없는 쪽은 OCR 모델을 받아 두면(kordoc check-ocr-models) 읽어서 가립니다"] : [])],
  }
}

/**
 * 본문에서 찾은 값이 문맥 없이 또 나오는 자리까지 마크다운에서 가린다 — 파일 수술의 리터럴과 같은 기준
 * ("| 성명 |" 열에서 찾은 이름이 본문에 맨이름으로 다시 나오는 경우). 이미지 data URI 줄은 건드리지 않는다
 */
function maskLiterals(markdown: string, ctx: ScrubCtx): { text: string; hits: RedactHit[] } {
  if (ctx.literals.length === 0) return { text: markdown, hits: [] }
  const hits: RedactHit[] = []
  let offset = 0
  const lines = markdown.split("\n").map((line) => {
    const at = offset
    offset += line.length + 1
    if (line.includes("data:image/")) return line
    const found = findLiterals(normalizeForDetect(line), ctx.literals)
    if (found.length === 0) return line
    let out = ""
    let cursor = 0
    for (const { index, lit } of found) {
      // 남길 글이 덮는 자리의 리터럴은 둔다 (파일 쪽 findPii 와 같은 기준)
      if (ctx.keep?.(line.slice(index, index + lit.norm.length), line, index)) continue
      let masked = ""
      for (let k = 0; k < lit.norm.length; k++) masked += lit.masked[k] !== lit.value[k] ? ctx.maskChar : line[index + k]
      out += line.slice(cursor, index) + masked
      cursor = index + lit.norm.length
      hits.push({ rule: lit.rule, masked, index: at + index, length: lit.norm.length })
    }
    return out + line.slice(cursor)
  })
  return { text: lines.join("\n"), hits }
}

/** 마스킹 결과 본문에 남은 PII — 탐지 룰 + 원본 본문에서 찾은 값(리터럴) 그대로 */
function markdownLeftovers(markdown: string, ctx: ScrubCtx): RedactFileHit[] {
  // 남길 글은 본문 탐지와 같이 뺀다
  const out: RedactFileHit[] = redactMarkdown(markdown, { rules: ctx.rules, maskChar: ctx.maskChar, ...(ctx.keepList ? { keep: ctx.keepList } : {}) }).hits
    .map((h) => ({ rule: h.rule, masked: h.masked, part: "(결과 본문 재파싱)", where: "body" as const }))
  for (const { index, lit } of findLiterals(normalizeForDetect(markdown), ctx.literals)) {
    if (ctx.keep?.(markdown.slice(index, index + lit.norm.length), markdown, index)) continue
    if (!out.some((h) => h.masked === lit.masked)) out.push({ rule: lit.rule, masked: lit.masked, part: "(결과 본문 재파싱)", where: "body" })
  }
  for (const h of maskSplitRows(markdown, ctx).hits) out.push({ rule: h.rule, masked: h.masked, part: "(결과 본문 재파싱)", where: "table" })
  return out
}

/** 마크다운 조각 여럿을 이은 글: 인라인 표지는 빼고 조각 사이는 가상 공백 (at: 글 자리 → 마크다운 자리, 가상 공백은 -1) */
function joinParts(markdown: string, parts: ReadonlyArray<[number, number]>): { text: string; at: number[]; gaps: number[] } {
  const at: number[] = [], gaps: number[] = []
  let text = ""
  parts.forEach(([a, b], i) => {
    if (i) { gaps.push(text.length); text += " "; at.push(-1) }
    const part = markdown.slice(a, b)
    if (!/[*_~<\\]/.test(part)) { for (let k = a; k < b; k++) at.push(k); text += part; return }
    let from = 0
    const keep = (to: number): void => { for (let k = from; k < to; k++) at.push(a + k); text += part.slice(from, Math.max(from, to)) }
    for (const [s, e] of mdMarkerRanges(part)) { keep(s); from = Math.max(from, e) }
    keep(part.length)
  })
  return { text, at, gaps }
}

/**
 * 한 문단이 줄바꿈으로 이어진 자리(워드 강제 줄바꿈, 1열 표를 글 줄로 푼 것): 앞줄 끝과 뒷줄 머리. 줄 단위 탐지는 "900101-⏎1234568" 을
 * 보지 못한다. 번호가 이어질 만한 자리만 (표·이미지 줄은 제외)
 */
function lineJoints(markdown: string): Array<Array<[number, number]>> {
  const out: Array<Array<[number, number]>> = []
  for (const m of markdown.matchAll(/(?<=[0-9A-Za-z０-９@＠\-－–)]) *\n(?=[0-9A-Za-z０-９@＠\-－–.(])/g)) {
    const nl = markdown.indexOf("\n", m.index)
    const a = Math.max(markdown.lastIndexOf("\n", nl - 1) + 1, nl - 80)
    const end = markdown.indexOf("\n", nl + 1)
    const b = Math.min(end < 0 ? markdown.length : end, nl + 81)
    const near = markdown.slice(a, b)
    if (!/[\d０-９@＠]/.test(near) || /\||<\/?t|data:image\//.test(near)) continue
    out.push([[a, m.index], [nl + 1, b]])
  }
  return out
}

/**
 * 표 칸에 나눠 적은 번호에서 가린 칸 조각(주민등록번호 뒷자리 "1234567" 등). 리터럴로 파일 전체에 퍼뜨린다. 미리보기 글처럼 칸이
 * 한 행으로 이어 보이지 않는 자리에서도 가리고, 재검사가 남은 조각을 잔존으로 보고한다. 영숫자 6개 이상인 조각만
 * (literalsFromMarkdown 과 같은 기준: 짧은 조각은 흔한 숫자). 줄이 바뀐 전자우편은 조각이 흔한 낱말일 수 있어("info.center@⏎…") 이은 주소
 * 하나로 둔다. markdown 은 가리기 전 글, hits 는 maskSplitRows 결과
 */
function splitLiterals(markdown: string, hits: readonly RedactHit[], have: readonly Literal[]): Literal[] {
  const out = new Map<string, Literal>()
  const known = new Set(have.map((l) => l.norm))
  for (const h of hits) {
    const value = markdown.slice(h.index, h.index + h.length)
    if (h.rule === "email") {
      const join = (t: string): string => t.replace(/<br\s*\/?>|\s+/gi, "")
      const norm = normalizeForDetect(join(value))
      if (join(value).length === join(h.masked).length && !known.has(norm)) out.set(norm, { norm, value: join(value), masked: join(h.masked), rule: h.rule })
      continue
    }
    for (const m of normalizeForDetect(value).matchAll(/[0-9A-Za-z]{6,}/g)) {
      const at = m.index as number
      const piece = value.slice(at, at + m[0].length)
      const masked = h.masked.slice(at, at + m[0].length)
      if (masked === piece || known.has(m[0]) || out.has(m[0])) continue
      out.set(m[0], { norm: m[0], value: piece, masked, rule: h.rule })
    }
  }
  return [...out.values()]
}

/** 표 칸에 나눠 적은 번호와 줄이 바뀐 번호. 파일 수술(crossCellPii·brokenPii)과 같은 기준으로 본문 마크다운에서도 가린다 */
function maskSplitRows(markdown: string, ctx: ScrubCtx): { text: string; hits: RedactHit[] } {
  const chars = markdown.split("")
  const hits: RedactHit[] = []
  const apply = (found: readonly RedactHit[], at: readonly number[]): void => {
    for (const h of found) {
      const span = at.slice(h.index, h.index + h.length).filter((k) => k >= 0)
      for (let k = 0; k < h.length; k++) {
        const j = at[h.index + k]
        if (j >= 0 && h.masked[k] !== markdown[j]) chars[j] = ctx.maskChar
      }
      const start = span[0], end = span[span.length - 1] + 1
      hits.push({ rule: h.rule, masked: chars.slice(start, end).join(""), index: start, length: end - start })
    }
  }
  for (const row of markdownTableRows(markdown)) {
    const cells = row.map((c) => ({ ...joinParts(markdown, c.parts), header: c.header }))
    const found = crossCellPii(cells, ctx)
    if (found.length) apply(found, cells.flatMap((c, i) => (i ? [-1, ...c.at] : c.at)))
    cells.forEach((c, i) => { if (c.gaps.length) apply(brokenPii(c, cells[i - 1]?.text ?? "", ctx), c.at) })
  }
  for (const parts of lineJoints(markdown)) {
    const m = joinParts(markdown, parts)
    apply(brokenPii(m, "", ctx), m.at)
  }
  return hits.length ? { text: chars.join(""), hits } : { text: markdown, hits }
}
