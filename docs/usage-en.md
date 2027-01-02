# Usage guide

[README](../README-EN.md) · [한국어](usage.md) · [Benchmarks](benchmarks-en.md)

Full parsing options, CLI commands, MCP tools and API reference. See the README for a quick start and recent updates.

## ⚡ Install

All you need is Node.js 20+ (macOS / Linux / Windows).

### AI agent integration (MCP) — 30 seconds

```bash
npx -y kordoc setup
```

Pick your installed AI client (Claude Desktop · Cursor · Claude Code · Windsurf · VS Code · Gemini CLI · Zed · Antigravity · Codex · Rovo CLI) and the settings are written for you. Restart it and the [20 document tools](#-mcp-server) are on.

For Rovo CLI, the wizard registers kordoc in `~/.rovo/mcp.json` using stdio.

### Agent skills · Claude Code plugin

The agent-agnostic listing is [`.agents/plugins/marketplace.json`](../.agents/plugins/marketplace.json). Claude Code:

```
/plugin marketplace add chrisryugj/kordoc
/plugin install kordoc@kordoc
```

Codex: `codex plugin marketplace add chrisryugj/kordoc`, then `codex plugin add kordoc@kordoc`.
The Claude plugin provides the [KorDoc skill](../plugins/kordoc/README.md) only. The Codex plugin registers both the skill and a local MCP server.
The skill turns on by itself for `.hwp`/`.hwpx` files and official-document requests.

### Library · CLI

```bash
npm install kordoc        # CLI only? no install needed: npx kordoc <file>
```

PDF and OCR dependencies are installed by default (`--omit=optional` slims the install but drops PDF and OCR). Only PDF print rendering (`markdownToPdf`) needs `puppeteer-core` installed separately.

Embedding kordoc as a library in an app (Electron etc.): the only required packages `import "kordoc"` actually loads are `jszip` and `markdown-it` (`cfb` and the XML parser wasm are bundled). `@modelcontextprotocol/sdk` (plus the 92 packages, about 11MB, it pulls in such as express and hono), `commander` and `zod` serve only `kordoc mcp` and the CLI, so they can be left out of an app installer. Optional dependencies (`sharp`, `onnxruntime-node`, `@huggingface/tokenizers`, `@hyzyla/pdfium`) can be dropped for the features you do not use (PNG render, OCR). The PDF engine (hayro wasm) ships inside the package. The MCP SDK is not an optional dependency because, as in #99 below, npm drops optional dependencies together when one of them fails to install, which would remove the MCP server entirely.

<details>
<summary>Troubleshooting</summary>

- **`MODULE_NOT_FOUND` / `Cannot find module ...\dist\cli.js`** — a broken global install is lingering.
  ```powershell
  npm uninstall -g kordoc
  npx -y kordoc@latest setup
  ```
- **PowerShell `npx.ps1 … PSSecurityException`** — PowerShell's default policy. Run `npx -y kordoc setup` in cmd, or `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` and reopen PowerShell.
- **Antivirus quarantines `dist\chunk-*.js` and the MCP server fails with `EPERM` / `ERR_MODULE_NOT_FOUND`** (#223): Kaspersky has been reported to flag the chunk holding the equation conversion table as `HEUR:Exploit.MSOffice.CVE-2017-11882`. That file only holds the table and functions that turn Hangul equation commands into LaTeX. Add the kordoc install folder to the antivirus exclusions and reinstall. When installed from the Claude desktop app (MSIX), `%APPDATA%\npm\node_modules` actually lives under `%LOCALAPPDATA%\Packages\Claude_<id>\LocalCache\Roaming\npm\node_modules`; the exclusion only takes effect on that path.
- **PNG rendering / image OCR fail with `MISSING_DEPENDENCY` (sharp) on network-restricted linux/x64** (#99) — onnxruntime's CUDA download failed and took sharp with it.
  ```bash
  ONNXRUNTIME_NODE_INSTALL=skip npx -y kordoc@^4 <command> ...
  ```
- **Air-gapped networks** — see [Security](#-security).

</details>

---

## 🚀 Quick Start

### Parse a document

```typescript
import { parse } from "kordoc"
import { readFileSync } from "fs"

const result = await parse(readFileSync("business-plan.hwpx"))   // a file path string works too

if (result.success) {
  result.markdown   // markdown
  result.blocks     // IRBlock[] structured data
  result.metadata   // { title, author, createdAt, pageMode, ... }
  result.pages      // [{ pageNumber, markdown }] per-page body
}
```

- `pages` appears only for formats whose blocks carry page numbers (HWP · HWPX · PDF; XLS(X): one sheet = one page; PPT · PPTX: one slide = one page; DOCX: the pages Word laid out when it saved the file). A DOCX gets page numbers only when the page count from its rendered page break markers (`w:lastRenderedPageBreak`) equals `Pages` in `docProps/app.xml`; without markers (files not saved by Word) or on a mismatch it omits the field.
- Page-boundary reliability is `metadata.pageMode`: `"layout"` (real pages from the typesetting cache) / `"section"` (section approximation) / `"reflow"` (pages counted after re-flowing the lines of sections without a typesetting cache, `reflowPages` on by default, see the table below).

**Parse options** (`parse(buffer, options)` · CLI flag)

| Option | CLI | Description |
| --- | --- | --- |
| `pages` | `-p, --pages` | `"1-3"` · `"1,3,5-7"` · `[1, 5, 10]` · `5` (one page). A range may also use a tilde (`"1~3"`) or an en dash (U+2013), and a number may carry the Korean page suffix "쪽"/"페이지" (`"1-3쪽"`). A part with any other trailing text (`"1-3abc"`) is rejected (`success: false`; MCP, CLI and `renderDocument` follow the same rule). Real pages for PDF and Hancom-saved files, section approximation without a typesetting cache. DOCX: the pages Word laid out (no filtering when the document has no page numbers) |
| `ocr` | `--ocr-mode <mode>` | default: scanned pages + text in large images (when the model is cached) · `true`: + small images and logos (~18MB model auto-download) · `"force"`: every page · `false`: off · function: external OCR · images embedded in HWP/HWPX are read only with `true`, `"force"` or a function (default: source text only; images in DOCX and other formats are not covered) |
| `ocrLines` | `--ocr-lines` · `--ocr-lines-all` | built-in OCR lines (box, confidence) as `result.ocrLines` (PDF, images). `"all"` also lists lines dropped for low confidence with `dropped: true` — see [OCR lines and models](#ocr-lines-and-models) |
| `ocrLineCandidates` | `--ocr-line-candidates <n>` | extends `ocrLines` — up to n (1–5) ranked readings from the recognizer per line as `candidates: [{ text, probability }]`. Used with `ocrLines` — see [OCR lines and models](#ocr-lines-and-models) |
| `ocrChars` | `--ocr-chars [n]` | extends `ocrLines` — per-character confidence and box per line as `chars: [{ text, box, confidence }]`; with `n` (1–5), up to n alternatives per character as `alternatives`. Used with `ocrLines` — see [OCR lines and models](#ocr-lines-and-models) |
| `pageImages` | `--page-images png\|webp\|watermark-reduced` | returns page images as `result.pageImages` (PDF, images). `true` / `"png"`: PNG, `"webp"`: lossless WebP, `"watermark-reduced"`: PNG with watermarks lightened. Works with `ocr: false`. See [OCR lines and models](#ocr-lines-and-models) |
| `ocrWatermark` | `--ocr-watermark` | experimental, off by default. Lightens watermarks in the full-page OCR input of scanned PDFs and images. It does not turn OCR on (`ocr: true` or `--ocr-mode on`). The original images and `pageImages` stay unchanged. Pale text and artwork can change too, so check important numbers against the original |
| `ocrDet` · `ocrDetLongSide` | `--ocr-det` · `--ocr-det-long-side` | text detection model `"mobile"` (default), `"server"` (~88MB, downloaded on first use), `"medium"` (PP-OCRv6, ~62MB, downloaded on first use; for skewed, blurred or scanned input) or a local file `{path, sha256}`; detector input long side (32–4096, default 960) |
| `ocrRec` · `ocrRecDict` | `--ocr-rec` · `--ocr-rec-dict` (+ `--ocr-*-sha256`) | recognition model — by default the default rec reads every page and clearly handwritten pages are re-read with the handwriting rec. `"printed"` (default rec only), `"handwriting"` (Korean handwriting rec for handwritten forms, ~15MB, downloaded on first use), `"auto"` (re-reads handwritten pages with a looser threshold) or a local file `{path, sha256}` (e.g. a fine-tuned rec); dictionary from a local file. Not loaded if the SHA-256 differs |
| `formulaOcr` | `--formula-ocr` | PDF and image formula OCR (MFD+MFR, ~155MB models) — detected formulas as `$…$` / `$$…$$` (for images the OCR text at the formula is replaced) |
| `scriptTags` | `--script-tags` · `--no-script-tags` | superscripts/subscripts as `<sup>`/`<sub>` (so "10⁴ m²" does not flatten to "104 m2"). Default: on for HWPX · HWP · DOCX · PPTX · PPT · ODT · XLSX (vertAlign of rich-text cell runs) · XLS (super/subscript fonts of shared-string format runs). PDF keeps only scripts whose removal would change the neighbouring number ("1,172<sup>50%</sup>" → "1,17250%", "10<sup>-3</sup>" → "10-3"); `true` is recommended for papers and math, `false` removes every tag |
| `images` | `--no-images` | `false` skips image bytes (placeholders remain; PDF skips PNG encoding) |
| `plain` | `--plain` | text-first Markdown without image placeholders, link URLs, underline or bold (headings, lists and table structure kept; `blocks` unchanged). `<sup>`/`<sub>` become `10^4`/`H_2O` |
| `joinSpacedLabels` | — | join labels typed with a space after every syllable to fill a column width, in Markdown only (`성 명` → `성명`, `○ 사 업 비 : 3억원` → `○ 사업비 : 3억원`). Two places only: a table cell (or a line inside it) that is nothing but 2 to 6 spaced Hangul syllables, and such a run at the head of a line (after a bullet or number) right before a colon. One-syllable words in a sentence (`할 수`, `일 때`) and fill-in blanks (`년 월 일`, `제 호`) stay as they are. Off by default (source spacing kept), same rule for every format, `blocks` IR unchanged |
| `htmlTables` | `--html-tables` | every table as HTML, one tag per indented line (first row `<th>`) |
| `htmlCellLinks` | `--html-cell-links` | `[text](url)` and URLs in HTML table cells as `<a href>` (clickable in viewers). Off by default: it writes each address twice for LLM/RAG consumers |
| `tableFormat` | `--table-format gfm` | `"gfm"`: every table as a GFM pipe table, no HTML (vertically merged values repeat on every covered row; horizontally merged values stay in the first cell). Nested tables move out after their parent, linked by `<!-- <table id="t2" parent_id="t1" /> -->` markers (for RAG indexing; not combinable with `htmlTables: true`). When two or more leading rows consist only of header cells, the marker above the table carries the count, e.g. `header_rows="2"` (not when every row is a header row). Any other value is rejected with `success: false` |
| `password` | `--password` | open password (HWPX · HWP3 · HWP5; not Hancom DRM) |
| `tables` | `--no-tables` | `false` turns off PDF table detection (two-column exam sheets whose boxes read as tables and flip the order) |
| `removeHeaderFooter` | `--no-header-footer` | remove PDF running headers/footers (default on, 3+ pages). When off, those blocks are kept and carry `running: "header"` or `"footer"` |
| `layoutTables` | `--keep-layout-tables` | invisible-border layout tables. Default `"visual"`: as they look (frames become text, only ruled parts stay tables, cell-built fractions become equations). `"keep"`: original table structure (use it for markdown you will `patch` back). It only decides how tables already found are emitted, not what is read as a table. In a PDF, a two-column layout aligned without any lines (numbers "1)" "2)" or labels on the left, text on the right) gets the same verdict under both values. Right-hand text up to 20 characters makes a table; text over 48 characters, or 21 to 48 characters with line spacing over 24pt or 2.8 times the font size, whichever is larger, stays as lines of text. When the left side counts up from "1)", those lines become list items, and a numbered list whose gap between number and text is within 3 times the font size is a list even with short text. A list item keeps the number and the description on one line with a tab between them (in `blocks` text and Markdown alike, #387). No option emits this layout as a table block |
| `keepTrailingEmptyCols` | `--keep-empty-cols` | keep empty trailing table columns (form input columns). For HWPX and HWP 5.x, entirely empty one-column tables (single-cell input boxes) are also emitted as HTML tables — `patch` detects from the table shapes whether the edited Markdown came from this extraction |
| `keepEmptyParagraphs` | `--keep-empty-paragraphs` | keep empty paragraphs — source paragraph count = line count (HWPX) |
| `includeFieldPlaceholders` | `--include-field-placeholders` | also emit unfilled click-here field guide text (HWPX · HWP5). For DOCX, the placeholder text of content controls not filled in yet (`w:showingPlcHdr`, e.g. "Click or tap here to enter text."); for ODT, the text of `text:placeholder` fields |
| `memos` | `--memos` | append document memos (Hangul "insert memo") as a final "메모" section; the memo list is always in the result's `memos` (memo text, anchored text, paragraph, author, time, block index; HWPX · HWP5 · DOCX comments · XLSX cell notes and threaded comments (one per reply) · ODT annotations · PPTX and PPT slide comments) |
| `dedupeRunningHeaders` | `--dedupe-headers` | drop running headers repeated per page in HWP5 layout tables (opt-in: may also drop per-attachment renumbering) |
| `inlineImages` | `--inline-images` | inline images as base64 data URIs (BMP→PNG, HWP5; also in the per-page Markdown `pages` and in CLI `--format chunks` chunk text) |
| `imageFormat` | `--image-format webp` | image format. Unset: images are normalized to what LLMs read — PNG, JPEG and WebP (accepted by all major LLM APIs: Claude, OpenAI, Gemini) keep their original bytes, others (BMP, GIF, TIFF, AVIF, HEIC, SVG) become PNG, and PDF images are PNG. Set: every image is in that format (file name, MIME and bytes agree; the format is judged from the bytes): `"png"` gives PNG, `"webp"` lossless WebP (`exact`; 200 PDF images: 25.5 → 14.8MB, encoding CPU 3.25 → 8.6s). EXIF rotation, ICC, CMYK, animated GIF and SVG are matched to what is shown. Images that cannot be converted (WMF/EMF, unreadable BMP or damaged, WebP over 16,383px) keep their original format with a warning. 2,782 documents: png 4,099 → 775MB, webp 4,099 → 504MB. Needs the optional dependency `sharp` |
| `imagePlacement` | `--image-placement flow` | where PDF image blocks go. Default `"page-end"` (page end, no `bbox`). `"flow"`: between text blocks by position on the page — after the last block in the same column (blocks that overlap horizontally) that starts at or above the image's top edge, otherwise before that column's first block. Image blocks get a `bbox`. A repeated image appears only where it is first drawn |
| `dropBlankImages` | `--drop-blank-images` | drop near-uniform images (after compositing on white, every channel's max − min ≤ 24: blank panels, solid bars, faint gradients) from image blocks, `images` and references in text (default false; only when image bytes are produced). All formats — PDFs use the decoded pixels, other formats decode the original (built-in BMP decoder, otherwise the optional dependency `sharp`; WMF/EMF are kept) |
| `maxImages`·`maxImageBytes` | `--max-images`·`--max-image-bytes` | per-document cap on extracted PDF images (default 200 images, 128MB). Images past the cap are left out of image blocks and `images`, and the `SKIPPED_IMAGE` warning names the skipped page range. Raise it for long documents that store one picture as many strips (#294). PDF only |
| `qrCodes` | `--qr-codes` | read QR codes in images into the image block's `qr` and the line after the Markdown image placeholder (an http(s) URL as the autolink `<url>`; all formats, also with `images: false`). Needs the optional dependency `zxing-wasm` |
| `imageAlt` | `--image-alt` | image descriptions (alt text) into the image block's `alt` and the line after the Markdown image placeholder as `*그림: description*` (after `<br>` in table cells). The `![image](…)` form stays. Even when on, PowerPoint and Word auto-generated descriptions, paths (starting with `C:\`, `\\` or `/`), image file names, digits-only and punctuation-only text are dropped, so the author's user name and folders do not leak. File names without an extension cannot be told apart (old PowerPoint may fill the description with the inserted file's name). PPTX, DOCX, PPT, ODT (the image frame's svg:desc, or svg:title when there is none), HWPX, HWP (the picture object description; Hancom auto-descriptions such as "그림입니다.", "사각형입니다.", English-version "This is Picture." and text holding the original picture's file name with a "…pixel" size are dropped), XLSX (the sheet picture's xdr:cNvPr descr, the rich value Text of a picture placed in a cell) and XLS (the picture shape's wzDescription property; XLSX and XLS only with `xlsxImages`) for now, also with `images: false`. Off by default (output unchanged) |
| `xlsxPercent` | `--xlsx-percent` | XLSX and XLS percent-formatted cells (built-in 9 and 10, custom formats with %) as Excel displays them, `25%` and `12.34%`. Off by default (the stored value `0.25` as is) |
| `xlsxImages` | `--xlsx-images` | XLSX and XLS sheet pictures (xdr:pic in the XLSX drawing part, picture shapes in the XLS sheet's MsoDrawing) as image blocks and `images` after the sheet table. A picture placed in an XLSX cell ("Place in Cell" or the `IMAGE` function) becomes `![image](name)` in that cell instead of the stored text `#VALUE!`. Pictures linked outside the package are not read (`SKIPPED_IMAGE`). Off by default (output unchanged, picture parts are not read) |
| `pptxOrder` | `--pptx-order position` | reading order of shapes on a PPTX or PPT slide. Default `"xml"`: the order stored in the slide XML (creation order). `"position"`: by on-screen position, top to bottom and left to right, title placeholder first (groups and mc:AlternateContent stay together, placeholders without a position inherit it from the layout or master). A slide or group whose shapes overlap so they cannot be cut, or that has a shape without a position, keeps the stored order, as does `layoutTables: "keep"` (#316). PPT uses the same rules with each shape's OfficeArtClientAnchor (slide) or OfficeArtChildAnchor (inside a group): title text first, a group stays together, a table group keeps its drawing order |
| `charts` | `--charts` | chart data as tables (caption "차트: title (kind)", first column the categories or scatter x values, then one column per series; a scatter or bubble chart whose series have different x values, so that one aligned table would be mostly empty cells, is split into one table per set of series sharing the same x values; waterfall, treemap, sunburst, funnel, histogram, Pareto, box and whisker, and map charts in DOCX, PPTX and XLSX are read too, with the category levels of a treemap or sunburst joined as `branch / stem / leaf`; an XLSX chart that stores no values, such as the extended charts Excel saves or a chart holding only formulas, is read from the sheet cells its formulas point to, and a range that cannot be read, such as one in another workbook, is reported as `PARTIAL_PARSE`; each series gives its first 10,000 points, with a `TRUNCATED_TABLE` warning when there are more) and SmartArt as nested lists. HWP, HWPX, DOCX, PPTX, XLSX, ODT (the chart object's own data table in `Object N/content.xml`, read by the series and category cell ranges; when off, the preview image). Excel objects (OLE) in HWP/HWPX/PPT/PPTX/DOCX become sheet tables too (caption "엑셀 개체: sheet name"; in PPT the Workbook of the external object storage ExOleObjStg, in PPTX and DOCX the .xlsx/.xls workbook in the `embeddings` folder, and an object that is not a workbook or cannot be read keeps its preview picture). Off by default (output unchanged), not emitted with `layoutTables: "keep"` |
| `chartImages` | `--chart-images` | draw HWP 5.x and HWPX charts as images (`image_chart_page_n.png`) into `images` and an image block and Markdown image placeholder at the end of their page. The page follows the saved paragraph and table row; an OLE chart whose place cannot be confirmed because the layout page count differs is collected at the document end in a full conversion and left out when `pages` is given (`SKIPPED_IMAGE` warning). Charts redrawn from their values may differ from the original in fonts and layout. Up to 200 charts, 128MB and the first 1,000 pages per document. The document is laid out only when it holds a chart object, in a worker thread that is ended at a time limit (30 seconds plus 10 seconds per MB of input, at most 5 minutes), a memory limit (wasm 1.5GB, JS heap 512MB) or `signal` cancellation; the remaining chart images are left out with a `SKIPPED_IMAGE` warning and the body is unchanged. Where worker threads cannot be created, layout runs on the calling thread without these limits. Needs the optional peer `@rhwp/core` and the optional dependency `sharp` (without them, only a `SKIPPED_IMAGE` warning); `imageFormat` picks PNG or WebP, with `charts` on the value tables come too, and `images: false` turns it off. Off by default (output unchanged) |
| `classifyTables` | — | classify tables as data / layout / uncertain into `IRTable.classification` |
| `rowPages` | `--row-pages` | attach the source page range of every row to each table in the document `blocks` as `IRTable.rowPages` (length = rows, `{ start, end, source }` per row, 1-based inclusive pages, #373). Use it to cite one row of a table that spans pages. A row whose text continues onto the next page has `start < end`. `source` is the evidence: `"measured"` (PDF: the cross-page join saw the page the row piece was drawn on), `"layout"` (HWP/HWPX with layout pages: rows flowed onto pages by stored cell heights and line positions), `"inferred"` (no direct evidence, so the table start page or the row above is used: a join that could not map row positions, a row fully covered by row spans from above, HWP/HWPX tables from the page of a `PAGE_BOUNDARY_APPROXIMATE` warning on). The block `pageNumber` stays the table start page, and repeated header rows removed by the cross-page join are not rows (a header row is the page it first appears on). PDF and HWP/HWPX with `pageMode: "layout"` only, not on nested tables inside cells. `--format chunks` and MCP `parse_chunks` (`row_pages`) put it in the table chunk as `table.rowPages`. Off by default (output unchanged when off; markdown and `pages` stay the same when on) |
| `reflowPages` | `--reflow-pages` | count the pages of HWP/HWPX sections that have no usable typesetting cache (line layout info), such as files written by programs or paragraphs whose line info is missing or all at one position, by re-flowing their lines with the kordoc renderer. When a section was re-flowed, `metadata.pageMode` is `"reflow"` and the block `pageNumber`, `pageCount`, the `pages` filter and the per-page `pages` result follow the re-counted pages. With `reflowPages: true` a `PAGE_BOUNDARY_APPROXIMATE` warning starts at the first page of the first re-flowed section (page numbers may differ from the document opened in Hangul; when the option is unset only `pageMode` tells; `rowPages` are `"inferred"` from that page). If, with the option unset, the whole document has more than 400,000 characters of text or more than 50,000 paragraphs (empty ones and those inside cells included) and table cells together (a re-flow lays out the whole document in the renderer and takes memory: +217 MB for a document with 39,000 of them, +623 MB for a 431-page one; pass `true` to re-flow anyway), if the re-flow passes 500 pages or 15 seconds, the drawn pages cannot be matched back to the paragraphs, or the document exceeded the table cell budget (`TRUNCATED_TABLE`), the result stays `"section"` and a `PAGE_BOUNDARY_APPROXIMATE` warning names the reason. Documents whose sections are all counted from the typesetting cache give the same output with any value, and the text (markdown and block text) is the same with any value (only page information differs). MCP `parse_pages` and `parse_chunks` take `reflow_pages`. On by default (unset or `true`). `false` (CLI `--no-reflow-pages`) skips the re-flow and keeps the section approximation (the default up to 4.26.3) |
| `onProgress` | — | progress callback `(current, total)` |
| `signal` | — | cancellation `AbortSignal`. Checked before reading, between pages (PDF, OCR), sections (HWP, HWPX) and sheets (XLS, XLSX), and after the parser finishes; once aborted, `parse()` rejects with `signal.reason` instead of returning a result. Work that is not between pages (one page of formula OCR) stops after it finishes. Text OCR rejects once the pages being read together (up to three) are done. When you run OCR inside a worker thread, stop it with this signal and end the thread only after `parse()` has rejected: ending a thread in the middle of a calculation can kill the whole process. `parse()` only (format-specific functions ignore it) |

### Compare documents (redline)

```typescript
import { compare } from "kordoc"

const diff = await compare(oldBuffer, newBuffer)   // cross-format HWP ↔ HWPX works
// Also compares chart, SmartArt and embedded Excel values and picture bytes, only when both files have the same format (PDF pictures are left out).
// Leave them out with { charts: false, xlsxImages: false, images: false }
// Also compares the text of memos (comments) and hidden comments (HWP, HWPX), when both files have the same format or for HWP ↔ HWPX. A different author or time alone is not a change. Leave them out with { memos: false }. With pages, only memos on those pages are compared and hidden comments are left out
// These come after the body as paragraphs ("[메모] memo text 「anchored text」") with source: "memo" | "hiddenComment"
// diff.stats → { added: 3, removed: 1, modified: 5, unchanged: 42 }
// diff.diffs → BlockDiff[] (tables include cell-level diffs)
```

### Extract and fill form fields

```typescript
import { parse, extractFormFields, fillForm } from "kordoc"
import { readFileSync, writeFileSync } from "fs"

const r = await parse(buffer)
if (r.success) {
  const form = extractFormFields(r.blocks)
  // form.fields → [{ label: "성명", value: "홍길동", row: 0, col: 0 }, ...], form.confidence → 0.85
}

// format-preserving mode — fonts, sizes, alignment intact (HWP 5.x is converted to HWPX with its format kept, then filled; output is HWPX)
const filled = await fillForm(readFileSync("application.hwpx"), {
  성명: "홍길동", 주민등록번호: "900101-1234567", 주소: "서울특별시 광진구 능동로 120",
}, "hwpx-preserve")
writeFileSync("application_filled.hwpx", Buffer.from(filled.output as ArrayBuffer))
// filled.fill.filled → filled fields, filled.fill.unmatched → keys that failed to match
// filled.fill.warnings → keys whose value was overwritten ("성 명" and "성명" are the same key) and fields left unfilled, with the reason; only when there are any
```

- Array values fill the occurrences of the same label in order. Sub-label cells next to a row header (`상호 또는 법인명칭` or `성 명` beside `신청인` or `대표자`)
  are not treated as value cells, so the order does not depend on which other keys are given. Keys with no cell to write are reported in `unmatched`.
- Date placeholders under a column header (`년 월 - 년 월`) are overwritten with the value.
- Multi-line cells that hold their own empty labels or a signature line (`성 명 : (인)`, `주 소 :`) are not overwritten with the value of the neighbouring label either. Pass the labels inside the cell (`성명`, `주소`) as keys: the value goes after the colon and `(인)` stays.
- Lines such as `업 체 명 :` inside a one-cell box (pledge forms) are filled like body text, and a trailing seal mark `(인)` or `(서명 또는 인)` is kept.
- Two-row headers (vertically merged `기 간` and `근 무 처`, plus `분야` and `내용` under `담당업무`) fill all four columns in the data rows below.
- `filled[].target` is the cell the value was written to — `{ table, row, col }`: the table ordinal in the `--keep-layout-tables --keep-empty-cols`
  extraction (document order, nested tables included, from 0) and the grid row and column in that table. Body text and click-here fields have none.
- `filled[].replaced` is the text that was there before the value was written. It is absent when the place was blank or held only a sample such as `○○○`, and for click-here fields and `{{variables}}`.
  Use it to see whether a neighbouring label was overwritten. The CLI and MCP `fill_form` report such places in one line.

```bash
# See which cell each key and array index will go to before filling (writes nothing)
npx kordoc fill form.hwpx -j fields.json --dry-run
# → { "targets": [{ "key": "대표자", "index": 1, "value": "…", "target": { "table": 2, "row": 0, "col": 3 } }, …], "unmatched": [] }
#   an entry gets "overwrittenBy": "<key>" when a later key writes the same cell again, and "replaced": "<old text>" when the cell already had text
```

### Built-in standard draft templates + click-here fields

Standard draft-document forms (annexed to the 「Enforcement Rules of the Regulation on Administrative Efficiency and Collaboration」) ship with the package, so you can produce an official document by name alone. Form source: [rhwp](https://github.com/edwardkim/rhwp) (MIT).

| Name | Form | Use | Click-here fields |
|------|------|-----|-------------------|
| `gian` (general draft) | Annex Form No. 1 | outgoing / cooperation documents | 23 — agency name, recipient, via, title, body, attachments, sender, drafter, reviewer, approver, enforcement number, … |
| `gian-simple` (simple draft) | Annex Form No. 2 | internal approval reports/plans (approval table) | 13 — registration number, approval titles 1–4, title, summary, date, … |

```bash
npx kordoc fill --list-templates                                # built-in templates + fields
npx kordoc fill --template gian -j values.json -o draft.hwpx
npx kordoc fill templates:간이기안문 -f '제목=…' -o report.hwpx   # positional form works too
```

- Click-here fields are matched by name first, then remaining keys by label — works on any HWPX or HWP 5.x form with click-here fields, in every output format (`--format`).
- Multi-line values become in-paragraph line breaks; the original formatting is kept.
- API: `extractClickHereFields` → `fillHwpx(buf, values)`. The MCP `fill_form` tool takes the same templates via `template`.

### Fill a form written with `{{variables}}`

Type `{{name}}` as plain text in Hangul and it is replaced with a value; everything between `{{#list}}` and `{{/list}}` is repeated once per item. The notation is [Mustache](https://mustache.github.io/mustache.5.html) variables and sections.

| Notation | What it does |
|------|---------|
| `{{성명}}`, `{{신청인.성명}}` | inserts the value. `{{성 명}}` is the same name as `성명` |
| `{{#명단}}` … `{{/명단}}` | repeats for each item of a list, keeps the content once for any other value, removes it when empty or `false` |
| `{{^명단}}` … `{{/명단}}` | kept only when the value is empty |
| `{{@번호}}`, `{{.}}` | the position in the list (from 1), the item itself when it is text |

```bash
# a form whose table row reads {{#명단}}{{@번호}} | {{성명}} | {{소속}}{{/명단}}
npx kordoc fill roster-form.hwpx --dry-run                   # variable names and kinds (value, section) under "variables"
npx kordoc fill roster-form.hwpx -j values.json -o roster.hwpx
# values.json: { "제목": "교육 대상자", "명단": [{ "성명": "김가온", "소속": "총무과" }, { "성명": "박하늘", "소속": "기획과" }] }
```

- Where the opening and closing marks sit decides what is repeated: cells of one table → those rows, paragraphs → those paragraphs (with tables between them), inside one paragraph → that text. Several rows can be repeated as one group.
- Row numbers, merged cells, heights and borders are kept consistent. If a row to repeat is merged with a row outside the group and cannot be repeated, it is left as is and reported.
- Variables are filled first; values no variable used go to click-here fields and labelled cells. A variable without a value keeps its text and is listed in the warnings.
- Works on HWPX and HWP 5.x forms, in every output format (`--format`), and with a roster (`--rows`).
- API: `extractVars(buf)` → `fillHwpx(buf, values)`. In MCP, read the names from `variables` in `parse_form` and pass the values to `fill_form`.

### Generate HWPX (Markdown → HWPX)

```typescript
import { markdownToHwpx } from "kordoc"

const hwpx = await markdownToHwpx("# Title\n\nBody\n\n| Name | Rank |\n| --- | --- |\n| 홍길동 | 과장 |")

// display math → native HWPX equations (<hp:equation>) — LaTeX-like subset: \frac, \sqrt, scripts, Greek, integrals/limits, arrows, relations, matrices
await markdownToHwpx("Pythagoras\n\n$$a^2 + b^2 = c^2$$")

// inline math $…$ (body text and table cells) → in-line equation objects (treatAsChar). Off by default so plain $ (prices) stays text — opt-in; CLI --inline-math, MCP inline_math.
// Only paired $…$ counts: no space after the opening $ or before the closing $, no digit after the closing $, \$ / $$ / inline code excluded (Pandoc rule)
await markdownToHwpx("Body $x^2+1$ end", { inlineMath: true })

// official-document mode — 8-level item numbering + hanging indent + official margins / serif fonts
// preset: official | report | plan | notice | minutes | gaejosik | press | ministry (work report) | bangchim (Seoul policy plan) | gwangjin (Gwangjin-gu report)
await markdownToHwpx("1. 추진배경\n  - 세부 항목\n2. 추진계획", { gongmun: { preset: "보고서" } })

// government-standard gaejosik report — cover, TOC (banner), Roman-numeral chapter headers, body title box, page numbers ("- 1 -", not on cover/TOC)
await markdownToHwpx(md, {
  gongmun: {
    preset: "개조식",
    cover: { org: "Agency", date: "2026. 7. 11." },
    toc: true,                          // h2 list → Ⅰ Ⅱ Ⅲ TOC (on by default for gaejosik with a cover)
    approval: ["담당", "팀장", "과장"],   // approval box (optional)
    pageNumbers: true,                  // page numbers (on by default for gaejosik/report/plan)
    endMark: false,                     // "끝." at the end (on by default for drafts)
  },
})
```

- Column alignment in a table separator row (`:-:`, `--:`) centers or right-aligns the cells; official-document mode picks alignment from the column content instead. Tables written without the outer `|` are recognized, and task items `- [ ]` and `- [x]` become `☐` and `☑`.
- Strikethrough `~~text~~` and underline `<u>text</u>` become the matching character formatting (HTML table cells: underline only). Places that hold plain characters, such as title boxes and the table of contents, keep only the text.
- Tables follow government conventions automatically (shaded header, double bottom rule, content-proportional widths). Themes and a reference document's table format (`hwpxToProfile`) are accepted too.
- For the report, plan, gaejosik and bangchim presets, a blockquote right after the `#` title (`> …하고자 함`) becomes the summary box (gaejosik puts it under the title box on the first body page; with `cover: false` a single leading `#` becomes that title box on page 1 and the TOC is off by default, while several `#` headings stay chapter headers). Keep it to one sentence (commas allowed) within three lines; longer or multi-sentence summaries produce a warning. For ministry, `> ▪ …` blockquotes become performance summary boxes wherever they appear.
- In gaejosik, a numbered `### 1. Section` becomes a section band (number cell + underlined title); an unnumbered `### Title` stays a □ item. A `< Table title >` paragraph right before a table is a centred caption, `(단위: 억원)` is a small right-aligned unit line, and a `자료 : …` line right after a table is a source line (report, plan and bangchim treat captions and unit lines the same way; source lines become ※ notes).
- Gwangjin (`gwangjin`, alias `광진구`): the house style measured on 23 human-written Gwangjin-gu reports. The date line after the `#` title (`2026\. 10. 28.(수)`) and the ☎ contact line go into the second row of the header table (date cell and contact cell); a `>` after them becomes an unshaded summary box (0.12 mm); `##` becomes an underlined chapter title with a boxed Ⅰ; a `⇒ …` line becomes a dotted conclusion box (#FFFAEB); a `>` quote in the body becomes a dotted ※ note box (#F2F2F2); table rows whose first cell contains "우리 구" or "광진" get a highlight fill (#FFFAEB), and table headers are #F0F0F0. □ HY견고딕 16, ○ 신명 태명조 15, - 신명 태명조 14, ※ 맑은 고딕 13; margins 18 mm left/right and 15 mm top/bottom; two-character □ headings are spaced out like "현    황". Write by the `writing_guide` rules (`agency: "광진구"`) and check with `lint --writing 광진구`.
- The summary box fill is set with `summaryFill` (`--summary-fill`, MCP `summary_fill`): `#RRGGBB` or `none`.
- With `toc: true`, report, plan and bangchim fill the TOC page column with the page each chapter starts on (body page 1 = 1) and list 붙임 (attachment) lines below the chapters. Pages come from kordoc's own layout.
- CLI: `kordoc generate report.md -o report.hwpx --preset 개조식 --org Agency --approval 담당,팀장,과장`
- HWP (5.0) output: `-o report.hwp` (for MCP `generate_document`, give `output_path` a `.hwp` extension). kordoc writes HWPX and converts it with the optional peer dependency `@rhwp/core` (MIT, about 32 MB unpacked), so run `npm install @rhwp/core` first. In the library: `await hwpxToHwp(await markdownToHwpx(md))`. Anything dropped in the conversion is reported in `warnings`. The conversion is synchronous wasm, so large documents take long and block the event loop meanwhile. On a server pass `{ worker: true, timeoutMs, signal }` to run it on a worker thread that stops on the time limit or abort signal (the MCP server and CLI do this).

### Layout-preserving render

Draws documents exactly as laid out, from the typesetting cache Hancom stores in HWPX (no Hancom on the server). Files without a cache (generated files) are typeset by the built-in reflow engine. Equation objects are typeset (fractions, scripts, radicals, matrices) in the place of their stored box.

```typescript
import { renderHwpxToSvg, renderDocument, extractRenderedRegions } from "kordoc"

const r = await renderHwpxToSvg(readFileSync("approval.hwpx"), { highlights: ["예산"] })
// r.svg, r.width/r.height (pt), r.pageCount, r.stats { texts, images, tables }, r.warnings
const g = await renderHwpxToSvg(generatedHwpx, { reflow: true })   // cache-less files

// unified renderer — HWPX and HWP (5.x), per-page PNG + table crops
const { scene, assets } = await renderDocument("approval.hwp", { format: "png", pages: "1-2" })
const crops = await extractRenderedRegions("approval.hwp", { types: ["table"] })
```

CLI: `kordoc render approval.hwpx -o approval.svg` (`--highlight 예산`, `--no-reflow`). For preview apps, `kordoc render-worker` stays resident.

### Bulk conversion — persistent parse worker

```typescript
await parse(buffer, { images: false })                   // no image bytes
await parse(buffer, { plain: true, htmlTables: true })   // text-first + every table as HTML
```

`kordoc parse-worker` stays running and answers one line per stdin JSON line (no new node process per file).

```text
ready     {"ready":true,"version":"4.18.8","protocol":1}
request   {"id":1,"file":"doc.hwpx","images":false,"ocr":"off"}
response  {"id":1,"rss":183500800,"result":{ …same as --format json, failures as success:false… }}
quit      {"cmd":"quit"}  (or close stdin)
```

Requests accept `ocr` (`"off"` · `"auto"` · `"force"`), `formulaOcr` and `password`; use the response's `rss` (memory) to decide when to recycle the worker.
`--protocol 2` accepts `ParseOptions` (e.g. `tableFormat`) and file-based image transport; the Java and Python SDKs use it — see [parse-worker protocol](parse-worker-protocol.md) (Korean).

### OCR (scanned / image-based PDFs)

```typescript
await parse(buffer, { ocr: true })      // pages that need OCR + text in images (PP-OCRv5 korean, ~18MB model on first use)
await parse(buffer, { ocr: "force" })   // force every page
await parse(buffer, {                   // external OCR (Claude Vision, Tesseract, …)
  ocr: async (pageImage, pageNumber, mimeType, area) => myOcrService.recognize(pageImage),  // area: "page" | "image" | "line"
})
```

- An external OCR function gets the whole page for pages that need OCR, and only the cropped image region for text-free images (charts and the like) on pages whose text layer is intact. The result goes where that image sits, or inside the table cell when the image sits in one (#225).
- Full external OCR example: [`examples/minicpm-ocr`](../examples/minicpm-ocr) — wires a self-hosted MiniCPM-OCR server (vLLM, SGLang, llama.cpp, Ollama) into `OcrProvider`. The example code owns the network call; kordoc itself never talks to the endpoint. It also ships a timing / page-level CER script.
- Runs locally with no API key (PP-OCRv5 korean ONNX — all 11,172 precomposed Hangul syllables).
  Text OCR spreads lines over several worker threads. On Apple Silicon Macs running Node, detection and line recognition also go to the GPU (WebGPU) by default. The GPU runs in a separate process, and any line whose reading could differ is read again on the CPU, so the text and boxes match the CPU result (confidence values may differ around the fourth decimal). If the GPU cannot be used, kordoc prints the reason to stderr and reads on the CPU. Set `KORDOC_ORT_PROVIDERS=cpu` to stay off the GPU.
  Apple's [MLX](https://github.com/ml-explore/mlx) runs line recognition faster on the same GPU. Install it in a Python virtual environment with `pip install mlx` and point `KORDOC_MLX_PYTHON` at that interpreter's absolute path (for example `KORDOC_MLX_PYTHON=/opt/kordoc-mlx/bin/python`). Values are checked the same way as with WebGPU. If MLX cannot be used, kordoc prints the reason to stderr and reads with WebGPU.
  To use another GPU, set `KORDOC_ORT_PROVIDERS=auto` (shared by the OCR, formula and PII models). Lines are then read by that one EP instead of the workers. It tries the platform's GPU EPs in order and falls back to CPU — Windows `dml`→`webgpu`, macOS `webgpu`, Linux x64 `cuda`→`webgpu`, Linux arm64 `cuda`. To pick EPs yourself, list them comma-separated, e.g. `cuda,cpu`. Linux x64 CUDA needs `npm install onnxruntime-node --onnxruntime-node-install=cuda12`; the official Linux arm64 binary has no GPU EP. Results can differ slightly between EPs due to numerical differences.
  To use less CPU, set the number of threads for model inference, e.g. `KORDOC_ORT_THREADS=2` (default for text OCR: 80% of the cores; never more than 8 even if set higher, since each thread loads its own copy of the model; formula and PII models: the number of physical cores). To save memory on a Mac, also set `KORDOC_ORT_PROVIDERS=cpu`; fewer threads do not lower memory while the GPU is in use. Useful when several processes parse at once or kordoc runs in the background. If you run it at low priority, raise the per-page time limit, e.g. `KORDOC_OCR_PAGE_TIMEOUT_SEC=300` (default: 120 s for text, 60 s for formulas; pages over the limit are skipped with a warning).
- Only pages without a text layer, with a broken one, or with another program's OCR text hidden over the scan are OCR'd, and table structure is recovered from scans.
  Without `ocr: true` such hidden OCR text is returned as is, with a `SCAN_TEXT_LAYER` warning.
- A page judged broken still keeps its text layer when at least 80% of the words match the OCR text (the lower of the two directions). PDFs that encode spaces as control characters fall here.
  Its `pageQuality` stays `needsOcr: true` without `ocrApplied`. Pages whose text layer fails to split table rows use the OCR result (#531).
- When a page with an otherwise good text layer contains characters without a Unicode mapping (`���ml`), only the lines holding them are cropped and OCR'd to fill them in (`ocr: true` or a function; not on rotated pages or when 20% or more of the characters are broken).
  A character is left as is when the text around it does not match. A line that is broken entirely has nothing to match, so it is filled as read and may be wrong. Each page reports how many characters were filled (`OCR_APPLIED`) or why they could not be read (`OCR_FALLBACK`).
  An external OCR function is called once more for each such line (up to 1,000 per document; pages with more than 200 such lines are not read).
- Red seals stamped on a scan are lightened before reading, so the text under them survives. The seal text itself is not returned (`OCR_STAMP` warning).
- Punch holes and dotted logos at the top or bottom edge of a scan are left out when they are read as "C C C" (`OCR_MARGIN_GLYPH` warning). The removed lines are listed in `ocrLines: "all"` with `dropped: true`.
  Each page in `ocrLines` lists the seal areas as `stamps` boxes; lines overlapping them may be misread.
- Model management: `kordoc models --status` (`--export`/`--import` for air-gapped networks).
- Text in images embedded in HWP/HWPX bodies is read only with `ocr: true`, `"force"` or a function, and is inserted as paragraphs or tables right after that image block
  (`![image](image_001.png)`; inside the same table cell for an image in a cell). The default (no `ocr`) emits the source text only, so output does not change.
  Decorative images narrower or lower than 24px and WMF/EMF are skipped. Images in DOCX, XLSX and PPTX are not covered — read `result.images[]` with `parseImage` if needed.

#### OCR lines and models

```typescript
const r = await parse("scan.pdf", { ocr: true, ocrLines: true, ocrDet: "server", ocrDetLongSide: 1920 })
for (const page of r.success ? r.ocrLines ?? [] : []) {
  for (const line of page.lines) console.log(page.pageNumber, line.text, line.confidence, line.box)  // box: {x, y, w, h}
}
await parse(buffer, { ocrRec: { path: "/models/my-rec.onnx", sha256: "…" } })   // fine-tuned rec (same dictionary)
await parse("handwritten-form.pdf", { ocr: true, ocrRec: "handwriting" })        // handwriting recognition model
await parse("scanned-batch.pdf", { ocr: true, ocrRec: "auto" })                   // handwritten pages with a looser threshold
await parse("printed-scan.pdf", { ocr: true, ocrRec: "printed" })                 // never downloads or uses the handwriting model
```

- `ocrLines` boxes are in OCR raster pixels (top-left origin). Each page carries `width`, `height`, `scale` (px/pt, 3 = 216dpi for PDF by default) and `deskewAngle` (plus `dewarp` on row-flattened pages);
  convert to block `bbox` space (PDF pt, bottom-left origin) with `x / scale` and `pageHeight − (y + h) / scale`. For image input the raster is the image as shown (EXIF orientation applied; shrunk if over 24MP).
  Deskewed pages (`deskewAngle` ≠ 0) use the rotated raster — map back with θ = `deskewAngle` (degrees), (cx, cy) = ((`width`−1)/2, (`height`−1)/2):
  `x₀ = cx + (x−cx)·cosθ − (y−cy)·sinθ`, `y₀ = cy + (x−cx)·sinθ + (y−cy)·cosθ` (apply to the four box corners).
  Pages whose text-line skew differs top to bottom (perspective, e.g. phone photos) are flattened by shearing each row vertically instead of rotating; they carry `dewarp: { cx, knots }`. A perspective page that is also rotated is first rotated by `deskewAngle` and then flattened, so it carries both.
  `knots` are [row y (px), that row's skew θ (degrees, same sign as `deskewAngle`)] pairs, θ(y) is linear between knots and constant beyond the ends. Map back with `x₀ = x`, `y₀ = y + (x − cx)·tan θ(y)` (apply to the four box corners). When both are present, undo this flattening first, then apply the rotation formula above.
  Pages turned a further 90° (a landscape table photographed sideways) have no `dewarp`.
- Table cells found from ruling lines or cell clips (scanned and text-layer PDF) carry their box in `cells[r][c].bbox`, in the same units as the table block's `bbox`;
  in raster pixels that is `x · scale`, `(pageHeight − y − height) · scale`. Always set, no option; Markdown is unchanged.
- Lines are the ones used to build blocks. Pages where only figure regions were read (the page has a text layer) are marked `regionsOnly: true` and list only lines inside those regions (before the figure-text merge). This path keeps the original PDF region coordinates without rotating or flattening the whole page, so `deskewAngle` is 0 and there is no `dewarp`.
  A user OcrProvider and OCR of images embedded in HWP have no line geometry and are not covered. With the option off, results are unchanged.
- `ocrLineCandidates: N` (1–5) adds `candidates` to each line in descending `probability`. `probability` is the reading's probability summed over all CTC alignments (an approximation with a beam of 32 and the top 8 classes per frame),
  so it is comparable between candidates of the same line; the line's `confidence` is a different measure (the mean of per-character top probabilities on the best path). The line's `text` and `confidence` are unchanged. Candidate text is the raw recognizer reading, so it can differ from the line `text` in symbols and bullets,
  and only lines read once from a single line box carry candidates (joined or re-read lines have none). On a page re-read by the handwriting model, candidates come from that model.
- `ocrChars: true` adds `chars` to each line: per character `text` (one code point, spaces included), `box` (raster px) and `confidence` (the probability at the CTC frame that chose it; the line `confidence` is their mean).
  `ocrChars: N` (1–5) also adds up to N `alternatives: [{ text, confidence }]` — the next most likely characters at the same frame (≥ 0.001, in descending order). Line `candidates` are whole-line rereadings, while alternatives are per character position,
  so you can see which character is likely wrong (low confidence) and what could go there. The box height is the line box; the horizontal split is an approximation between neighbouring characters' frames, not a measured glyph outline.
  Joined `chars` equal the line `text` — lines whose text changed in post-processing, joined or re-read lines, and lines read rotated have none.
- `pageImages` returns the raster that `ocrLines` coordinates refer to, one `{ pageNumber, filename, width, height, mimeType, data }` per page. Image input comes back upright per EXIF whatever its actual format
  (deskewed or row-flattened when OCR did so); PDF pages are rendered at the OCR scale, including pages that were not OCR'd and with `ocr: false`.
  `"webp"` is lossless; without `sharp`, or for a page with a side over 16,383px, that page is PNG (check `mimeType`). Pages handled after 128MB in total or 1 billion raster pixels (1,000 pages)
  are left out with a `SKIPPED_IMAGE` warning — a PDF collects OCR'd pages first. Image input also carries the page in `images`, so pass `images: false` when the response gets large.
- To get page images with watermarks lightened and no OCR, use `parse(buffer, { ocr: false, pageImages: "watermark-reduced" })` or `kordoc scan.pdf --ocr-mode off --page-images watermark-reduced --format json`.
  To read the text, use `parse(buffer, { ocr: true, ocrWatermark: true })` or `kordoc scan.pdf --ocr-mode on --ocr-watermark`. The two options are independent: `pageImages: "png"` does not show the OCR correction.
  A page is corrected only when its short side is at least 256px and it has up to 12 million pixels (24 million for pale colored diagonals in page images); otherwise its pixels stay as they are.
- Local model files need an absolute path and a SHA-256; the engine reads the bytes, checks them and loads those bytes. A rec whose output classes are not dictionary + 2 is rejected.
  Built-in models (including `"server"` and `"handwriting"`) are cached under `~/.cache/kordoc/models/ppocr/` and never downloaded under `KORDOC_OFFLINE`. Automatic OCR (no `ocr` option) runs only when the selected model files are present.
- `ocrRec: "handwriting"` is a public model fine-tuned from PP-OCRv5 korean rec on handwriting and government-form data ([korean-handwriting-rec](https://github.com/VerifiedIdiot/korean-handwriting-rec), Apache-2.0).
  It is meant for documents with a lot of handwriting such as handwritten applications and survey forms. v1.2 reads the commas and dots in handwritten amounts and dates and handwritten symbols (₩ 〃 % + = # ² ~); its dictionary is the built-in Korean dictionary with ₩ and 〃 appended (`ocrRecDict` overrides it).
  The default and `"auto"` re-reads keep v1.0 (built-in dictionary), which their thresholds were tuned for. v1.2 was also trained on printed forms, so its confidence rises on printed pages too and confidence alone no longer separates handwritten pages from printed ones.
  By default (4.24.42+) each page is read with the default model and only pages whose mean character confidence is below 0.9 are re-read with the handwriting model, switching when the mean rises by more than 0.10, or by more than 0.08 when the handwriting-model mean is at least 0.95, the two readings differ by more than 8% and the page has at least 80 characters (4.24.55+; previously 0.85 and 0.10). The handwriting model (v1.0) is downloaded the first time such a page is met (PDF auto-OCR without an `ocr` option uses it only when already cached); if it cannot be fetched the default result is kept. `ocrRec: "printed"` uses the default model only.
  `ocrRec: "auto"` uses a looser threshold — pages below 0.9 are re-read and switched when the mean rises by 0.06 or more — and downloads the handwriting model up front (handwritten pages are recognized twice, so they take longer).
  If the selected model cannot be downloaded or opened, kordoc does not fall back to the default model and reports a failure (an `OCR_FAILED` warning for PDFs).
- MCP `parse_document` accepts preset names only: `ocr_rec: "handwriting" | "auto"`, `ocr_det: "mobile" | "server" | "medium"` and `ocr_det_long_side` (32 to 4096). Local model files are set through the CLI or the library.
- One engine session is cached per model selection (a resident worker using several selections keeps each in memory).

### PDF text-quality signals

`parsePdf` returns per-page quality signals — use them to send pages with a broken text layer to OCR.

```typescript
const r = await parsePdf(buffer)
if (r.success && r.qualitySummary?.needsOcr) await parse(buffer, { ocr: true })   // or route to your OCR queue
for (const p of r.pageQuality ?? []) if (p.needsOcr) console.log(`p${p.page} needs review: ${p.ocrReason}`)
```

Signals: `textChars` · `hangulRatio` · `controlCharRatio` · `replacementCharRatio` · `puaRatio`, `needsOcr`, `ocrReason` (`low_text` · `high_pua` · `high_control` · `high_replacement` · `garbled_hangul` · `vector_text`).

---

### Format-preserving editing

Extract Markdown with original table structure before patching.

```bash
npx kordoc original.hwpx --keep-layout-tables -o edited.md
# Edit edited.md, then:
npx kordoc patch original.hwpx edited.md -o patched.hwpx
```

Edits to the default output (without `--keep-layout-tables`) work too. Text that came out of an invisible-border layout table goes back to its own cell. If the target cell is unclear (paragraphs added or removed inside such a table, text appended to a label whose next cell is empty), nothing is changed and you are asked to extract again with this option.

To fill empty cells at the right end of a form row (`대표자 | (empty)`), extract with `--keep-empty-cols` as well — the default extraction trims that column.
Empty input boxes (single-cell tables) also appear only in this extraction, as `<table><tr><th></th></tr></table>`. Text written inside `<th>` (lines separated by `<br>`) goes into that box, and the original box stays even if you delete it from the Markdown.
When an empty cell keeps the color of a removed hint (gray, blue) but its label is black, HWPX output writes the new text in black.
Added table rows (`<tr>` or `|` rows) clone the format and merges of a neighbouring data row, and changed rows only rewrite the cells of the original row in the same place (several records in a form's single empty row).
When you add or remove a row inside a vertically merged group, change that cell's `rowspan` by the same number (a new line under a three-row department needs `rowspan="4"`); if they disagree, the table is left as is and reported as `TABLE_ROW_CHANGE`.
Rows that hold pictures or nested tables can be removed too; a picture used nowhere else in the document is dropped from the file (in HWP it is replaced with a blank one). A new row copies only the text layout of its neighbour, so new pictures or tables cannot be added this way. A row that holds a page header, footer or page number definition is kept and reported.
Each `<br>` in a new row's cell starts a new paragraph. If the neighbouring row's cell prints a bullet or an auto number, write it too (`- new text`): it is printed once, and a line written without it is reported as `HEAD_MARKER`.

New text takes its Markdown formatting: `**bold**`, `*italic*`, `~~strikethrough~~`, `<u>underline</u>`, `<sup>` and `<sub>`. `<br>` in a paragraph or cell is a line break. Text that was already there keeps its original formatting; an edit that changes only the formatting of existing text is not applied and is reported as skipped.
You can also edit text and add or remove lines in cells that hold pictures or nested tables. The pictures and nested tables stay where they were, and an edit that moves them is reported as skipped.
In a quote or in the summary box of a report, keep the leading `> ` and edit only the text; add or remove `> ` lines to change the number of lines in the box. To start a line with a literal `>`, write `\>`.

HWPX patches also apply added and deleted paragraphs (`--no-structure` turns this off). HWP 5.x patches add and remove only body text paragraphs in place; for any other added or removed block they also write a rewrite (`<output>.rewrite.hwpx`): the original converted to HWPX with its format intact, with these edits applied. A new paragraph clones the nearest original paragraph with the same item marker (□·ㅇ·-·※·1.·가.) and replaces only its text, so indent, font and weight match the neighbouring lines; a line whose marker changed is re-dressed in that marker's paragraph format. Deleted paragraphs are removed whole (paragraphs holding section definitions, objects or page breaks are emptied instead). A line whose heading level or quote mark changed is re-dressed the same way in HWPX when the original has a paragraph of that kind; otherwise, and always in HWP, only the text changes and `STYLE_NOT_APPLIED` is reported. Reordering blocks is not supported.

Heading (`#`), quote (`>`) and item (`- `, `1. `, `□ `, `가. `) lines are read as separate paragraphs even without blank lines between them. A line break without a marker continues the paragraph above.
New code blocks and horizontal rules are skipped and reported. A code fence around the whole edited Markdown (```` ```markdown ````) is removed before reading.

To replace a picture, change only the path of its image line in the edited Markdown, including pictures inside table cells (`![image](new.png)`). The object's size, position and border stay and only the picture changes (HWPX and HWP 5.x; PNG, JPG, GIF, BMP).
New pictures are read relative to the edited Markdown file's folder; pass `--image-dir` for another folder (MCP `patch_document`: `image_dir`). A picture used in several places in the document is skipped, since one use cannot be changed alone.

Paragraphs whose text changed lose their line-break cache so Hancom re-lays them for the new text (HWPX and HWP 5.x; untouched paragraphs keep theirs).
To keep the original line positions in HWP 5.x, pass `--keep-lineseg` — the new text then breaks where the old lines did, which can start a line with a space or a period.

**Copying a template's format** — writing a new document in the look of a sample document uses the same path. Read the sample with `--keep-layout-tables`, keep the cover/approval tables, title, image lines, item markers, `**` emphasis and table notation, rewrite only the content, then run `patch sample.hwpx new.md -o new.hwpx`. `generate` re-lays the document in kordoc's own format, so the sample's logos, approval box and fonts do not carry over.

Edits that could not be applied are listed in `skipped` with a reason, and the CLI exits with code 2 when there is any.
For an HWPX original with an edit that cannot be applied in place, such as an added table column, patch also writes a rewrite (`<output>.rewrite.hwpx`) that uses the original as a template. It holds all of the edited text but not the pictures in the body and tables. What was left out or changed is listed on ⚠️ lines (`warnings` in `--json`).

#### Skip reason codes

Every entry in `skipped` carries a `reasonCode`. The `reason` sentence is for people and may be reworded between releases; the code stays the same, so programs should branch on the code.
The list is exported as `PATCH_SKIP_CODES` (type `PatchSkipCode`). The same codes appear in `skipped` of CLI `patch --json`, on the `사유 코드(위 차례): …` line of the MCP `patch_document` result (same order as the skip lines above it), and as `reasonCode` on the lock reasons from the session's `capability()`.
Entries with `partial: true` (marked "partial" below) were applied, but not exactly as edited.

| Code | Meaning |
|---|---|
| `BLOCK_OUT_OF_RANGE` | block index is outside the document |
| `CELL_OUT_OF_RANGE` | cell coordinates are outside the table |
| `DUPLICATE_EDIT` | the same block, cell or paragraph was edited twice; only the first edit is applied |
| `EDIT_FORMAT` | malformed edit (text is not a string, a table block without cell edits, an edited HTML table that cannot be read) |
| `SOURCE_MAP_MISS` | the paragraph, block or section could not be located in the original (header, text box or caption area, text mismatch) |
| `TABLE_MAP_MISS` | the table could not be matched to an original table (table count, coordinates or cell boundaries differ) |
| `CELL_MAP_MISS` | the cell text could not be matched to the original cell |
| `MERGED_CELL` | a cell covered by a merge, or no original cell at those coordinates |
| `COARSE_ALIGN` | a block whose pairing is doubtful in a large, heavily edited document |
| `VERIFY_MISMATCH` | the re-read text differed from the edit, so the edit was rolled back |
| `UNSUPPORTED_BLOCK` | a kind of block that cannot be edited (image, separator, ...) or an edit that does not fit the block |
| `CAPTION_EDIT` | table caption |
| `BLOCK_KIND_CHANGE` | changing the kind of a block (paragraph to table and the like) |
| `STYLE_ONLY` | the text is unchanged and only formatting or heading level was edited |
| `STYLE_NOT_APPLIED` | the text went in, but its emphasis, sub/superscript, or heading or quote style could not be made (partial) |
| `MATH_EDIT` | editing, adding or removing an equation |
| `INLINE_OBJECT` | an edit that overlaps an equation, overlapped characters, a form object or a click-here field |
| `CONTROL_CHAR` | new text or a paragraph containing control characters (tab, field, ...) |
| `RANGE_TAG` | replacing a whole paragraph that carries range tags (highlight, character style) |
| `WHITESPACE_UNSTABLE` | text that would read back as different text (such as the auto-generated shape caption "사각형입니다."). Text that differs only in spacing is written as is |
| `FORCED_LINE_BREAK` | line boundaries of a paragraph or cell with forced line breaks cannot be kept |
| `PARA_SPLIT` | partial edit of a fragment of one paragraph that was split into several blocks |
| `HEAD_MARKER` | the paragraph head marker (bullet, auto number, check box) belongs to the paragraph shape; only the text is applied (partial). An edit that only checks or unchecks the box is not applied |
| `HWP_RECORD_UNSAFE` | HWP 5.x records are not laid out as expected, so the paragraph cannot be edited safely |
| `TEXT_SLOT_MISSING` | no paragraph or text node to put the text in (an empty cell without a paragraph and the like) |
| `FOOTNOTE_MARK` | removing a footnote text or reference mark; the footnote stays and only the body is applied |
| `FOOTNOTE_TEXT` | the footnote text edit could not be applied; only the body is applied |
| `CELL_COMPLEX` | the cell holds a nested table, text box or formatted runs, so its text positions cannot be trusted |
| `CELL_IMAGE` | changing a picture inside a cell |
| `CELL_OBJECT_MOVE` | moving a picture or table inside a cell; it stays where it was |
| `NESTED_TABLE` | adding or removing a nested table, or nesting too deep |
| `CELL_LINE_CHANGE` | an edit that changes the number of lines (paragraphs) in a cell could not be applied |
| `CELL_LINE_MERGED` | a line added to a cell was merged into its last paragraph instead of a new paragraph (partial) |
| `CELL_LINE_LEFT_EMPTY` | the paragraph of a line removed from a cell remains as an empty paragraph (partial) |
| `NO_EDITABLE_CELL` | a table with no editable cell (only from the capability check) |
| `TABLE_STRUCTURE` | changing the column count, cell count or merges |
| `TABLE_ROW_CHANGE` | adding or removing rows could not be applied |
| `TABLE_ROW_KEPT` | a row removed from a one-column table remains as an empty row (partial) |
| `EMPTY_TABLE` | a new table with no content |
| `TABLE_BORDER_MISSING` | the border definition for a new table could not be created |
| `STRUCTURE_OFF_ADD` | adding a block was skipped because of `structure: false` |
| `STRUCTURE_OFF_REMOVE` | removing a block was skipped because of `structure: false` |
| `BLOCK_ADD_UNSUPPORTED` | this block cannot be added (its kind, its position, no paragraph to clone) |
| `BLOCK_REMOVE_UNSUPPORTED` | this block cannot be removed (its kind, its position, a paragraph holding objects) |
| `OBJECT_PARA_TEXT_ONLY` | a paragraph holding an object or section definition is kept and only its text is cleared (partial) |
| `NEW_PARA_PLACEMENT` | the new paragraph went to a different position than in the edited Markdown (partial) |
| `NEW_HEADING_PLAIN` | no heading paragraph to clone, so the new heading went in with body formatting (partial) |
| `IMAGE_SWAP_NOT_FOUND` | the original picture to replace could not be located |
| `IMAGE_SWAP_SHARED` | the same picture is used in several places, so one place cannot be replaced |
| `IMAGE_SWAP_NO_FILE` | the new picture file could not be read |
| `IMAGE_SWAP_FORMAT` | a picture format that cannot be swapped in |
| `IMAGE_SWAP_FAILED` | an error while replacing the picture |
| `LINK_AS_TEXT` | a link could not be made into a hyperlink and was written as literal text (partial) |

## 💻 CLI

[Parallel batch benchmarks and limits](parallel-batch.md)

Use `--ocr-mode <mode>` to control text OCR. The mode works with a space or an equals sign, as in `--ocr-mode off` or `--ocr-mode=off`.

- `auto` is the default. For PDFs, kordoc uses cached OCR models to read scanned pages and text in large images. Standalone images use OCR automatically.
- `on` enables OCR for pages and images that need it, including smaller images and logos. kordoc downloads missing models on first use.
- `off` skips text OCR, including automatic OCR.
- `force` runs OCR on every PDF page, including pages with a text layer.

The CLI still accepts `--ocr` for `on`, `--no-ocr` for `off`, and `--ocr-force` for `force`. Combining `--ocr-mode` with any of these options causes an error.

For PDFs, `--formula-ocr` controls formula recognition independently. Standalone images recognize formulas as part of image OCR.

`--jobs N` runs whole-file conversions in parallel using N reusable processes (default: 1). With `--jobs > 1`, multiple inputs require `-d` and distinct filename stems, including across extensions. Per-file failures do not stop other files, and any failure sets a nonzero exit status. If a worker process dies (for example, it runs out of memory), only that file fails with failure JSON and a fresh worker converts the remaining files. Completion messages and failure JSON arrive in completion order. More workers use more memory; tiny files may be slower, and OCR already uses native CPU threads. This does not parallelize pages within one document or change the JavaScript/MCP APIs.

If the `-o` extension does not match the output format (HWPX as `result.docx`, Markdown as `result.hwp`), kordoc saves nothing and tells you the right extension or command. A name without an extension is saved as is.

```bash
# convert
npx kordoc business-plan.hwpx                       # print to terminal
npx kordoc report.hwp -o report.md                  # save to file (images in images/report/)
npx kordoc *.pdf -d ./converted/                    # batch conversion
npx kordoc *.pdf --jobs 4 -d ./converted/           # parallel batch (4 reusable processes)
npx kordoc review.hwpx --format json                # JSON (blocks + pages + metadata)
npx kordoc review.pdf --format chunks               # RAG structure chunks (breadcrumbs + standalone tables)
npx kordoc report.hwpx --pages 1-3                  # page range (parse warnings such as a non-overlapping range go to stderr one per line for Markdown output, JSON carries warnings)
npx kordoc scan.pdf --ocr-mode on                   # built-in OCR for pages and images that need it
npx kordoc scan.pdf --ocr-mode force                # OCR on every page
npx kordoc report.pdf --ocr-mode off                # skip text OCR
npx kordoc locked.hwpx --password 'secret'          # password-protected HWPX/HWP3/HWP5
npx kordoc exam.pdf --no-tables                     # turn off PDF table detection
npx kordoc doc.pdf --format json --no-images        # no images (also --plain, --html-tables)

# fill forms
npx kordoc fill form.hwpx -f '성명=홍길동,주소=서울' -o filled.hwpx
npx kordoc fill form.hwpx -j values.json -o filled.hwpx            # also fills {{variables}} and {{#lists}} typed in the form
npx kordoc fill form.hwpx --dry-run                                 # list fields only (incl. click-here and blank "Name:" lines)
npx kordoc fill form.hwpx -j fields.json --dry-run                  # cell (table, row, col) per key and array index, writes nothing
npx kordoc fill form.hwpx -j values.json --formats '{"날짜":"yy.mm.dd"}' # per-field value format (ddd = Korean weekday, hh:mm = the time in the value: "yyyy. m. d.(ddd) hh:mm")
npx kordoc fill form.hwpx -j values.json --require-unique           # refuse if one key matches 2+ spots
npx kordoc fill form.hwpx -j values.json --mask                     # don't echo filled values to stdout
npx kordoc fill --template gian -j values.json -o draft.hwpx        # built-in draft template (--list-templates)

# generate · edit · verify
npx kordoc generate report.md -o report.hwpx --preset 보고서         # Markdown → official HWPX
npx kordoc generate report.md -o report.hwp --preset 보고서          # save as HWP (5.0) — needs npm install @rhwp/core
npx kordoc patch original.hwpx edited.md -o patched.hwpx            # format-preserving patch (.hwp auto)
npx kordoc patch original.hwpx edited.md --json --silent            # applied count, skipped edits, verification residual as JSON
npx kordoc to-hwpx document.hwp                                     # HWP → HWPX (5.x keeps formatting; -o needed when a same-name .hwpx exists)
npx kordoc to-hwpx document.hwp --engine hancom                     # Windows: save with Hancom Office itself, no pop-ups (HWP 3.x keeps formatting too); auto: hancom when installed
npx kordoc compare old.hwp new.hwpx                                 # document diff (exit 1 when they differ, --json)
npx kordoc seal form.hwpx --image stamp.png --anchor "(인)" -o sealed.hwpx
npx kordoc memo report.hwpx --anchor "phrase" --text "memo text" -o reviewed.hwpx   # attach a memo to an anchor phrase (.hwp converts to HWPX keeping formatting)
npx kordoc lock report.hwpx --password 'abc-2027' -o report-locked.hwpx   # copy with an open password (.hwp converts to HWPX first)
npx kordoc unlock report-locked.hwpx --password 'abc-2027' -o report.hwpx # copy without the open password (locked HWP becomes HWPX)
npx kordoc validate output.hwpx                                     # HWPX structure validation (ZIP, required parts, XML)
npx kordoc lint report.md                                           # 27-rule notation linter (md/txt or documents, '-' = stdin, exit 1 on errors)
npx kordoc lint report.hwpx --numbers --styles                      # + body↔table number check, per-level style deviations (review lists)
npx kordoc lint report.md --gate --preset report                    # document gate: notation/style errors + AI-style (slop) and structure (why→what→how) findings → exit 1
npx kordoc lint-blocks blocks.json                                  # block-level review: {blocks:[{id,text,table?}],options} → block and offset for each finding (for editing tools)
npx kordoc lint budget.hwpx --budget                                # budget review: line-item multiplication check, table totals, total-row position, foreign currency (KRW first, exchange rate), change baseline
npx kordoc generate report.md --preset report --total-row bottom --json  # table total-row position (default top), result JSON {output, preset, bytes, warnings}
npx kordoc generate report.md -o report.hwpx --preset report --gate # no file when the gate fails (docs/gongmun-logic.md)
npx kordoc profile agency-form.hwpx                                 # table format profile JSON → generate --profile
npx kordoc levels agency-sample.hwpx                                # per-marker-level font/size/bold → generate --levels
npx kordoc generate report.md -o report.hwpx --levels-from agency-sample.hwpx  # apply a sample's level styles
npx kordoc measure public-report.pdf --preset 보고서                 # measure a report PDF: margins, line spacing, per-level (□ㅇ-※) font/size, chapter cell colour
npx kordoc generate report.md -o report.hwpx --preset 보고서 --layout public-report.pdf  # apply the measured look on top of the preset (explicit options win; not with --plain)
npx kordoc generate body.md -o new.hwpx --template dept-form.hwpx   # new content in a department sample's styles: title table, contact line, summary box, □○-·※ levels, tables, note bands
npx kordoc generate report.md -o report.hwpx --preset report --agency 국세청  # central-ministry house style (measured on 2,670 press releases, 52 agencies + 공통)
npx kordoc pack build report1.hwpx report2.hwpx report3.hwpx --name Gwangyang -o gwangyang.kpack  # agency pack from your own documents (docs/agency-pack-en.md)
npx kordoc pack info gwangyang.kpack --guide                        # pack summary and writing guide
npx kordoc generate new.md -o new.hwpx --pack gwangyang.kpack          # new document in the pack's style (--pack-kind press …)

# PII masking
npx kordoc redact complaint.hwpx -o redacted.hwpx                   # format-preserving masking + re-scan (exit 2 if anything remains)
npx kordoc redact complaint.hwpx --mask-char '*' -o redacted.hwpx   # mask character (default ●)
npx kordoc redact contract.hwp --rules rrn,phone,crn --json --dry-run  # pick rules + per-location report only (crn, IP are opt-in)
npx kordoc redact complaint.hwpx --rules rrn,phone,email,name,address -o redacted.hwpx  # names and addresses too (opt-in)
npx kordoc redact complaint.hwpx --model -o redacted.hwpx            # names and addresses with a learned model too (see below)
npx kordoc redact roster.hwpx --rules phone,name --keep 02-450-1234 --keep 김민수 -o redacted.hwpx  # text to keep (see below)
npx kordoc redact notice.pdf                                        # PDF/DOCX/etc.: masked .redacted.md only

# render
npx kordoc render approval.hwpx -o preview.svg                      # layout-preserving SVG (reflow when cache-less)
npx kordoc render approval.hwpx --format png --pages 2-4 -d ./pages # also PNG, JPEG, HTML, PDF
npx kordoc render approval.hwpx --reflow-mode charAll -o preview.svg # reflow line breaking: keep (word, default) | charAll (character)

# models · watch
npx kordoc models --status                          # OCR model status (--export/--import for air-gapped sideloading)
npx kordoc check-ocr-models --status-only           # status only as JSON (without the flag, missing models are downloaded)
npx kordoc check-formula-models --status-only       # formula OCR models (MFD+MFR+tokenizer, ~155MB) status only
npx kordoc watch ./inbox -d ./converted             # folder watch (keeps subfolders)
npx kordoc watch ./docs --webhook https://api/hook  # webhook notification
```

- A human must check PII-masking results before publication. Text inside images is outside automatic detection. With the `address` rule on, the capture location (EXIF/XMP latitude and longitude) of JPEG and PNG photos inside HWPX and HWP files is cleared too.
- `redact --keep <text>` (repeatable; MCP `redact_document` `keep`; library `redactText`/`redactMarkdown` `keep`) leaves text you want to keep,
  such as an office phone number or the official in charge, unmasked from the start. A hit is kept when it equals a keep entry (ignoring
  spaces, hyphens, dots, brackets and letter case) or appears as a whole word inside one (the number in "가온시청 031-123-4567"); a hit
  that only shares some characters is masked. The same rule applies in the body, tables, headers and preview text, and the re-scan does
  not count kept text as residual. Author fields in document info and memos are masked even when listed. `kept` in the `--json` report is
  the number of body hits left unmasked. With several files, a failed file stays in the report array with `output: null`, `error`
  and `code` (one file that fails prints `null`). The comparison is exported as `redactKeepMatcher(keep)`.
- `redact --model` also finds names and addresses with the learned model
  [schift-io/schift-ko-pii-ax-v1](https://huggingface.co/schift-io/schift-ko-pii-ax-v1), next to the dictionary and context rules
  (it turns the name and address rules on). It catches the shapes the rules skip on purpose — bare names without context
  ("이수아는 …"), masked names (`홍○동`, `김영*`), spaced names (`정 하 늘`) and addresses with only a 동 or lot number — and masks
  them the same way (surname and 시·군·구 kept). The int8 model (151MB; `--model q4` is 81MB) is downloaded once into
  `~/.cache/kordoc/models/schift-pii/` with SHA-256 verification and needs `onnxruntime-node` (optional dependency). It adds
  tens to ~200ms of CPU time per 512-token chunk. On a closed network, copy the same cache files from an online PC.
  The model is not in the npm package and is downloaded only when turned on. kordoc pins the 2026-11-23 revision, which carries the
  Schift License v2.0 (Apache 2.0 plus a revenue threshold: entities above USD 10M annual revenue need a commercial license for
  revenue-generating use; research, evaluation and non-profit use are always allowed). From the 2026-12-24 revision the model
  repository carries v2.1: commercial use by entities above USD 1M annual revenue or 50 employees needs a contract, and use by a
  government body or public institution in its operations counts as commercial use (the model files are identical). Check the
  terms with Schift before using the model in an institution's work. The rules used without `--model` are kordoc's own code and
  are not affected.
- `watch -d` keeps the subfolder structure. When two documents share a name and differ only in extension (`report.hwpx`, `report.pdf`), the first one converted is saved as `report.md`, the next as `report.pdf.md`, and the log says so. Images of Markdown results go to `images/<result name>/`, as with `kordoc -d` (`--format json` keeps them as base64 in the JSON). `--format` takes the same values as a conversion (`markdown`, `md`, `json`, `chunks`).
- `check-ocr-models` and `check-formula-models` download missing models — pass `--status-only` to inspect only.
- Windows Command Prompt and PowerShell pass `*` through unexpanded, so commands that take several files (conversion, `to-hwpx`, `redact`, `pack build`) expand names such as `*.pdf` themselves. PowerShell 5.1 garbles Korean text sent through `>`; use `-o` to write a file.
- Text files (manuscripts for `generate` and `lint`, the edited copy for `patch`, JSON and CSV for `fill -j` and `--rows`) are read as UTF-8, UTF-16 with a BOM, or CP949, so CSV saved by Excel on Korean Windows works as is.
- `lint` parses documents (HWPX, HWP, PDF, …) and checks the body. Parsed text collapses repeated spaces and turns bold into `**`,
  so the 2-space "끝."/attachment rules and the bold-overuse rule only run on manuscripts (md/txt). `--numbers`/`--styles` are review lists and do not change the exit code.
- `generate` strips chat-paste artefacts (invisible characters, `【…†…】` citation tags, escaped `\*\*bold\*\*`) and reports them as a warning.
- `generate` leaves HTML comments (`<!-- … -->`) out of the body (write `\<!--` for the literal characters). Reference links (`[text][1]` with `[1]: url`) become links and their definition lines are dropped. Definitions whose target is not a link, or that nothing refers to, stay as text.
- HWPX `patch` also checks the result at the byte/structure level (untouched entries byte-identical, replaced XML strictly well-formed, tags preserved in text-only sections) and fails instead of writing a broken file. `--no-verify` skips it together with the re-parse check (HWP 5.x patches are not covered).
- Commands that write files (conversion `-o`/`-d`, `to-hwpx`, `render`, `render-worker`, `crop`, `tables`, `seal`, `memo`, `lock`, `unlock`, `patch`, `fill`, `generate`, `profile`, `pack build` (samples), `redact`) refuse to write when the output is the same file as an input, including names that differ only in case, hard links and symbolic links.
- `lock` takes a password of 5 to 44 ASCII letters, digits and symbols. It locks the body, pictures and preview text the same way Hancom Office does (AES-256) and drops the first-page preview picture. The title and author in the document properties stay readable without the password. A forgotten password cannot be recovered, and a short one can be guessed by software, so choose a long one. `unlock` does not open distribution documents or Hancom DRM documents.
- `fill -f` starts a new field wherever a comma is followed by `name=`. Use `-j values.json` when a value contains such text.
- `to-hwpx --json` also reports failures as JSON on stdout: one file gives `{"success": false, "input", "error", "code"}` and exit 2; several files or a folder put `error` and `code` on the failed entries of the summary JSON and exit 1. Conversion warnings still appear on stderr with `--json` and are listed in the JSON `warnings`.
- When the reader closes the pipe early (`kordoc doc.hwpx | head`), kordoc ends without an error message. The exit status is whatever was already set (usually 0).

### Failure contract — machine-readable failure JSON

Conversion failures emit the JSON below to stdout in every `--format` and exit 1 — branch on `code`.

```json
{ "success": false, "fileType": "hwpx", "file": "report.hwpx", "error": "…", "code": "ENCRYPTED" }
```

- A failure is always a `success:false` object, so it never collides with success output (text or arrays). With multiple inputs these objects follow one another, one per failure. They are indented over several lines, so do not split the output by line.
- Exit codes and fields are stable; `code` values are only ever added. The `error` string is for humans, not part of the contract.

| `code` | Meaning |
|---|---|
| `ENCRYPTED` | open password required (`--password`) or wrong |
| `DRM_PROTECTED` | Hancom document security (DRM) — cannot be opened |
| `UNSUPPORTED_FORMAT` | unsupported format |
| `CORRUPTED` | signature mismatch or unrecoverable damage |
| `IMAGE_BASED_PDF` | scanned PDF without a text layer (needs `--ocr-mode on`) |
| `ZIP_BOMB` / `DECOMPRESSION_BOMB` | decompression-bomb guard triggered |
| `NO_SECTIONS` | no body sections |
| `OUTPUT_TOO_LARGE` | output serialization exceeds the runtime string limit |
| `MISSING_DEPENDENCY` | optional dependency not installed (onnxruntime-node, …) |
| `EMPTY_INPUT` | empty input |
| `FILE_NOT_FOUND` | input path does not exist (ENOENT) |
| `PARSE_ERROR` | any other parse failure |

### Image bundles — `images/<document name>/manifest.json`

With `-o`/`-d`, images go to a per-document folder `images/<document name>/` with a `manifest.json` (converting several documents into one folder never overwrites images). `--format json --image-refs` keeps only paths instead of bytes.

```json
[ { "name": "image_001.png", "mimeType": "image/png", "bytes": 68, "source": "BinData/image1.png" } ]
```

- `mimeType` is detected from the file header (magic bytes); `source` is the path inside the original container.
- `--chart-images` renders chart assets into this bundle. Generated images have no `source` path. Use `mimeType` to identify the file format.

Native HWPX charts and HWP 5.x OLE charts with a verified location follow the document’s saved page assignment. In chart-only HWPX sections without saved line positions, explicit page breaks can separate inline charts. If the page counts disagree and Kordoc cannot locate a chart, a full export puts its link at the end of the document. With `--pages`, Kordoc skips that chart and reports a warning. Some charts use a simplified drawing of the source data, so colors and label positions can differ from the original.

---

## HTTP API

Run `kordoc serve` with Node.js 24.15 or later. The server listens on `127.0.0.1:8787` by default.

```sh
kordoc serve
```

Send one document per request.

```sh
curl --fail-with-body \
  -H 'Content-Type: application/octet-stream' \
  --data-binary @document.hwpx \
  http://127.0.0.1:8787/v1/parse
```

The response includes `fileType`, `markdown`, and `warnings`. Add `?blocks=true` to include structured blocks. For background processing, post the same body to `/v1/jobs`. The response includes HTTP 202 and a `Location` header. Send a GET request to that location to check the job and retrieve its result. After you have the result, send DELETE to the same location to free the job record before its retention period ends.

Keep the server's SQLite queue and files in a persistent `--data-dir`. When binding to a non-loopback address, set `KORDOC_SERVE_TOKEN` and send it as a bearer token. For limits, retry behavior, and proxy settings, see the [HTTP API reference in Korean](http-api.md).

## 🤖 MCP Server

Automatic setup: [`npx -y kordoc setup`](#ai-agent-integration-mcp--30-seconds). Manual registration:

```bash
codex mcp add kordoc -- npx -y kordoc mcp          # Codex
```

```json
{ "mcpServers": { "kordoc": { "command": "npx", "args": ["-y", "kordoc", "mcp"] } } }
```

On Windows, if Claude Desktop can't find `.cmd`, use `"command": "cmd", "args": ["/c", "npx", "-y", "kordoc", "mcp"]`.

**23 tools**

| Tool | Description |
|------|-------------|
| `parse_document` | HWP/HWPX/PDF/XLSX/DOCX/PPTX/PPT/ODT → Markdown (with metadata) |
| `detect_format` | format detection via magic bytes |
| `parse_metadata` | fast metadata only |
| `parse_pages` | a page range only. HWP/HWPX without a typesetting cache use pages counted by re-flowing the lines (`reflow_pages=false` keeps the section approximation) |
| `parse_table` | the Nth table only |
| `parse_chunks` | RAG structure chunks — heading/outline breadcrumbs + standalone table chunks. With `row_pages`, table chunks carry per-row source page ranges |
| `compare_documents` | compare two documents (cross-format). A changed block shows the new text with the old text below it, a changed table lists each cell as old → new (chart values are shown as a table). Above 200,000 characters the unchanged blocks are left out |
| `parse_form` | form fields as JSON. Click-here fields are in `clickHereFields` (name, guide text, current value), `{{variables}}` typed in the form are in `variables`. Past 200,000 characters the reply stops at a field boundary and gives `next_offset` (pass it as `field_offset` to continue) |
| `fill_form` | fill a form (HWPX format-preserving, format/uniqueness guards, built-in `template`, values from a JSON `fields_file` — values stay out of the conversation and the reply shows only their lengths). ⚠️ lines in the reply name keys whose value was overwritten and fields left unfilled, with the reason |
| `patch_document` | apply edited Markdown back into the original HWPX/HWP, format preserved |
| `convert_to_hwpx` | HWP → HWPX — HWP 5.x keeps its formatting (fonts, paragraph shapes, tables, pictures, shapes, equations, headers, footnotes, charts), HWP 3.x carries text and tables only. Needs `output_path` when a same-name .hwpx already exists |
| `extract_profile` | table format profile JSON from a reference HWPX — reuse via `generate_document`'s `profile_path` |
| `generate_document` | Markdown (tables/equations/charts) → HWPX, official-document presets (table total row goes right under the header by default — `total_row`), department template `template_path`, agency pack `pack_path`, report PDF look `layout_path` (needs `preset`) |
| `build_agency_pack` | a few agency documents (HWPX) → agency pack (.kpack): picks a representative template, strips original text, writes a writing guide ([agency packs](agency-pack-en.md)) |
| `agency_pack_info` | agency pack summary and writing guide — read it before writing a manuscript for the pack |
| `writing_guide` | Writing rules measured from an agency pack's samples (or the built-in `광진구` profile): section order, item counts, line endings, notation and common phrases. Read it before drafting; check the draft with `lint_document` (`pack_path` or `writing`) |
| `lint_document` | official-document review — notation always, plus opt-in style/slop/logic/number/budget checks (calculation basis, table totals, foreign currency, increase basis); each finding has line and column |
| `place_seal` | float a stamp/signature image over an anchor phrase |
| `add_memo` | attach a memo (Hangul "insert memo") to an anchor phrase — body text and formatting untouched. Read existing memos with `parse_document`'s `memos` |
| `render_document` | render HWPX/HWP as typeset to PNG/JPEG (inline) or SVG/HTML/PDF files — lets the AI visually check generated/edited output. An HWPX PNG without `pages` is one stacked image. When stacking would shrink the text past reading (from about 8 A4 pages), it returns one image per page like HWP (first 8 pages in the reply) |
| `redact_document` | PII detection + format-preserving masking (HWPX/HWP incl. headers, footnotes, previews and document info, with a re-scan; other formats: masked Markdown). `keep` lists text to leave unmasked |
| `crop_regions` | crop rendered regions (tables/images/paragraphs/shapes) from page images at true scale + regions.json |
| `extract_tables` | table classification (data / org-chart-like / uncertain) + page·bbox + policy-based crops — org charts as images, data tables as structure. Past 200,000 characters the reply stops at a table boundary and gives `next_offset` (pass it as `table_offset` to continue) |

Parsing, rendering, conversion, generation and lint tools run at most two at a time (further calls wait their turn), and one call is limited to 10 minutes. When the client cancels a call or the time limit passes, the tool answers with an error, parsing stops between pages, and the stopped call writes no files. Tools that write results refuse, before writing anything, when any file they would write (page files, crops, regions.json and tables.json included) is the same file as an input document, template, image or value file (hard links included).

---

## 📚 API

### Parsing

| Function | Description |
|----------|-------------|
| `parse(buffer, options?)` | auto format detection → Markdown + `IRBlock[]` (a file path string works too) |
| `parseHwpx` · `parseHwp` · `parseHwp3` · `parseHwpml` | HWPX · HWP 5.x · HWP 3.x (1996–2002) · HWPML only — all `(buffer, options?)` |
| `parsePdf` · `parseDocx` · `parsePptx` · `parsePpt` · `parseXlsx` · `parseXls` · `parseOdt` | PDF · DOCX · PPTX · PPT (PowerPoint 97-2003) · XLSX · XLS (Excel 97–2003, BIFF8) · ODT only |
| `parseImage(buffer, options?)` | images (PNG/JPG/WebP/TIFF/GIF/BMP/AVIF/HEIC/PCX) only — built-in OCR always on |
| `detectFormat(buffer)` | synchronous magic-byte detection — returns `hwpx` for ZIP and `hwp` for OLE2 for backward compatibility |
| `await detectZipFormat(buffer)` | ZIP entries → `hwpx` · `xlsx` · `docx` · `pptx` · `odt` · `unknown` |
| `detectOle2Format(buffer)` | OLE2 streams → `hwp` · `xls` · `unknown` |

To tell ZIP formats apart, call `await detectZipFormat(buffer)` when `detectFormat()` returns `hwpx`.

<a id="format-specific-functions"></a>**Format-specific functions** (`parseHwpx`, `parsePdf`, …) apply parser options only. They ignore the post-processing options `parse()` applies to the result: stripping image bytes for `images: false`, `classifyTables`, `rowPages`, `plain`, `joinSpacedLabels`, `htmlTables`, `htmlCellLinks`, the per-page markdown `pages` result, and `signal`. Use `parse()` when you need the same result (per-page markdown is also available via `blocksToPages(result.blocks)`). Conflicting options (`htmlTables: true` with `tableFormat`), an unknown `tableFormat` value, and invalid OCR option values are rejected by the same rules as `parse()` (`success: false`).

### Compare · forms · editing

| Function | Description |
|----------|-------------|
| `compare(bufferA, bufferB, options?)` | IR-level document comparison |
| `extractFormFields(blocks)` / `extractFormSchema(blocks)` | form field recognition / + type, required, empty inference |
| `fillForm(input, values, outputFormat?)` | fill a form — `"markdown"` (default) · `"hwpx"` · `"hwpx-preserve"`, returns `{ output, format, fill }` |
| `fillFormFields(blocks, values)` | replace field values on IRBlock[] |
| `fillHwpx(buffer, values)` | direct HWPX XML manipulation (format-preserving) |
| `extractClickHereFields(buffer)` | inspect HWPX click-here (CLICK_HERE) fields — names and guide text |
| `extractVars(buffer)` | names and kinds (`value`, `section`) of the `{{variables}}` typed in an HWPX |
| `resolveBuiltinTemplate(name)` / `readBuiltinTemplate(t)` | look up / load built-in draft templates (`gian` · `gian-simple`) |
| `patchHwpx(original, editedMarkdown, options?)` | edited Markdown → format-preserving HWPX patch. The original may be a Uint8Array (Buffer) or ArrayBuffer; invalid input returns `success: false` instead of throwing |
| `patchHwp(original, editedMarkdown, options?)` | edited Markdown → format-preserving HWP 5.x binary patch |
| `openHwpxDocument(bytes, options?)` | `HwpxSession` incremental block-patch session for editors |
| `patchHwpxBlocks(bytes, edits, options?)` | one-shot block edits without a session |
| `placeSealHwpx(buffer, seals)` | float stamp/signature images over anchor phrases |
| `addMemoHwpx(buffer, memos)` | attach memos to anchor phrases — `{ anchor, text, author?, occurrence? }` |
| `lockHwpx(buffer, password)` · `unlockHwpx(buffer, password)` | copy with / without an open password (`Uint8Array`); 5 to 44 ASCII characters |
| `validateHwpx(buffer)` | HWPX structure validation — ZIP, mimetype, required parts, XML well-formedness |

### Generate · render

| Function | Description |
|----------|-------------|
| `markdownToHwpx(markdown, options?)` | Markdown → HWPX (theme, format profile, page options, official-document presets) |
| `hwpxToProfile(buffer)` | reference HWPX → table format profile JSON (reuse via `markdownToHwpx(md, { profile })`) |
| `buildAgencyPack(name, samples, into?)` · `loadAgencyPack(buf)` · `packTemplate(pack, kind?)` | build / read an agency pack and get the template for a document kind — `markdownToHwpx(md, { template: packTemplate(pack) })` ([agency packs](agency-pack-en.md)) |
| `markdownToPdf(markdown, options?)` / `blocksToPdf(blocks, options?)` | Markdown / IRBlock[] → PDF (install `puppeteer-core` separately). `blocksToPdf` keeps line breaks inside a paragraph; `markdownToPdf` joins them with a space (pass `breaks: true` for the `markdown` returned by `parse()`). Pass pictures as `images: result.images` (or bytes keyed by picture URL). HWP and HWPX blocks carry their pictures, so `blocksToPdf` embeds them as is. Block formulas `$$…$$` are always drawn; inline `$…$` follows `inlineMath` (on by default in `blocksToPdf`, off in `markdownToPdf` and `renderHtml`). With `breaks`, lines indented four or more spaces are read as paragraphs, not code |
| `renderHtml(blocks, options?)` | IRBlock[] → print-ready HTML (no puppeteer; raw HTML passes only allowed tags, plus CSP) |
| `renderHwpxToSvg(buffer, options?)` | HWPX → layout-preserving SVG — multi-page, highlights, shapes; `reflow` when cache-less |
| `renderDocument(input, { format, pages?, … })` | HWPX / HWP (5.x) → per-page svg/png/jpeg or document html/pdf assets + `RenderScene` (page-local pt bboxes, deterministic region ids) |
| `rasterizePageSvg(pageSvg, widthPt, heightPt, { format?, maxWidthPx?, … })` | one page SVG string → png/jpeg. Passing page SVG straight to sharp (librsvg) misplaces text: librsvg ignores `x` lists and `textLength` |
| `extractRenderedRegions(input, { types?, pages?, … })` | crop table/image/paragraph/shape regions from page images at true scale |
| `extractTables(input, { policy?, … })` | table classification (data / org-chart-like / uncertain) + render-region join + policy-based crops |

### Text · conversion helpers

| Function | Description |
|----------|-------------|
| `lintGongmunText(text, { document?, parsed? })` | 27 official-notation rules + 2 AI-slop rules (`document: true` adds document-level attachment / "끝." checks; `parsed: true` for text parsed from a document skips manuscript-only rules) |
| `redactMarkdown(text, options?)` / `redactText(...)` | PII detection + masking at text level (file level: CLI `redact`, MCP `redact_document`). Pass learned-model spans as `modelSpans` to merge them into names and addresses. `keep` leaves listed text unmasked and reports the count as `kept` |
| `redactKeepMatcher(keep)` | The keep comparison used by masking, `(hit, text containing it, offset) => keep?`; `undefined` when no entry has two or more characters |
| `findPhotoLocations(buffer)` | Names of embedded photos that still carry a capture location (latitude and longitude): JPEG and PNG in HWPX, HWP 5.x, DOCX, PPTX, XLSX and ODT. Coordinates are not returned |
| `loadPiiModel({ variant? })` | Person-name and address model (schift-ko-pii-ax-v1, int8 or q4) — feed `await m.detect(text)` to `redactMarkdown(text, { rules, modelSpans })` on the same `text` |
| `blocksToChunks(blocks, options?)` | RAG structure chunks — heading/outline breadcrumbs + standalone table chunks |
| `blocksToMarkdown(blocks)` | IRBlock[] → Markdown |
| `blocksToPages(blocks)` | IRBlock[] → `[{ pageNumber, markdown }]` |

### Types

```typescript
import type {
  ParseResult, ParseSuccess, ParseFailure, FileType,
  IRBlock, IRBlockType, IRTable, IRCell, CellContext, RowPageRange,
  DocumentMetadata, ParseOptions, ErrorCode, OutlineItem, InvisibleText,
  DiffResult, BlockDiff, CellDiff, DiffChangeType,
  FormField, FormResult, FormFieldType, FormFieldSchema, FormSchemaResult,
  FillResult, HwpxFillResult, FillOutputFormat, FillFormOutput,
  ClickHereField, BuiltinTemplate,
  PatchOptions, PatchResult, PatchSkip,
  HwpxTheme, MarkdownToHwpxOptions, PageOptions,
  PrintPreset, PrintOptions, PageMargin,
  RenderSvgOptions, RenderSvgResult,
  SealOp, SealPlacement, PlaceSealResult,
  ValidateResult, ValidateIssue,
  RedactRule, RedactOptions, RedactHit, RedactTextResult,
  DocChunk, ChunkOptions, GongmunLintFinding,
  OcrProvider, WatchOptions,
} from "kordoc"
```

---

## 📂 Supported Formats

| Format | Engine | Highlights |
|--------|--------|-----------|
| **HWPX** (Hancom 2020+) | ZIP + XML DOM | manifest, nested tables, merged cells, corrupted-ZIP recovery, real page boundaries from the typesetting cache, open passwords, form check boxes and radio buttons |
| **HWP 5.x** (Hancom legacy) | OLE2 + CFB | distribution-copy decryption, open passwords, corrupted-CFB recovery, footnotes/hyperlinks, 21 control chars, image extraction, real page boundaries |
| **HWP 3.x** (1996–2002) | single binary | Johab → Unicode, 5,893 Hanja/symbol lookup, nested paragraphs, arae-a (archaic Hangul), open passwords |
| **HWPML 2.x** (XML-based HWP) | XML DOM | HeadingType-based headings, merged cells, DoS guards |
| **PDF** | hayro (wasm) | ruled, clip-based and borderless tables, XY-Cut reading order, two-column pages, headings, footnotes/endnotes, math-font recovery, OCR, underline/links, image extraction, text-quality signals |
| **XLSX** (Excel) | ZIP + XML DOM | shared strings, merged cells, multiple sheets, formula display, cell hyperlinks and `HYPERLINK` formulas with a literal address (→ `[text](url)`), date cells to ISO, large-sheet streaming, sheet pictures with `xlsxImages` (pictures in the drawing part → image blocks and `images` after the sheet table, in drawing order with shape text; a picture part shared by several pictures is read once under one name; extensionless parts are identified by bytes; SVGs with scripts become .bin; with `imageAlt`, the description from xdr:cNvPr descr) |
| **XLS** (Excel 97–2003) | OLE2 + BIFF8 | Workbook stream, SST shared strings, cell/sheet extraction, cell hyperlinks and `HYPERLINK` formulas with a literal address (external targets → `[text](url)`, same as XLSX), sheet pictures with `xlsxImages` (the MsoDrawingGroup picture store plus picture shapes in the sheet's MsoDrawing → image blocks and `images` after the sheet table and text boxes, in drawing order; PNG/JPEG/EMF/WMF/PICT/TIFF, DIB as BMP; decoding and byte limits as for PPT pictures; with `imageAlt`, the description from the shape property table), summary information (title, author, keywords, dates) |
| **DOCX** (Word) | ZIP + XML DOM | style-based headings, numbering (real number labels), footnotes and endnotes, hyperlinks (also inside notes), legacy form fields (check boxes → ☒/☐, drop-downs → the selected entry), image extraction |
| **ODT** (OpenDocument Text) | ZIP + XML DOM | Paragraphs, headings (with their chapter number, "1.1 Purpose", when text:outline-style in styles.xml defines one), superscripts/subscripts, nested lists (check box bullets keep `☐`/`☑`/`☒`), links, merged and repeated table cells, and metadata. Headers and footers (style:header and style:footer of the page styles in styles.xml, first-page and left-page variants included) come once before and after the body like DOCX (only page styles in use; hidden variants, page number fields and pictures are left out). Reads text box and custom shape content in anchor order and extracts footnote and endnote text. Image frames yield the in-package picture (or a picture embedded as office:binary-data) of their first rendition as an image block (`images`: PNG, JPEG, GIF, BMP, WMF, EMF, TIFF, SVG, WebP; extensionless parts are identified by manifest media type or bytes; SVGs with scripts become .bin; pictures outside the package or at external URLs are not read; pictures inside footnotes and comments are not emitted; with `imageAlt`, the frame's svg:desc or svg:title); chart objects become tables with `charts`; formula objects (MathML) become LaTeX (inline `$…$` in the paragraph, `$$…$$` for `display="block"` when the paragraph has no other text). Form controls become text where they sit (check boxes `☐`/`☑` and radio buttons `○`/`●` with their labels, the text of input fields, the selected list items). Page ranges and encrypted documents are unsupported. |
| **PPTX** (PowerPoint) | ZIP + XML DOM | presentation order (sldIdLst), one slide = one page, shapes in stored order (on-screen reading order with `pptxOrder: "position"`: top to bottom, left to right, title first), section names and title placeholders as headings, two-level body bullet lists (bullets and numbering inherited from the shape, layout and master text styles), merged tables, speaker notes (as quotes), equations (OMML → LaTeX, inline `$…$`, display `$$…$$`), image extraction (embedded OLE objects as their preview picture, Excel objects as sheet tables with `charts`), hidden slides skipped. Chart/SmartArt text: warning only |
| **PPT** (PowerPoint 97-2003) | OLE2 + records ([MS-PPT]) | live records only via the user-edit chain and persist directory, one slide = one page, shapes in drawing order (on-screen order like PPTX with `pptxOrder: "position"`), title placeholder headings, bulleted paragraphs as lists (paragraph levels → nested lists; bullets a paragraph leaves unset are inherited per text type from the main master, then the document defaults), auto-numbered paragraphs as numbered lists (scheme and start number from the PP9 extension → markers such as `a)`, `(1)`, `①`, `A.`), other text-box paragraphs, WordArt text (as paragraphs), superscripts/subscripts, Excel objects (OLE; sheet tables instead of the preview picture with `charts`), text hyperlinks (text ranges whose click opens an external address → `[text](address)` as for PPTX; jumps to slides stay plain text), tables (group shapes whose tableProperties has fIsTable → a grid built from the cell rectangles, larger rectangles as merged cells, border lines dropped), picture shapes as images in drawing order (`images`, PNG/JPEG/EMF/WMF/PICT/TIFF from the Pictures stream, DIB as BMP; QR, blank-image and format conversion work as for PPTX; with `imageAlt`, the description from the shape property table), speaker notes (quote), slide comments (`memos`; as with legacy PPTX comments, the anchor is the slide title), hidden slides skipped, slide number/date/footer placeholders dropped (a slide number field inside text becomes the slide number), summary information (title, author, dates). Master numbering styles and encrypted files are not covered yet |
| **Images** (PNG/JPG/WebP/TIFF/GIF/BMP/AVIF/HEIC/PCX) | sharp + built-in OCR (BMP and PCX via the built-in decoder, HEIC via `npm install libheif-js`) | screenshots, scans, faxes and phone photos as direct input, multi-page TIFF and DCX page by page, tables recovered from raster rules. JPEG 2000, PSD etc. are rejected with the format name |

---

## 🔒 Security

- Guards against ZIP and decompression bombs, XXE, path traversal and SSRF — details in [SECURITY.md](../SECURITY.md).
- **Invisible text notice**: white text on a white ground (every color channel at 248 or above) and text under 3pt stay in the output (Markdown unchanged) and are reported as facts. The block that holds the text carries `invisibleText: [{ text, chars, reason }]` (`text` first 80 characters, `chars` without spaces, `reason` `"color"`, `"size"`, `"mode"` or `"hidden"`; text inside a table cell is marked on the table block; up to 200 places per document), and every place of four characters or more adds one `INVISIBLE_TEXT` to `warnings` (up to 20; the message has `1/3곳`, the reason, the character count and the first 40 characters; shorter places get a single line when they add up to 20 characters or more). Hidden text with no visible text in between counts as one place. Covers HWPX, HWP 5.x, DOCX (body, headers, footers and notes; color and size set directly on the run), PDF and Excel (XLSX and XLS). In Excel, text in hidden sheets, rows and columns (`"hidden"`), white text in cells without a fill, text under 3pt and cells whose number format draws nothing (`;;;`, `"mode"`) are checked. Adjacent cells count as one place and `cells` holds the sheet address (cells `"B3:D9"`, hidden rows `"5:20"`, hidden columns `"C:D"`, none for a hidden sheet; `page` is the sheet number). White text in cells that conditional formatting or a table style may fill, or on a sheet with a background picture, is not reported, and conditional formats that turn text white are not evaluated. In PDF, text under 3pt, text that is never painted (text rendering mode 3 or fully transparent, `"mode"`) and white text are checked. A PDF does not record cell or paragraph backgrounds, so a line of white text counts as visible when at least four of nine evenly spaced points on it sit on something other than white (a fill, image, pattern or thick line). The white layer of shadowed or outlined titles, text drawn off the page and the white parts of check boxes and radio buttons are left out. The OCR text layer laid over a scanned page image is not hidden text and is not reported. Text counts as visible when the closest fill behind it, among paragraph, cell, table, text box and page background, is not white. Meant for apps that hand documents to an AI and need to catch instructions a person cannot see: kordoc does not judge, so harmless text such as an agency name typed in white next to a logo is reported too. White text over an ungrouped picture or shape placed behind it, over a master page or over an HWPX or HWP highlighter mark is also reported (telling would take page layout); DOCX text color inherited from styles is not checked. Hidden comments, DOCX hidden text (`w:vanish`) and hidden PPTX slides are still left out of the output and reported as `HIDDEN_TEXT_FILTERED`.
- **Air-gapped networks**: `KORDOC_OFFLINE=1` blocks all outbound traffic, and `KORDOC_ROOT=<dir>` confines MCP file access to that directory. Offline install bundles and moving models: [docs/offline-deployment-en.md](offline-deployment-en.md).

---

## License

[MIT](../LICENSE). This project includes the following open-source software:

- **rhwp** (MIT, edwardkim) — HWP5 distribution-copy decryption and lenient CFB parsing algorithms, the draft templates in `templates/`
- **claw-hwp** (MIT, DoHyun468) — OOXML chartSpace assembly, floating stamp placement metrics, secure-fill format engine, validate check set
- **OpenDataLoader PDF** (Apache 2.0, Hancom Inc.) — PDF table detection algorithm
- **hml-equation-parser** (Apache 2.0, Open Bapul) — HML equation parsing
- **PaddleOCR** (Apache 2.0, PaddlePaddle) — derived text OCR engine (PP-OCRv5 korean)
- **Pix2Text** (MIT, breezedeus) — formula OCR (MFD/MFR) algorithm port. Models are downloaded at runtime and not redistributed — the MFD weights are based on Ultralytics YOLOv8 (AGPL-3.0), so commercial or closed products relying on formula OCR should check those terms separately
- **cfb** (Apache 2.0, SheetJS) — HWP5 OLE2 container parsing
- **hayro** (Apache 2.0 OR MIT, The Hayro Authors) — PDF engine (shipped as wasm; crate notices in `THIRD_PARTY/hayro-pdf.txt`)
- **PDF.js** (Apache 2.0, Mozilla) — text-chunk rules, operator numbering and PDF string decoding re-implemented
- **JSZip** (MIT, Stuart Knightley et al.) — ZIP-based format parsing

Full notices are in [NOTICE](../NOTICE) and license texts in `THIRD_PARTY/` — both ship in the npm package.
