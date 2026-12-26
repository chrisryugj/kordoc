# kordoc

**모두 파싱해버리겠다.** Parse them all.

[![npm version](https://img.shields.io/npm/v/kordoc.svg)](https://www.npmjs.com/package/kordoc)
[![npm downloads](https://img.shields.io/npm/dm/kordoc.svg)](https://www.npmjs.com/package/kordoc)
[![GitHub stars](https://img.shields.io/github/stars/chrisryugj/kordoc?style=flat)](https://github.com/chrisryugj/kordoc/stargazers)
[![license](https://img.shields.io/npm/l/kordoc.svg)](LICENSE)
[![MCP Registry](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fregistry.modelcontextprotocol.io%2Fv0%2Fservers%3Fsearch%3Dio.github.chrisryugj%2Fkordoc%26version%3Dlatest&query=%24.servers%5B0%5D.server.version&label=MCP%20Registry&color=blue)](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.chrisryugj/kordoc)

> *Korea's document hell is second to none. Built by a civil servant who survived seven years in it.*

kordoc lets AI read and write Korean government documents. It converts HWP 3.x/5.x, HWPX, HWPML, PDF, XLS/XLSX, DOCX, PPT/PPTX and images (PNG/JPG/WebP/TIFF/GIF/BMP/AVIF/HEIC/PCX) to Markdown and structured data, and writes HWPX or HWP government documents from Markdown. Use it as a library, CLI, HTTP API, or MCP server.

[한국어](README.md) · [Türkçe](README-TR.md) · [Usage guide](docs/usage-en.md) · [Benchmarks](docs/benchmarks-en.md) · [Changelog](CHANGELOG.md)



![kordoc output for the same statute annex given as HWP, HWPX, PDF and a scanned image](docs/readme-hero.gif)

<sub>Actual output for one statute annex given as HWP, HWPX, PDF and a scanned image. All four read the merged cells (`rowspan`, `colspan`) into the same table structure. OCR turns on automatically for images.</sub>

- 📊 **0.966 overall on the public PDF benchmark**: opendataloader-bench, 200 documents, higher than the 12 parsers on the public leaderboard (as recorded on 2026-09-29; measured on 4.26.11). [Measurement details](docs/benchmarks/opendataloader-bench-en.md#pdf--markdown--opendataloader-bench)
- 🇰🇷 **100% Korean document table structure match**: all **10,344 visible tables** from 2,424 original HWPX documents. [Validation](#validation)
- 🧩 **Listed in the official ChatGPT and Claude plugin directories**: in ChatGPT, install kordoc from the Plugins menu ([how to use it](#chatgpt-plugin)). **1,700+ installs** from the Claude directory (as of 2026-11-14). Also listed on the official MCP Registry.

If this saves you time, a GitHub ⭐ helps others find it.

Videos (Korean): [public benchmark run](https://www.youtube.com/watch?v=9kRbwiTRQLs&list=PLRyhBXMKL7q0) (2026-09-27 cut, 1 min 31 sec) · [batch form filling demo](https://www.youtube.com/watch?v=Q13GmgDcIw0&list=PLRyhBXMKL7q0)

**Contents**: [Install](#install) · [Quick start](#quick-start) · [Features](#features) · [Validation](#validation) · [Recent updates](#recent-updates) · [FAQ](#faq) · [Documentation and security](#documentation-and-security)

## Install

Node.js **20+** · macOS / Linux / Windows

```bash
npm install kordoc
```

Run the CLI without installing it globally: `npx kordoc`. PDF text is read by a WebAssembly engine shipped in the package. OCR, image-format conversion and QR-reading dependencies are installed by default; omitting them with `--omit=optional` limits those features.

### Connect an AI agent

| Where | How |
| --- | --- |
| Standalone MCP installation | [Client setup guide](docs/usage-en.md) |
| VS Code, Cursor | Use the buttons below |
| Agent skills marketplace | [Below](#agent-skills) — agents that read `.agents/plugins`, plus Codex and Claude Code |
| ChatGPT apps | Find kordoc in the [plugin directory](https://chatgpt.com/plugins) and install it ([how to use it](#chatgpt-plugin)) |
| Claude apps | Find kordoc in the plugin directory and install it |
| Other MCP clients | Official MCP Registry [`io.github.chrisryugj/kordoc`](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.chrisryugj/kordoc) or [manual setup](docs/usage-en.md) |

[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_kordoc-0098FF?style=flat-square&logo=visualstudiocode&logoColor=white)](https://insiders.vscode.dev/redirect/mcp/install?name=kordoc&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22kordoc%22%2C%22mcp%22%5D%7D) [![Install in Cursor](https://img.shields.io/badge/Cursor-Install_kordoc-000000?style=flat-square&logo=cursor&logoColor=white)](https://cursor.com/en/install-mcp?name=kordoc&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImtvcmRvYyIsIm1jcCJdfQ%3D%3D)

Restart the client to use **23 tools** for parsing, comparison, generation, review, rendering and more. If registration fails, see [manual MCP setup and installation troubleshooting](docs/usage-en.md).

### ChatGPT plugin

kordoc is listed in the ChatGPT plugin directory. Attach a file and ask in plain language; no commands are needed.

1. Open **Plugins** in the ChatGPT sidebar (web, desktop or mobile), or go to [chatgpt.com/plugins](https://chatgpt.com/plugins).
2. Search for **kordoc**, select it and choose **Install plugin**.
3. Attach a file, type `@kordoc`, pick the plugin and say what you need. You can also pick it from **+** or **Plugins** in the message box.

| Task | Example request |
| --- | --- |
| Read a Korean file | `@kordoc Convert this HWP file to Markdown` |
| Write an official document | `@kordoc Turn this draft into an HWPX report` |
| Fill in a form | `@kordoc Fill in the blanks of this application form. Applicant: Hong Gildong, date: 2026-12-25` |
| Change wording | `@kordoc Replace "접수 마감" with "신청 마감" in this document and keep the formatting` |

The plugin runs the kordoc CLI in ChatGPT's code environment (Node.js 20+; the first run downloads the package from npm). Documents are processed there and are not sent to the developer. Whether you can install it depends on your plan, region and workspace settings ([OpenAI help](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt)).

### Agent skills

The Codex listing is [`.agents/plugins/marketplace.json`](.agents/plugins/marketplace.json).

Codex includes the skill and local MCP server. The [Claude directory](https://claude.ai/customize/plugins/id/23a6b941-e118-4efc-8a7a-1e226272277a%40anthropic-plugin-directory) and Claude Code ship the skill. See the [Claude skill guide](plugins/kordoc/README.md) for requirements and examples.

```sh
codex plugin marketplace add chrisryugj/kordoc
codex plugin add kordoc@kordoc

claude plugin marketplace add chrisryugj/kordoc
claude plugin install kordoc@kordoc
```

## Quick start

### CLI

```bash
npx kordoc document.hwpx -o document.md
npx kordoc *.pdf --jobs 4 -d ./output
npx kordoc document.pdf --format json --pages 1-3
npx kordoc scan.pdf --ocr-mode on -o scan.md
npx kordoc generate report.md --preset report -o report.hwpx
npx kordoc to-hwpx document.hwp -o document.hwpx
npx kordoc to-hwpx ./old-docs   # whole folder (subfolders too): .hwpx next to each file, existing ones skipped
npx kordoc document.pdf -o document.hwpx   # PDF, DOCX and others become HWPX from what was read (images included)
npx kordoc pack build report1.hwpx report2.hwpx report3.hwpx --name Gwangyang -o gwangyang.kpack   # agency pack (docs/agency-pack-en.md)
npx kordoc generate new-report.md --pack gwangyang.kpack -o new-report.hwpx
npx kordoc fill --template gian -j values.json -o draft.hwpx
npx kordoc lint report.hwpx --gate --preset report
```

`--jobs` converts files in parallel and increases memory use. [Batch conversion details](docs/parallel-batch.md)

### JavaScript / TypeScript

```typescript
import { parse, markdownToHwpx } from "kordoc"
import { writeFile } from "node:fs/promises"

const result = await parse("document.hwpx")
if (result.success) {
  console.log(result.markdown)
  // result.blocks: structured data; result.metadata: document metadata
}

const hwpx = await markdownToHwpx("# Plan\n\nBody text", {
  gongmun: { preset: "report" },
})
await writeFile("report.hwpx", Buffer.from(hwpx))
```

[Parse options, APIs, forms and rendering examples](docs/usage-en.md#-quick-start) · From Python or Java: [Python SDK](sdk/python/README.md), [Java SDK](sdk/java/README.md)

## Features

- **Read**: Markdown, IR, page text, RAG chunks, local OCR (handwriting included), QR code values in images (`--qr-codes`), one image format for all images (`--image-format png|webp`), chart data as tables and SmartArt as lists (`--charts`, HWP, HWPX, DOCX, PPTX, XLSX, ODT), chart drawings as PNG or WebP (`--chart-images`, HWP, HWPX, needs `@rhwp/core` and `sharp`)
- **Compare and edit**: Block/cell diffs, format-preserving HWPX/HWP patches, new content in a sample's format
- **Create**: Markdown → HWPX or HWP (HWP needs `npm install @rhwp/core`, then `-o doc.hwp`), government-document presets, department templates (`--template`) and the look of a report PDF (`--layout`), TOC page numbers, tables, equations and charts
- **Convert**: HWP 5.x → HWPX keeping its formatting (fonts, paragraph shapes, tables, pictures, shapes, equations, headers, footnotes, charts; distribution-protected and track-changes documents included). PDF, DOCX and others become HWPX from what was read with `-o document.hwpx`
- **[Agency packs](docs/agency-pack-en.md)**: Build a house-style pack (`.kpack`) from a few of your own agency documents and write new documents in that style
- **Fill forms**: Fields, click-here controls, two draft templates and seal placement
- **Review**: Notation and public-language rules, structure and AI-writing gate, budget calculation checks, block-level lint for open documents (`lint-blocks`)
- **View and protect**: HWPX/HWP previews and region crops, PII masking (opt-in learned model for names and addresses, `--model`)

Extract Markdown for format-preserving patches with `--keep-layout-tables`. Unsupported edits are skipped with a reason. [Format-preserving editing](docs/usage-en.md#format-preserving-editing) · [Full CLI reference](docs/usage-en.md#-cli)

## Validation

Results use fixed corpora and reference criteria. Measured with the 4.26.18 code (2026-12-27). The HWPX render layout row dates from 4.26.11 (2026-12-24) and the 80 documents checked side by side in Hangul from 4.24.29 (2026-10-31).

| Target | Population | Result |
| --- | --- | --- |
| HWPX | 2,424 documents · 10,344 tables | Table structure match **10,344/10,344 · 100%** |
| HWP 5.x ↔ HWPX | 1,130 pairs · 4,314 tables | Paired-document table structure match **100%** |
| HWP 5.x → HWPX conversion | 264 pairs saved by Hangul (232 compared attribute by attribute) | Attribute match **99.21%** · exact **70/232** · text **264/264** · 80 documents checked side by side in Hangul |
| PDF text | 745 pairs | Character recall **99.902%** · precision **99.690%** · reading order **99.537%** · word-boundary F1 **99.373%** |
| PDF tables | 709 pairs · 2,334 tables | Detection **99.79%** · structure match **98.71%** · cell F1 **0.9941** |
| HWPX reflow | 25,187 multiline paragraphs (12 folders) | All line starts match **24,971/25,187 · 99.14%** |
| Nested PDF tables (text layer) | 29 documents · 101 tables | Structure and cell content **101/101 · 100%** |
| Statute annexes | 272 documents · 346 tables | HWP **346/346**, PDF **343/346 · 99.13%** |
| All PDFs | 1,729 scored out of 1,911 documents | Text coverage **99.81%** |
| OCR | 53 documents · 102 pages · 65 tables | CER **0.0184** · character recall **99.49%** · table structure **34/65** |
| KoOCR-Bench v2.0c (external) | public 877 pages (tables, text, handwriting, order) | total **0.911** by default · tables **0.922** · text **0.868** · handwriting **0.922** · order **0.922** · heading recall 0.930 |
| opendataloader-bench | 200 PDF documents | Overall **0.966** with defaults · **0.967** with `ocr: true` · 0.940 with OCR off |
| HWPX render layout | 1,565 Hancom PDF pairs (1,519 with matching page counts) · 128,486 text runs · 5,227 images | Text position (±1.5pt) **123,814 · 96.4%** · image position (±2pt) **5,108 · 97.7%** |

Table structure, cell content and visual fidelity are separate metrics. The nested-table 100% applies only to these 101 tables, not all PDF parsing or page layout. See [benchmark details](docs/benchmarks-en.md) for scope, exclusions, per-option scores and reproduction.

## Recent updates

Latest release: **[4.26.18](https://github.com/chrisryugj/kordoc/releases/tag/v4.26.18)** · 2026-12-27

| Version | What changed | Measured change |
| --- | --- | --- |
| 4.26.18 | **PDF tables split across pages with different column counts come out as one table, and rosters with neither rules nor a header row are read as tables.** Cells merged with their neighbours in application forms, sub-item lines reported as headings, and per-page output and clause nesting in statute PDFs are fixed. DOCX parts can no longer be inflated outside the decompression limit, and `pages` no longer lists page numbers that were not selected. Includes four outside contributions | Cell F1 on 709 PDF table pairs against their originals: 0.9929 → **0.9941**, structure match 98.59 → **98.71%**; lines reported as headings: 28,544 → **24,378** (2,111 PDFs); blank cells in a 45-series scatter chart: 59,400 → **0** |
| 4.26.17 | **PDFs with a rule drawn between two columns, such as exam papers, are read column by column.** Ruled tables where only some cells carry a clip no longer break into fragments with blank cells, and numbered list lines and contents lines are no longer reported as headings. Date styles in form filling accept weekdays and times (`yyyy. m. d.(ddd) hh:mm`), form control values in ODT files are read, and Office files whose XML is written in UTF-16 now open. Includes nine outside contributions | Reading order of four exam papers against their originals: 0.865–0.963 → **0.973–0.986**; blank table cells in one plan document: 742 → **78**; lines reported as headings: 29,658 → **28,544** (2,111 PDFs); reading order on 877 scanned pages: 0.910 → **0.922** |
| 4.26.16 | **Lists and pages with boxes in PDFs are read in the order of the original.** In plan documents, the dates of lists such as `○ 용역 착수 … : ’26. 1.` no longer come out separately from their items or turn into tables, and a box in the middle of a page no longer moves behind the body text. A small raised `50%` after `1,172` is kept as `<sup>` instead of merging into `1,17250%`. In 4.26.15, cancelling OCR that runs in a worker thread could crash the whole process, so upgrade if your server or app does this | List values separated from their items: 2,276 → **209**; text returned after other text that stands below it: 516 → **55** places (2,111 PDFs); processes that crashed after a cancel (16 runs without the GPU): 13 → **0**; OCR character error rate 1.94 → **1.84%** |
| 4.26.15 | **OCR of scanned documents is faster, and paragraphs from PDFs are closer to the original.** Text lines in scanned PDFs and images are read by several CPU workers and, on a Mac, by the GPU. This uses about 300 MB more memory; set both `KORDOC_ORT_PROVIDERS=cpu` and `KORDOC_ORT_THREADS=2` to stay at the previous level. Fewer sentences in PDFs are split where a line wraps or merged with the next list item, and page numbers for HWP and HWPX files match Hancom's PDF output in more documents. Text in hidden Excel sheets, rows and columns is reported, and form filling no longer turns values such as `02-450-7114~5` into a different phone number | OCR of 10 scanned pages (Mac mini M4): 25.5 → **17.7 s** and 13.4 → **7.8 s**; PDF paragraphs split where the original has no break: 724 → **435** (765 documents); documents whose page count matches the Hancom PDF: 4,515 → **4,553** of 4,665; OCR character error rate 2.05 → **1.94%** |
| 4.26.14 | **White text hidden on a white page is now reported for PDFs.** Text that readers cannot see but an AI still receives is flagged on its block and in a warning, and nothing is removed. Excel objects embedded in Word and PowerPoint files become sheet tables with the `charts` option, and preview pictures of objects embedded in slides are returned. Word footnotes attached to a picture no longer go missing, and the title, author and dates of old Excel (XLS) files are read. Fields that were missing from the list in filled form tables are now included | PDFs in which white text on a white page was found: 0 → **126** of 2,111; XLS files with document properties: 0 → **14** of 20 |
| 4.26.13 | **Page numbers for HWP and HWPX files match Hancom's PDF output in more documents.** Fixed a 332-page report that came out as 942 pages because its tables store negative outer margins, exam papers that reported half their pages because the solutions are in endnotes, and documents that gained a page at every column change. In page previews, text in cells that continue on the next page no longer overlaps, and a table that follows a captioned table no longer slips to the next page | Documents whose page count matches the Hancom PDF: 4,428 → **4,472** of 4,666; words within 1pt in page previews: 91.88 → **93.17%** (4,640 documents) |

See the [changelog](CHANGELOG.md) for earlier releases and details.

## FAQ

**How do I convert an HWP or HWPX file to Markdown?**
Run `npx kordoc document.hwp -o document.md`. It reads the file directly, without Hancom Office. Convert many files at once with `npx kordoc *.hwpx -d ./output`.

**How do I let ChatGPT, Claude, Cursor or another AI agent read Korean documents?**
In ChatGPT, [install kordoc](#chatgpt-plugin) from the plugin directory. Use the [KorDoc skill](plugins/kordoc/README.md) in Claude. For Cursor, use the install button above.

**Does it work on an air-gapped network?**
Yes. `KORDOC_OFFLINE=1` blocks all outbound traffic, and OCR runs on that computer with no API key. [Offline deployment](docs/offline-deployment-en.md)

**Can I use it for RAG indexing?**
`--format chunks` emits structure chunks with heading breadcrumbs plus standalone table chunks. Use `--table-format gfm` (API: `tableFormat: "gfm"`) for tables without HTML. From Python or Java, use the [Python SDK](sdk/python/README.md) or [Java SDK](sdk/java/README.md).

**Can I get OCR line boxes or use another model?**
`--ocr-mode on --ocr-lines --format json` exports line boxes and confidence (plus ranked readings with probabilities per line with `--ocr-line-candidates 3`, and per-character confidence, box and alternatives with `--ocr-chars 3`); `--ocr-det` and `--ocr-det-long-side` select the detector and resolution, and `--ocr-rec handwriting|auto` selects the handwriting recognizer. `--page-images png` also returns the page the OCR path read as an image. [OCR lines and models](docs/usage-en.md#ocr-lines-and-models)

## Documentation and security

- Run `kordoc serve` on Node.js 24.15 or later for single-file parsing and queued jobs. [HTTP API quick start](docs/usage-en.md#http-api)
- [Usage guide](docs/usage-en.md): complete CLI, MCP tools, APIs and format support
- [Java SDK](sdk/java/README.md) · [Python SDK](sdk/python/README.md): parse from Java and Python systems through a resident engine worker ([worker protocol](docs/parse-worker-protocol.md), Korean)
- [Government-document generation](docs/gongmunseo-engine-spec.md) · [Architecture](docs/architecture.md)
- [Offline deployment](docs/offline-deployment-en.md): `KORDOC_OFFLINE=1`; MCP file scope with `KORDOC_ROOT`
- [gVisor sandbox](docs/sandbox.md): run the parser inside gVisor to protect the host (Linux; `KORDOC_SANDBOX=gvisor` or `docker --runtime=runsc`, Korean)
- [Security policy](SECURITY.md) · [MIT license](LICENSE) · [Third-party notices](NOTICE)

## Star History

<a href="https://star-history.dera.page/#chrisryugj/kordoc&type=timeline&legend=bottom-right">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://star-history.dera.page/svg?repos=chrisryugj/kordoc&type=timeline&theme=dark&legend=top-left" />
    <source media="(prefers-color-scheme: light)" srcset="https://star-history.dera.page/svg?repos=chrisryugj/kordoc&type=timeline&legend=top-left" />
    <img alt="Star History Chart" src="https://star-history.dera.page/svg?repos=chrisryugj/kordoc&type=timeline&legend=top-left" />
  </picture>
</a>

## About the Author

A local civil servant in Korea. Built this after seven years of wrestling HWP files at the Gwangjin-gu District Office in Seoul. Validated on thousands of real government documents across five public-sector projects.

License: [MIT](LICENSE)
