# kordoc

**모두 파싱해버리겠다.** Parse them all.

[![npm version](https://img.shields.io/npm/v/kordoc.svg)](https://www.npmjs.com/package/kordoc)
[![npm downloads](https://img.shields.io/npm/dm/kordoc.svg)](https://www.npmjs.com/package/kordoc)
[![GitHub stars](https://img.shields.io/github/stars/chrisryugj/kordoc?style=flat)](https://github.com/chrisryugj/kordoc/stargazers)
[![license](https://img.shields.io/npm/l/kordoc.svg)](LICENSE)
[![MCP Registry](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fregistry.modelcontextprotocol.io%2Fv0%2Fservers%3Fsearch%3Dio.github.chrisryugj%2Fkordoc%26version%3Dlatest&query=%24.servers%5B0%5D.server.version&label=MCP%20Registry&color=blue)](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.chrisryugj/kordoc)

> *Korea's document hell is second to none. Built by a civil servant who survived seven years in it.*

kordoc lets AI read and write Korean government documents. It converts HWP 3.x/5.x, HWPX, HWPML, PDF, XLS/XLSX, DOCX, PPTX and images (PNG/JPG/WebP/TIFF/GIF/BMP/AVIF/HEIC/PCX) to Markdown and structured data, and writes HWPX or HWP government documents from Markdown. Use it as a library, CLI, HTTP API, or MCP server.

[한국어](README.md) · [Türkçe](README-TR.md) · [Usage guide](docs/usage-en.md) · [Benchmarks](docs/benchmarks-en.md) · [Changelog](CHANGELOG.md)



![kordoc output for the same statute annex given as HWP, HWPX, PDF and a scanned image](docs/readme-hero.gif)

<sub>Actual output for one statute annex given as HWP, HWPX, PDF and a scanned image. All four read the merged cells (`rowspan`, `colspan`) into the same table structure. OCR turns on automatically for images.</sub>

- 📊 **0.965 overall on the public PDF benchmark**: opendataloader-bench, 200 documents, higher than the 12 parsers on the public leaderboard (as recorded on 2026-09-29; measured on 4.24.50). [Measurement details](docs/benchmarks-en.md#pdf--markdown--opendataloader-bench)
- 🇰🇷 **100% Korean document table structure match**: all **10,344 visible tables** from 2,424 original HWPX documents. [Validation](#validation)
- 🧩 **Published in the Claude plugin directory**: **1,700+ installs** (as of 2026-11-14). Also listed on the official MCP Registry.

If this saves you time, a GitHub ⭐ helps others find it.

Videos (Korean): [public benchmark run](https://youtu.be/9kRbwiTRQLs) (2026-09-27 cut, 1 min 31 sec) · [batch form filling demo](https://youtu.be/Q13GmgDcIw0)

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
| Claude Desktop, Claude Code, Cursor, Codex and others | `npx -y kordoc setup` finds installed clients and registers the MCP server |
| VS Code, Cursor | Use the buttons below |
| Agent skills marketplace | [Below](#agent-skills) — agents that read `.agents/plugins`, plus Codex and Claude Code |
| Claude apps | Find kordoc in the plugin directory and install it |
| Other MCP clients | Official MCP Registry [`io.github.chrisryugj/kordoc`](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.chrisryugj/kordoc) or [manual setup](docs/usage-en.md) |

[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_kordoc-0098FF?style=flat-square&logo=visualstudiocode&logoColor=white)](https://insiders.vscode.dev/redirect/mcp/install?name=kordoc&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22kordoc%22%2C%22mcp%22%5D%7D) [![Install in Cursor](https://img.shields.io/badge/Cursor-Install_kordoc-000000?style=flat-square&logo=cursor&logoColor=white)](https://cursor.com/en/install-mcp?name=kordoc&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImtvcmRvYyIsIm1jcCJdfQ%3D%3D)

Restart the client to use **23 tools** for parsing, comparison, generation, review, rendering and more. If registration fails, see [manual MCP setup and installation troubleshooting](docs/usage-en.md).

### Agent skills

Install the `kordoc` skill and its MCP server. The Codex listing is [`.agents/plugins/marketplace.json`](.agents/plugins/marketplace.json).

Codex and Claude Code use the same plugin directory (`plugins/kordoc`).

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
npx kordoc scan.pdf --ocr -o scan.md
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

- **Read**: Markdown, IR, page text, RAG chunks, local OCR (handwriting included), QR code values in images (`--qr-codes`), one image format for all images (`--image-format png|webp`), chart data as tables and SmartArt as lists (`--charts`, HWP, HWPX, DOCX, PPTX, XLSX)
- **Compare and edit**: Block/cell diffs, format-preserving HWPX/HWP patches, new content in a sample's format
- **Create**: Markdown → HWPX or HWP (HWP needs `npm install @rhwp/core`, then `-o doc.hwp`), government-document presets, department templates (`--template`) and the look of a report PDF (`--layout`), TOC page numbers, tables, equations and charts
- **Convert**: HWP 5.x → HWPX keeping its formatting (fonts, paragraph shapes, tables, pictures, shapes, equations, headers, footnotes, charts; distribution-protected and track-changes documents included). PDF, DOCX and others become HWPX from what was read with `-o document.hwpx`
- **[Agency packs](docs/agency-pack-en.md)**: Build a house-style pack (`.kpack`) from a few of your own agency documents and write new documents in that style
- **Fill forms**: Fields, click-here controls, two draft templates and seal placement
- **Review**: Notation and public-language rules, structure and AI-writing gate, budget calculation checks, block-level lint for open documents (`lint-blocks`)
- **View and protect**: HWPX/HWP previews and region crops, PII masking (opt-in learned model for names and addresses, `--model`)

Extract Markdown for format-preserving patches with `--keep-layout-tables`. Unsupported edits are skipped with a reason. [Format-preserving editing](docs/usage-en.md#format-preserving-editing) · [Full CLI reference](docs/usage-en.md#-cli)

## Validation

Results use fixed corpora and reference criteria. Measured on: default 4.22.14 (2026-10-19) · render layout and statute annexes 4.24.24 (2026-10-30) · HWP → HWPX conversion 4.24.29 (2026-10-31) · OCR 4.24.32 (2026-11-01) · PDF tables 4.24.35 (2026-11-01) · PDF text and opendataloader-bench defaults and OCR on 4.24.50 (2026-11-07) · KoOCR-Bench 4.24.68.

| Target | Population | Result |
| --- | --- | --- |
| HWPX | 2,424 documents · 10,344 tables | Table structure match **10,344/10,344 · 100%** |
| HWP 5.x ↔ HWPX | 1,130 pairs · 4,314 tables | Paired-document table structure match **100%** |
| HWP 5.x → HWPX conversion | 264 pairs saved by Hangul (232 compared attribute by attribute) | Attribute match **99.21%** · exact **69/232** · text **264/264** · 80 documents checked side by side in Hangul |
| PDF text | 744 pairs | Character recall **99.887%** · precision **99.685%** · reading order **99.398%** · word-boundary F1 **99.131%** |
| PDF tables | 708 pairs · 2,331 tables | Detection **99.83%** · structure match **98.24%** · cell F1 **0.9919** |
| HWPX reflow | 25,187 multiline paragraphs (12 folders) | All line starts match **24,941/25,187 · 99.02%** |
| Nested PDF tables (text layer) | 29 documents · 101 tables | Structure and cell content **101/101 · 100%** |
| Statute annexes | 272 documents · 346 tables | HWP **346/346**, PDF **343/346 · 99.13%** |
| All PDFs | 1,729 scored out of 1,911 documents | Text coverage **99.80%** |
| OCR | 53 documents · 102 pages · 65 tables | CER **0.0237** · character recall **99.33%** · table structure **33/65** |
| KoOCR-Bench v2.0c (external) | public 877 pages (tables, text, handwriting, order) | total **0.906** by default · tables **0.916** · handwriting **0.921** · order **0.914** · heading recall 0.930 |
| opendataloader-bench | 200 PDF documents | Overall **0.965** with defaults · **0.967** with `ocr: true` · 0.939 with OCR off (4.22.14) |
| HWPX render layout | 1,565 Hancom PDF pairs (1,508 with matching page counts) · 111,480 text runs · 4,300 images | Text position (±1.5pt) **106,904 · 95.9%** · image position (±2pt) **4,213 · 98.0%** |

Table structure, cell content and visual fidelity are separate metrics. The nested-table 100% applies only to these 101 tables, not all PDF parsing or page layout. See [benchmark details](docs/benchmarks-en.md) for scope, exclusions, per-option scores and reproduction.

## Recent updates

Latest release: **[4.25.51](https://github.com/chrisryugj/kordoc/releases/tag/v4.25.51)** · 2026-12-07

| Version | What changed | Measured change |
| --- | --- | --- |
| 4.25.51 | patch (HWPX) no longer skips table edits in documents that still hold tables marked deleted by change tracking, and edits inside nested-table cells are no longer dropped without a skipped entry (#287). HWP omits tables and pictures deleted by change tracking (#281); DOCX reads direct paragraph outline levels, tracked moves, custom XML, non-breaking hyphens and ruby base text (#282-#285); PPTX keeps hyperlinks when relationship XML is written differently (#280) | Edits applied in the reported repro: 1/4 → **4/4** · 4,280 HWP/HWPX/DOCX/PPTX corpus files: 2 DOCX changed (3 headings and 1 hyphen restored, 0 worse) |
| 4.25.50 | Rendering and fresh layout now match Hancom PDFs for large cells holding nested tables that span pages (fresh layout drew their text on top of each other), text-box sizes, empty column-break paragraphs after floating tables, floating tables that start at the end of a page and run two or more pages, and tables stacked in one paragraph | Page count match on 2,591 Hancom PDF pairs: stored lines 2,585 → **2,587**, fresh layout 2,573 → **2,576** (0 docs worse) · administrative handbook fresh layout also matches at **384 pages** · 5,638 tests, 0 failures |
| 4.25.49 | Fresh layout now splits page-spanning tables, top-and-bottom tables and wrapped tables like Hancom's saved layout, starts the next column of two-column bodies below paper-anchored bands, and keeps first-page cell lines of split nested tables inside the page. The notation checker's loanword, public-language and spelling word lists gained 61 entries checked against National Institute of Korean Language sources (#279) | Fresh-layout page count match on 2,591 Hancom PDF pairs 2,565 → **2,573**, stored lines **2,585** unchanged (0 docs worse) · fresh-layout line vertical match 362,703 → **362,933** lines · 5,629 tests, 0 failures |
| 4.25.48 | Fresh layout measures spaces in Korean fonts that have no space width (Sinmyeong family) with the Latin font, and fixes the width of soft-hyphen bullets. A page-break blank paragraph at the end of a document prints its page like Hancom, and HWP → HWPX copies record the Hangul version that saved the original | Page count match on 2,591 Hancom PDF pairs: stored lines 2,583 → **2,585**, fresh layout 2,562 → **2,565** (0 docs worse) · English exam sheet 14 → **9 pages** (Hancom 8) · 5,613 tests, 0 failures |
| 4.25.47 | Rendering now breaks pages like Hancom PDFs for section files with several section definitions, tables with more than 4,096 cells, page-spanning tables in multi-column sections, HWP files with pictures or tables on master pages, paper-relative object sizes and trailing blank paragraphs at section ends | Page count match on 2,591 Hancom PDF pairs: stored lines 2,574 → **2,583**, fresh layout 2,559 → **2,562** (0 docs worse) · 5,277-row annex 1 → **162 pages** (Hancom 162) · 5,610 tests, 0 failures |

See the [changelog](CHANGELOG.md) for earlier releases and details.

## FAQ

**How do I convert an HWP or HWPX file to Markdown?**
Run `npx kordoc document.hwp -o document.md`. It reads the file directly, without Hancom Office. Convert many files at once with `npx kordoc *.hwpx -d ./output`.

**How do I let Claude, Cursor or another AI agent read Korean documents?**
Run `npx -y kordoc setup` to register the MCP server. The agent can then read, compare and fill HWP, PDF and Excel files from a file path.

**Does it work on an air-gapped network?**
Yes. `KORDOC_OFFLINE=1` blocks all outbound traffic, and OCR runs on the local CPU with no API key. [Offline deployment](docs/offline-deployment.md)

**Can I use it for RAG indexing?**
`--format chunks` emits structure chunks with heading breadcrumbs plus standalone table chunks. Use `--table-format gfm` (API: `tableFormat: "gfm"`) for tables without HTML. From Python or Java, use the [Python SDK](sdk/python/README.md) or [Java SDK](sdk/java/README.md).

**Can I get OCR line boxes or use another model?**
`--ocr --ocr-lines --format json` exports line boxes and confidence (plus ranked readings with probabilities per line with `--ocr-line-candidates 3`, and per-character confidence, box and alternatives with `--ocr-chars 3`); `--ocr-det` and `--ocr-det-long-side` select the detector and resolution, and `--ocr-rec handwriting|auto` selects the handwriting recognizer. `--page-images png` also returns the page the OCR path read as an image. [OCR lines and models](docs/usage-en.md#ocr-lines-and-models)

## Documentation and security

- Run `kordoc serve` on Node.js 24.15 or later for single-file parsing and queued jobs. [HTTP API quick start](docs/usage-en.md#http-api)
- [Usage guide](docs/usage-en.md): complete CLI, MCP tools, APIs and format support
- [Java SDK](sdk/java/README.md) · [Python SDK](sdk/python/README.md): parse from Java and Python systems through a resident engine worker ([worker protocol](docs/parse-worker-protocol.md), Korean)
- [Government-document generation](docs/gongmunseo-engine-spec.md) · [Architecture](docs/architecture.md)
- [Offline deployment](docs/offline-deployment.md): `KORDOC_OFFLINE=1`; MCP file scope with `KORDOC_ROOT`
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
