/**
 * Print Renderer — Markdown / IRBlock[] → PDF (puppeteer-core 기반).
 *
 * 흐름:
 *   blocks → markdown (blocksToMarkdown)
 *   markdown → HTML (markdown-it)
 *   HTML + 프리셋 CSS → PDF (puppeteer-core)
 *
 * puppeteer-core는 optional peer dep. 미설치 시 markdownToPdf는 명확한 에러를 던지지만
 * `renderHtml()`은 항상 동작 (외부 PDF 엔진과 결합용).
 *
 * 참조: docs/SPEC.md §1.3
 */

import { existsSync } from "fs"
import MarkdownIt from "markdown-it"
import type { Page } from "puppeteer-core"
import type { IRBlock } from "../types.js"
import { stripHtmlComments } from "../hwpx/md-comments.js"
import { foldHtmlTags } from "../shared/md-html-tags.js"
import { blocksToMarkdown } from "../table/builder.js"
import { blockImages, imageSource, type PrintImages } from "./images.js"
import { mathDrawer, mathInHtml, useMath, type DrawMath } from "./math.js"
import { useKoreanEmphasis } from "./korean-emphasis.js"
import { NOTE_CSS, noteList, noteRefsInHtml, useNotes, type Notes } from "./footnotes.js"
import { useLineRules } from "./line-rules.js"
import { KordocError, escapeHtml } from "../utils.js"
import { FIT_TABLES_SCRIPT } from "./fit-tables.js"
import { frontMatterEnd, isParenNote, taskItemText } from "../shared/md-marks.js"

// ─── 타입 ─────────────────────────────────────────

export type PrintPreset = "default" | "gov-formal" | "compact"

export interface PageMargin {
  top: string | number // mm 또는 CSS string ("20mm", "1in")
  right: string | number
  bottom: string | number
  left: string | number
}

export interface PrintOptions {
  preset?: PrintPreset
  /** 문서 제목: HTML 의 <title>, PDF 문서 정보의 제목. 주지 않으면 원고의 첫 제목 줄 */
  title?: string
  pageSize?: "A4" | "Letter"
  orientation?: "portrait" | "landscape"
  margin?: PageMargin
  /** 페이지 머리글 (HTML 허용, gov-formal 프리셋에서 자동 표시) */
  header?: string
  /** 페이지 바닥글 (HTML 허용) */
  footer?: string
  /** 워터마크 텍스트 (대각선 회색) */
  watermark?: string
  /**
   * 본문이 이름으로 가리키는 그림의 바이트: `parse()` 결과의 `images`, 또는 그림 주소를 키로 한 표. 주지 않은 그림은 이름만 남아 그려지지 않는다.
   * EMF·WMF 는 SVG 로 바꾸고 TIFF 는 그리지 못한다. blocksToPdf 는 블록이 든 그림(HWP·HWPX)을 주지 않아도 싣는다
   */
  images?: PrintImages
  /** 사용자 정의 추가 CSS */
  extraCss?: string
  /**
   * 문단 안 줄바꿈을 그 자리에서 줄을 나눠 그린다. markdownToPdf·renderHtml 은 기본 false(마크다운처럼 빈칸으로 잇는다),
   * blocksToPdf 는 기본 true: 문서에서 읽은 문단의 줄바꿈은 원본이 나눈 줄이다. parse() 의 markdown 을 넘길 때도 true 를 쓴다.
   * 켜면 네 칸 넘게 들여쓴 줄도 코드가 아니라 문단으로 읽는다
   */
  breaks?: boolean
  /**
   * 글 안의 `$…$` 를 수식으로 그린다. markdownToPdf·renderHtml 은 기본 false(가격 표기와 섞일 수 있다), blocksToPdf 는 기본 true:
   * 파서는 글자 `$` 를 `\$` 로 적는다. 블록 `$$…$$` 는 늘 수식이다(markdownToHwpx 와 같다)
   */
  inlineMath?: boolean
}

// ─── 프리셋 CSS ───────────────────────────────────

const PRESETS: Record<PrintPreset, string> = {
  default: `
    @page { size: A4; margin: 20mm; }
    body { font-family: 'Pretendard', 'Malgun Gothic', '맑은 고딕', sans-serif; font-size: 11pt; line-height: 1.6; color: #111; }
    h1 { font-size: 20pt; margin: 1em 0 0.5em; }
    h2 { font-size: 16pt; margin: 1em 0 0.4em; }
    h3 { font-size: 13pt; margin: 0.8em 0 0.3em; }
    p { margin: 0.4em 0; }
    table { border-collapse: collapse; margin: 0.6em 0; width: 100%; }
    th, td { border: 1px solid #555; padding: 4px 8px; text-align: left; vertical-align: top; }
    th { background: #f0f0f0; }
    code { background: #f5f5f5; padding: 1px 4px; border-radius: 2px; font-family: 'D2Coding', Consolas, monospace; }
    pre { background: #f5f5f5; padding: 8px; border-radius: 4px; overflow-x: auto; }
    blockquote { border-left: 3px solid #ccc; padding-left: 12px; color: #555; margin: 0.6em 0; }
    img { max-width: 100%; max-height: 95vh; }
  `,
  "gov-formal": `
    @page { size: A4; margin: 25mm 20mm; }
    body { font-family: '함초롬바탕', 'HCR Batang', 'Batang', 'Malgun Gothic', serif; font-size: 11pt; line-height: 1.7; color: #000; }
    h1 { font-size: 18pt; text-align: center; margin: 0.5em 0 1em; letter-spacing: 0.05em; }
    h2 { font-size: 14pt; margin: 1em 0 0.4em; border-bottom: 1px solid #999; padding-bottom: 2px; }
    h3 { font-size: 12pt; margin: 0.8em 0 0.3em; }
    p { margin: 0.3em 0; text-indent: 1em; }
    p:has(> img:first-child) { text-indent: 0; }
    table { border-collapse: collapse; margin: 0.8em 0; width: 100%; }
    th, td { border: 1px solid #000; padding: 5px 8px; vertical-align: top; }
    th { background: #e8e8e8; font-weight: normal; }
    blockquote { border-left: 2px solid #555; padding-left: 12px; margin: 0.6em 0; }
    img { max-width: 100%; max-height: 95vh; }
  `,
  compact: `
    @page { size: A4; margin: 10mm; }
    body { font-family: 'Pretendard', 'Malgun Gothic', sans-serif; font-size: 9pt; line-height: 1.4; color: #111; }
    h1 { font-size: 14pt; margin: 0.5em 0 0.3em; }
    h2 { font-size: 12pt; margin: 0.5em 0 0.3em; }
    h3 { font-size: 10pt; margin: 0.4em 0 0.2em; }
    p { margin: 0.2em 0; }
    table { border-collapse: collapse; margin: 0.3em 0; width: 100%; font-size: 8pt; }
    th, td { border: 1px solid #777; padding: 2px 4px; }
    th { background: #f0f0f0; }
    img { max-width: 100%; max-height: 95vh; }
  `,
}

/** 모든 프리셋 공통: 종이에서는 옆으로 밀어 볼 수 없으니 긴 코드 줄·주소·그림을 종이 폭 안에 둔다. 넘치면 브라우저가 문서 전체를 줄이고 나머지를 잘랐다 */
const FIT_CSS = `
    body { overflow-wrap: break-word; }
    pre { white-space: pre-wrap; overflow-wrap: anywhere; }
    img { max-width: 100%; }`

// ─── HTML 생성 ─────────────────────────────────

const md = new MarkdownIt({
  html: true,
  linkify: true,
  breaks: false,
})
useKoreanEmphasis(md)
useMath(md)
useLineRules(md)

// 원고 맨 앞 YAML 머리말("---⏎title: …⏎---")은 본문이 아니다: 가로줄과 제목("title: … date: …")으로 찍혔다. HWPX 생성과 같은 판정이다
md.core.ruler.after("normalize", "front_matter", state => {
  if (!state.src.startsWith("---")) return
  const lines = state.src.split("\n")
  const end = frontMatterEnd(lines)
  if (end > 0) state.src = lines.slice(end).join("\n")
})

useNotes(md)

const validateLink = md.validateLink
md.validateLink = url => validateLink(url) && !isParenNote(md.normalizeLinkText(url))
md.core.ruler.before("inline", "task_items", ({ tokens }) => {
  for (let i = 2; i < tokens.length; i++) {
    if (tokens[i].type === "inline" && tokens[i - 2].type === "list_item_open") tokens[i].content = taskItemText(tokens[i].content)
  }
})

/** 그리는 동안 규칙들이 보는 옵션 */
interface PrintEnv { breaks: boolean; math: boolean; draw: DrawMath; hasImages: boolean; image: (src: string) => string | undefined; notes?: Notes }

md.renderer.rules.image = (tokens, idx, options, env: PrintEnv, self) => {
  const token = tokens[idx], uri = env.image(token.attrGet("src") ?? "")
  if (uri) token.attrSet("src", uri)
  token.attrSet("alt", self.renderInlineAsText(token.children ?? [], options, env))
  return self.renderToken(tokens, idx, options)
}
md.renderer.rules.softbreak = (_tokens, _idx, _options, env: PrintEnv) => env.breaks ? "<br>\n" : "\n"

// Markdown can come from documents. Keep only the small HTML vocabulary emitted by
// blocksToMarkdown for merged/nested tables, underlining and sub/superscripts; render other raw tags as text.
// Image cells may point into the CLI's per-document folder images/<document>/ (#98).
// htmlCellLinks emits <a href> with a safe scheme in HTML table cells (src/html-cell-links.ts).
const SAFE_RAW_TAG = /^(?:<\/?(?:table|thead|tbody|tfoot|tr|th|td|u|sup|sub)>|<br\s*\/?>|<(?:th|td)(?: (?:colspan|rowspan)="[1-9]\d*"){1,2}>|<img src="(?:images\/(?:[^"'<>\/\s]+\/)?)?image_\d+\.\w+" alt="image">|<a href="(?:https?:|mailto:|tel:|#)[^"<>\s]*">|<\/a>)$/i
/** 원고에 쓴 표 태그의 꾸밈 속성(border·style·align)은 뺀다: 통째로 글자가 되어 표가 깨졌다. 합친 칸 수만 남긴다 */
function bareTableTag(tag: string): string {
  const m = /^<(table|thead|tbody|tfoot|tr|th|td)\s([^<>]*)>$/i.exec(tag)
  if (!m) return tag
  const spans = [...m[2].matchAll(/(?:^|\s)(colspan|rowspan)\s*=\s*["']?([1-9]\d{0,3})(?=["'\s]|$)/gi)].slice(0, 2)
  return `<${m[1]}${/^t[dh]$/i.test(m[1]) ? spans.map(s => ` ${s[1].toLowerCase()}="${s[2]}"`).join("") : ""}>`
}
/** DOCX·PDF 파서가 칸 글에 적는 그림. HTML 표 칸에서는 마크다운이 풀리지 않아 글자로 찍힌다 */
const CELL_IMAGE = /!\[image\]\(((?:images\/(?:[^"'<>()/\s]+\/)?)?image_\d+\.\w+)\)/g
/** 표 칸의 굵게·기울임·취소선(foldHtmlTags). 짝이 없어도 칸을 넘지 못한다. 문단에서는 뒤 글까지 번져 받지 않는다 */
const CELL_FORMAT_TAG = /^<\/?[bis]>$/
function sanitizeRawHtml(raw: string, env: PrintEnv, inTable = false): string {
  if (env.hasImages) raw = raw.replace(CELL_IMAGE, '<img src="$1" alt="image">')
  const safe = (found: string): string => {
    const tag = bareTableTag(found)
    if (!SAFE_RAW_TAG.test(tag)) return inTable && CELL_FORMAT_TAG.test(tag) ? tag : escapeHtml(tag)
    return tag.replace(/^<img src="([^"]*)"/i, (img, src: string) => { const uri = env.image(src); return uri ? `<img src="${uri}"` : img })
  }
  return noteRefsInHtml(env.math ? mathInHtml(raw, env.draw, safe) : raw.replace(/<[^>]*>|</g, safe), env.notes)
}
md.renderer.rules.html_block = (tokens, idx, _options, env: PrintEnv) => sanitizeRawHtml(tokens[idx].content, env, /^\s*<table[\s>]/i.test(tokens[idx].content))
md.renderer.rules.html_inline = (tokens, idx, _options, env: PrintEnv) => sanitizeRawHtml(tokens[idx].content, env)

/**
 * 용지·방향·여백 옵션을 @page 규칙으로 적는다. 프리셋 CSS 의 @page 가 page.pdf() 의 format·landscape·margin 보다 우선이라
 * 옵션만 넘기면 여백과 가로 방향은 듣지 않고 Letter 는 A4 로 짠 쪽을 줄여 담는다. 프리셋 뒤, extraCss 앞에 둔다
 */
function pageRule(options?: PrintOptions): string {
  const { pageSize, orientation, margin: m } = options ?? {}
  const size = pageSize || orientation ? ` size: ${pageSize ?? "A4"} ${orientation ?? "portrait"};` : ""
  const margin = m ? ` margin: ${[m.top, m.right, m.bottom, m.left].map(toCss).join(" ")};` : ""
  return size || margin ? `\n    @page {${size}${margin} }` : ""
}

/** <title>. 없으면 브라우저가 PDF 제목에 "about:blank" 를 적는다. 본문의 제목은 이미 이스케이프된 HTML 이라 태그만 걷고, 글이 없는 제목(그림뿐)은 건너뛴다 */
function titleTag(title: string | undefined, body: string): string {
  const line = (text: string): string => text.replace(/\s+/g, " ").trim()
  let text = title !== undefined ? line(escapeHtml(title)) : ""
  if (title === undefined) for (const m of body.matchAll(/<h[1-6](?: style="[^"]*")?>(.*?)<\/h[1-6]>/gs)) if ((text = line(m[1].replace(/<sup[^>]*><a class="note".*?<\/sup>|<[^>]*>/g, "")))) break
  return text ? `\n<title>${text}</title>` : ""
}

/**
 * Markdown 또는 IRBlock[] → HTML 문자열.
 * 외부 PDF 엔진(weasyprint, wkhtmltopdf 등)과 결합 가능.
 */
export function renderHtml(
  markdown: string,
  options?: PrintOptions,
): string {
  // 원고의 HTML 주석은 편집 메모다. 원시 태그를 글자로 바꾸는 sanitizeRawHtml 이 주석까지 "<!-- … -->" 글자로 찍었다
  // 파일 맨 앞 BOM 이 남으면 첫 줄의 머리말 "---" 과 제목 "# " 을 표지로 못 읽는다
  markdown = foldHtmlTags(stripHtmlComments(markdown.replace(/^\uFEFF/, "")))
  const preset = options?.preset ?? "default"
  // 문서에서 읽은 글의 앞 빈칸은 들여쓰기다: 네 칸을 넘으면 코드 상자로 찍히고 굵게·밑줄 표지가 글자로 남았다. HWPX 생성도 문단으로 읽는다
  md.block.ruler[options?.breaks ? "disable" : "enable"]("code")
  const env: PrintEnv = { breaks: options?.breaks === true, math: options?.inlineMath === true, draw: mathDrawer(), hasImages: !!options?.images, image: imageSource(options?.images) }
  const text = md.render(markdown, env), body = text + noteList(md, env)
  const css = PRESETS[preset] + (env.notes ? NOTE_CSS : "") + pageRule(options) + (options?.extraCss ?? "")

  const watermark = options?.watermark
    ? `<div class="watermark">${escapeHtml(options.watermark)}</div>`
    : ""
  const watermarkCss = options?.watermark
    ? `
    .watermark {
      position: fixed;
      top: 50%; left: 50%;
      transform: translate(-50%, -50%) rotate(-30deg);
      font-size: 80pt;
      color: rgba(0,0,0,0.08);
      pointer-events: none;
      z-index: 9999;
      white-space: nowrap;
    }`
    : ""

  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">${titleTag(options?.title, body)}
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data:; font-src 'self' data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>${FIT_CSS}${css}${watermarkCss}</style>
</head>
<body>
${watermark}
${body}
</body>
</html>`
}

// ─── PDF 생성 ─────────────────────────────────

/**
 * 인쇄용 Chromium 을 띄워 잠근 페이지를 준다 — print(htmlToPdf)·render(renderHtmlToPdf) 두 기동 지점 공용.
 * 페이지 글은 문서에서 온 글이라 정적 조판만 필요하다: JS 를 끄고 data:·about: 밖의 요청(원격 http·로컬 file:)은
 * 전부 막는다. v4.14.4 까지는 문서가 병합 셀·마크다운 이미지로 심은 <img onerror>·<script>·![](http://…) 가
 * 헤드리스 Chrome 에서 실행되고 밖으로 요청했다 — KORDOC_OFFLINE(assertNetworkAllowed)은 Node fetch 만 막아
 * Chromium 요청은 샜다. 기동 timeout 90초: CI(Node 22)가 부하 중 기본 30초 안에 WS 엔드포인트를 못 받아
 * 실패했다(같은 커밋 재실행은 통과한 플레이크)
 */
/**
 * Chromium 샌드박스 인자 — 기본은 샌드박스를 켠다(신뢰할 수 없는 문서의 그림·글꼴을 디코딩하므로 렌더러 탈출을 막는다).
 * root 로 도는 Linux(컨테이너)는 Chromium 이 샌드박스 기동을 거부해 끄고, 그 밖엔 KORDOC_CHROMIUM_NO_SANDBOX=1 로만 끈다
 */
export function chromiumSandboxArgs(env: NodeJS.ProcessEnv = process.env, isRootLinux = process.platform === "linux" && process.getuid?.() === 0): string[] {
  return env.KORDOC_CHROMIUM_NO_SANDBOX === "1" || isRootLinux ? ["--no-sandbox", "--disable-setuid-sandbox"] : []
}

export async function launchLockedPage(puppeteer: typeof import("puppeteer-core"), executablePath: string) {
  const browser = await puppeteer.default.launch({
    executablePath,
    headless: true,
    timeout: 90_000,
    args: chromiumSandboxArgs(),
  }).catch((err: Error) => {
    // 없는 경로·뜨지 않는 실행 파일·샌드박스를 막는 Linux(우분투 23.10 부터 기본)가 모두 "문서 처리 중 오류" 로만 보였다
    throw new KordocError(/no usable sandbox|setuid sandbox/i.test(err.message)
      ? "이 Linux 가 Chromium 샌드박스를 막아 PDF 를 만들지 못했습니다. 사용자 네임스페이스를 허용하거나, 믿을 수 있는 문서만 다룬다면 환경 변수 KORDOC_CHROMIUM_NO_SANDBOX=1 로 샌드박스를 끄세요"
      : "Chromium 을 띄우지 못해 PDF 를 만들지 못했습니다. 실행 파일이 이 PC 에서 뜨는지 확인하고, 다른 Chrome·Edge 를 쓰려면 PUPPETEER_EXECUTABLE_PATH(render 는 --browser)로 경로를 지정하세요")
  })
  try {
    const page = await browser.newPage()
    await page.setJavaScriptEnabled(false)
    await page.setRequestInterception(true)
    page.on("request", (req) => {
      if (/^(?:data|about):/i.test(req.url())) void req.continue()
      else void req.abort()
    })
    return { browser, page }
  } catch (err) {
    await browser.close()
    throw err
  }
}

/** 브라우저에 한 번에 보내는 글자 수. Chromium 은 100MiB 를 넘는 메시지를 받으면 연결을 끊고, 한 글자는 JSON 에서 6바이트까지 커진다 */
const PART_CHARS = 16 * 1024 * 1024

/** 잠근 페이지에 HTML 을 싣고 다 읽을 때까지 기다린다. 그림이 많아 큰 HTML 은 나눠 보낸다 */
export async function setPageHtml(page: Page, html: string, part = PART_CHARS): Promise<void> {
  if (html.length <= part) return page.setContent(html, { waitUntil: "load" })
  await page.evaluate(() => { document.open() })
  for (let i = 0, end: number; i < html.length; i = end) {
    end = Math.min(i + part, html.length)
    // 두 칸짜리 글자(그림 글자·드문 한자)의 가운데서 자르지 않는다
    if (end < html.length && /[\ud800-\udbff]/.test(html[end - 1])) end--
    await page.evaluate(s => { document.write(s) }, html.slice(i, end))
  }
  await page.evaluate(() => { document.close() })
  for (const until = Date.now() + 60_000; await page.evaluate(() => document.readyState) !== "complete";) {
    if (Date.now() > until) throw new KordocError("문서가 커서 브라우저가 60초 안에 다 읽지 못했습니다. 그림을 줄이거나 문서를 나눠 만드세요")
    await new Promise(done => setTimeout(done, 50))
  }
}

/**
 * puppeteer-core로 HTML → PDF 변환.
 * 환경에 Chromium 실행 파일 필요 (PUPPETEER_EXECUTABLE_PATH 환경변수 또는 자동 감지).
 */
async function htmlToPdf(html: string, options?: PrintOptions): Promise<Buffer> {
  let puppeteer: typeof import("puppeteer-core")
  try {
    puppeteer = await import("puppeteer-core")
  } catch {
    throw new KordocError(
      "PDF 생성에 puppeteer-core가 필요합니다. 설치: npm install puppeteer-core",
    )
  }

  const executablePath =
    process.env.PUPPETEER_EXECUTABLE_PATH ?? findChromiumPath()
  if (!executablePath) {
    throw new KordocError(
      "Chromium 실행 파일을 찾을 수 없습니다. PUPPETEER_EXECUTABLE_PATH 환경변수를 설정하세요.",
    )
  }

  const { browser, page } = await launchLockedPage(puppeteer, executablePath)
  try {
    // puppeteer 25 부터 setContent 의 waitUntil 에서 networkidle0 이 빠짐. 같은 의미
    // (연결 0개가 500ms 유지)를 waitForNetworkIdle 로.
    await setPageHtml(page, html)
    await page.waitForNetworkIdle({ idleTime: 500, concurrency: 0 })
    await page.evaluate(FIT_TABLES_SCRIPT)

    const margin = options?.margin
    const pdf = await page.pdf({
      format: options?.pageSize ?? "A4",
      landscape: options?.orientation === "landscape",
      printBackground: true,
      // 제목 줄(h1~h6)로 책갈피를 만든다
      outline: true,
      margin: margin
        ? {
            top: toCss(margin.top),
            right: toCss(margin.right),
            bottom: toCss(margin.bottom),
            left: toCss(margin.left),
          }
        : undefined,
      displayHeaderFooter: !!(options?.header || options?.footer),
      headerTemplate: options?.header ?? "<div></div>",
      footerTemplate:
        options?.footer ??
        '<div style="font-size:8pt;width:100%;text-align:center;color:#777;"><span class="pageNumber"></span>/<span class="totalPages"></span></div>',
    })
    return Buffer.from(pdf)
  } finally {
    await browser.close()
  }
}

function toCss(v: string | number): string {
  return typeof v === "number" ? `${v}mm` : v
}

/** Windows/Mac/Linux의 일반적 Chrome 경로 자동 감지 */
export function findChromiumPath(): string | null {
  // 사용자가 명시 안 했으면 OS 표준 경로 시도
  // Windows
  const win = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    process.env.LOCALAPPDATA + "\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ]
  // Mac
  const mac = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ]
  // Linux
  const linux = ["/usr/bin/google-chrome", "/usr/bin/chromium-browser", "/usr/bin/chromium"]

  const candidates =
    process.platform === "win32" ? win : process.platform === "darwin" ? mac : linux

  for (const p of candidates) {
    if (p && existsSync(p)) return p
  }
  return null
}

/** Markdown → PDF (Buffer). */
export async function markdownToPdf(
  markdown: string,
  options?: PrintOptions,
): Promise<Buffer> {
  const html = renderHtml(markdown, options)
  return htmlToPdf(html, options)
}

/** IRBlock[] → PDF (Buffer). */
export async function blocksToPdf(
  blocks: IRBlock[],
  options?: PrintOptions,
): Promise<Buffer> {
  const markdown = blocksToMarkdown(blocks)
  return markdownToPdf(markdown, { ...options, breaks: options?.breaks ?? true, inlineMath: options?.inlineMath ?? true, images: options?.images ?? blockImages(blocks) })
}
