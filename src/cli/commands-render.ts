/** kordoc CLI 명령 — 렌더 — render·crop·tables·render-worker */

import { mkdirSync } from "fs"
import { dirname, resolve } from "path"
import { VERSION, toArrayBuffer, KordocError } from "../utils.js"
import { readInputFile } from "../shared/input-file.js"
import type { Command } from "commander"
import { assertOutputExt, createOutputGuard } from "./output-path.js"
import { writeResult } from "../shared/write-result.js"
import { commandError } from "./command-error.js"

// 옵션 값은 렌더 전에 옵션 이름을 적어 거절한다. 종전엔 --max-width abc·0·-100 이 래스터에서 "문서 처리 중 오류" 로만 끝났고,
// --padding -5000 은 1×1 화소 조각을 썼고, --reflow-mode charall(오타)은 말없이 keep 으로 돌았다
function maxWidthOption(v: unknown): number | undefined {
  if (v === undefined) return undefined
  const n = Number(v)
  if (!/^\d+$/.test(String(v)) || !Number.isSafeInteger(n) || n < 1) throw new KordocError(`--max-width 는 1 이상의 정수(px)여야 합니다: ${v}`)
  return n
}
function paddingOption(v: unknown): number {
  const n = Number(v)
  if (String(v).trim() === "" || !Number.isFinite(n) || n < 0) throw new KordocError(`--padding 은 0 이상의 수(pt)여야 합니다: ${v}`)
  return n
}
function reflowModeOption(v: unknown): "keep" | "charAll" {
  if (v !== "keep" && v !== "charAll") throw new KordocError(`--reflow-mode 는 keep|charAll 중 하나: ${v}`)
  return v
}

export function registerRenderCommands(program: Command): void {
  program
    .command("render <file>")
    .description("레이아웃 보존 렌더 — HWPX·HWP(5.x)를 SVG(기본, HWPX 는 전체 페이지 세로 스택)·HTML·PNG·JPEG·PDF로. 한컴 저장본은 조판 캐시 그대로, 캐시 없는 생성본·편집본은 순수 TS 조판(reflow, 기본 켬) — kordoc render 문서.hwpx -o 문서.svg / --format png --pages 2-4 -d ./pages / --format pdf -o 문서.pdf")
    .option("-o, --output <path>", "출력 경로 (단일 산출: svg 스택·html·pdf·한 쪽 png/jpeg. 기본: <입력>.<확장자>)")
    .option("-d, --out-dir <dir>", "페이지별 산출 디렉토리 (svg/png/jpeg 여러 쪽 → page_001.png …)")
    .option("--format <fmt>", "svg(기본) | html | png | jpeg | pdf")
    .option("--pages <range>", "렌더할 페이지 (1-based: 3 / 1-3 / 1,3,7-9)")
    .option("--max-width <px>", "래스터 최대 폭 px (기본 1400)")
    .option("--title <text>", "HTML/PDF 문서 제목")
    .option("--browser <path>", "PDF 용 Chromium 실행 파일 (기본: PUPPETEER_EXECUTABLE_PATH 또는 자동 탐지)")
    .option("--highlight <terms>", "검색어 형광펜 (쉼표 구분)")
    .option("--no-reflow", "순수 TS 조판 끄기 (조판 캐시 없는 문서가 빈 페이지로 나올 수 있음)")
    .option("--reflow", "순수 TS 조판 켜기 — 기본값과 같다 (옛 안내 호환, #97)")
    .option("--reflow-mode <mode>", "reflow 줄바꿈 모드: keep(어절) | charAll(글자)", "keep")
    .option("--silent", "진행 메시지 숨기기")
    .action(async (file: string, opts) => {
      try {
        const rootOpts = program.opts()
        const output: string | undefined = opts.output ?? rootOpts.output
        const outDir: string | undefined = opts.outDir ?? rootOpts.outDir
        const silent: boolean = opts.silent ?? rootOpts.silent
        // 루트 --format(markdown 기본) 이 서브커맨드 뒤 --format 을 흡수한다(cli-options 회귀) — 기본값이 아니면 그 값을 쓴다
        const fmt: string = opts.format ?? (rootOpts.format && rootOpts.format !== "markdown" ? rootOpts.format : "svg")
        const pages: string | undefined = opts.pages ?? rootOpts.pages
        if (!["svg", "html", "png", "jpeg", "pdf"].includes(fmt)) throw new KordocError(`--format 은 svg|html|png|jpeg|pdf 중 하나: ${fmt}`)
        // -d 로 쪽마다 낼 때는 -o 를 쓰지 않는다(html·pdf 는 -d 가 있어도 -o 한 파일)
        const exts = { svg: [".svg"], html: [".html", ".htm"], png: [".png"], jpeg: [".jpg", ".jpeg"], pdf: [".pdf"] }[fmt]!
        if (!outDir || fmt === "html" || fmt === "pdf") assertOutputExt(output, exts, `--format ${fmt} 결과이니 ${exts.join("·")} 로 저장하거나 --format 을 확장자에 맞춰 주세요`, [file])
        const maxWidthPx = maxWidthOption(opts.maxWidth), reflowMode = reflowModeOption(opts.reflowMode)
        const highlights = opts.highlight ? String(opts.highlight).split(",") : undefined
        const absPath = resolve(file)
        const stem = file.replace(/\.hwpx?$/i, "")
        if (fmt === "svg" && !outDir && !pages && !/\.hwp$/i.test(absPath)) {
          // 종전 동작(HWPX) — 전체 페이지 세로 스택 SVG 한 파일. HWP5 는 통합 렌더러(페이지별)
          const outPath = resolve(output ?? stem + ".svg")
          // -o 가 입력 자신(또는 그 별칭)이면 쓰지 않는다: 종전엔 원본 HWPX 를 SVG 글로 덮었다
          createOutputGuard([absPath])([outPath])
          const { renderHwpxToSvg } = await import("../render/index.js")
          const buffer = await readInputFile(absPath)
          const result = await renderHwpxToSvg(toArrayBuffer(buffer), { highlights, reflow: opts.reflow, reflowMode, password: rootOpts.password })
          mkdirSync(dirname(outPath), { recursive: true })
          writeResult(outPath, result.svg)
          if (!silent) {
            process.stderr.write(`[kordoc] 렌더 (${result.pageCount}페이지, ${result.width}x${result.height}pt, 텍스트 ${result.stats.texts}·이미지 ${result.stats.images}·표 ${result.stats.tables}) → ${outPath}\n`)
            for (const w of result.warnings) process.stderr.write(`[kordoc] ⚠️ ${w}\n`)
          }
          return
        }
        const { renderDocument, assertSvgFilesSize } = await import("../render/index.js")
        const { scene, assets } = await renderDocument(absPath, {
          format: fmt as "svg" | "html" | "png" | "jpeg" | "pdf", pages, highlights, reflow: opts.reflow, reflowMode,
          maxWidthPx, title: opts.title, browserExecutablePath: opts.browser, password: rootOpts.password,
        })
        const ext = fmt === "jpeg" ? "jpg" : fmt
        const written: string[] = []
        if (fmt === "html" || fmt === "pdf" || (assets.length === 1 && !outDir)) {
          const outPath = resolve(output ?? stem + "." + ext)
          createOutputGuard([absPath])([outPath])
          mkdirSync(dirname(outPath), { recursive: true })
          writeResult(outPath, assets[0].data)
          written.push(outPath)
        } else {
          if (!outDir) throw new KordocError(`페이지 ${assets.length}장 산출은 --out-dir 이 필요합니다 (한 쪽만 내려면 --pages 로 선택)`)
          const outPaths = assets.map(a => resolve(outDir, `page_${String(a.page).padStart(3, "0")}.${ext}`))
          // 쓰기 전에 모든 쪽 파일을 함께 본다 (하나라도 입력이면 아무것도 쓰지 않는다)
          createOutputGuard([absPath])(outPaths)
          assertSvgFilesSize(assets)
          mkdirSync(resolve(outDir), { recursive: true })
          assets.forEach((a, i) => {
            writeResult(outPaths[i], a.data)
            written.push(outPaths[i])
          })
        }
        if (!silent) {
          process.stderr.write(`[kordoc] 렌더 ${fmt} (${scene.pages.length}페이지 중 ${assets.length}건, 텍스트 ${scene.stats.texts}·이미지 ${scene.stats.images}·표 ${scene.stats.tables}·도형 ${scene.stats.shapes}) → ${written.length === 1 ? written[0] : resolve(outDir!)}\n`)
          for (const w of scene.warnings) process.stderr.write(`[kordoc] ⚠️ ${w}\n`)
        }
      } catch (err) {
        // exit(1) 을 바로 부르면 파이프 stderr 가 유실된다 — exitCode 로 정상 종료
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exitCode = 1
      }
    })

  program
    .command("crop <file>")
    .description("렌더 영역 잘라내기 — 표·이미지·문단·도형을 페이지 이미지에서 crop (HWPX·HWP) — kordoc crop 문서.hwpx --target table -d ./regions")
    .option("-d, --out-dir <dir>", "출력 디렉토리 (필수) — <유형>_<번호>_page_<쪽>.png + regions.json")
    .option("--target <types>", "유형(쉼표): table | image | paragraph | shape", "table")
    .option("--format <fmt>", "png(기본) | jpeg")
    .option("--pages <range>", "대상 페이지 (1-based)")
    .option("--padding <pt>", "bbox 둘레 여백 pt", "0")
    .option("--max-width <px>", "페이지 래스터 최대 폭 px (crop 해상도, 기본 1400)")
    .option("--no-reflow", "순수 TS 조판 끄기")
    .option("--reflow", "순수 TS 조판 켜기 — 기본값과 같다 (옛 안내 호환)")
    .option("--reflow-mode <mode>", "reflow 줄바꿈 모드: keep | charAll", "keep")
    .option("--silent", "진행 메시지 숨기기")
    .action(async (file: string, opts) => {
      try {
        const rootOpts = program.opts()
        const outDir: string | undefined = opts.outDir ?? rootOpts.outDir
        const silent: boolean = opts.silent ?? rootOpts.silent
        const fmt: string = opts.format ?? (rootOpts.format && rootOpts.format !== "markdown" ? rootOpts.format : "png")
        const pages: string | undefined = opts.pages ?? rootOpts.pages
        if (!["png", "jpeg"].includes(fmt)) throw new KordocError(`--format 은 png|jpeg 중 하나: ${fmt}`)
        if (!outDir) throw new KordocError("--out-dir 이 필요합니다 (crop 은 파일 여러 개를 냅니다)")
        const types = String(opts.target).split(",").map((t: string) => t.trim()).filter(Boolean)
        for (const t of types) if (!["table", "image", "paragraph", "shape"].includes(t)) throw new KordocError(`--target 유형 오류: ${t}`)
        const paddingPt = paddingOption(opts.padding), maxWidthPx = maxWidthOption(opts.maxWidth), reflowMode = reflowModeOption(opts.reflowMode)
        const { extractRenderedRegions } = await import("../render/index.js")
        const regions = await extractRenderedRegions(resolve(file), {
          types: types as Array<"table" | "image" | "paragraph" | "shape">, format: fmt as "png" | "jpeg", pages,
          paddingPt, maxWidthPx, reflow: opts.reflow, reflowMode,
        })
        const dir = resolve(outDir)
        const ext = fmt === "jpeg" ? "jpg" : "png"
        const cropName = (r: typeof regions[number]): string => `${r.region.id.replace("-", "_")}_page_${String(r.page).padStart(3, "0")}.${ext}`
        // 자른 그림·regions.json 이 입력(또는 그 별칭)이면 아무것도 쓰지 않는다
        createOutputGuard([file])([...regions.map(r => resolve(dir, cropName(r))), resolve(dir, "regions.json")])
        mkdirSync(dir, { recursive: true })
        const manifest = regions.map(r => {
          const name = cropName(r)
          writeResult(resolve(dir, name), r.data)
          return { file: name, id: r.region.id, type: r.region.type, sourceId: r.region.sourceId, parentId: r.region.parentId, page: r.page, bbox: r.bbox, widthPx: r.widthPx, heightPx: r.heightPx }
        })
        writeResult(resolve(dir, "regions.json"), JSON.stringify(manifest, null, 2))
        if (!silent) process.stderr.write(`[kordoc] crop ${regions.length}건 (${types.join(",")}) → ${dir}\n`)
      } catch (err) {
        // exit(1) 을 바로 부르면 파이프 stderr 가 유실된다 — exitCode 로 정상 종료
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exitCode = 1
      }
    })

  program
    .command("tables <file>")
    .description("표 추출·분류 — 의미표/레이아웃(조직도 등)/불확실 분류 JSON + 선택적 시각 crop (HWPX·HWP) — kordoc tables 문서.hwpx --visual non-tabular-and-uncertain -d ./tables")
    .option("-o, --output <path>", "JSON 출력 경로 (기본 stdout; -d 지정 시 <out-dir>/tables.json)")
    .option("-d, --out-dir <dir>", "crop 저장 디렉토리 (--visual 지정 시 필수)")
    .option("--visual <policy>", "crop 대상: none(기본) | non-tabular | non-tabular-and-uncertain | all", "none")
    .option("--crop-format <fmt>", "png(기본) | jpeg", "png")
    .option("--padding <pt>", "crop 여백 pt", "0")
    .option("--cells", "JSON 에 셀 텍스트 격자 포함")
    .option("--silent", "진행 메시지 숨기기")
    .action(async (file: string, opts) => {
      try {
        const rootOpts = program.opts()
        const output: string | undefined = opts.output ?? rootOpts.output
        const outDir: string | undefined = opts.outDir ?? rootOpts.outDir
        const silent: boolean = opts.silent ?? rootOpts.silent
        const policy = String(opts.visual)
        if (!["none", "non-tabular", "non-tabular-and-uncertain", "all"].includes(policy)) throw new KordocError(`--visual 은 none|non-tabular|non-tabular-and-uncertain|all: ${policy}`)
        if (policy !== "none" && !outDir) throw new KordocError("--visual 은 crop 파일을 내므로 --out-dir 이 필요합니다")
        const cropFmt = String(opts.cropFormat)
        if (!["png", "jpeg"].includes(cropFmt)) throw new KordocError(`--crop-format 은 png|jpeg: ${cropFmt}`)
        const paddingPt = paddingOption(opts.padding)
        assertOutputExt(output, [".json"], "결과는 JSON 이니 .json 으로 저장하세요", [file])
        const { extractTables } = await import("../table/visual.js")
        const tables = await extractTables(resolve(file), { policy: policy as "none" | "non-tabular" | "non-tabular-and-uncertain" | "all", format: cropFmt as "png" | "jpeg", paddingPt })
        const dir = outDir ? resolve(outDir) : undefined
        const ext = cropFmt === "jpeg" ? "jpg" : "png"
        // 같은 id 를 여러 표가 쓰는 문서(hp:tbl id 가 모두 "0")는 이름이 겹친다: 뒤 조각에 _2·_3 을 붙인다(MCP extract_tables 와 같은 규칙).
        // 종전엔 같은 쪽 표 셋이 한 파일에 차례로 덮어써져 tables.json 의 두 표가 남의 조각을 가리켰다
        const used = new Set<string>()
        const names = tables.map(t => t.crops.map(c => {
          const id = t.id.replace(/[^\w.-]/g, "_"), page = `_page_${String(c.page).padStart(3, "0")}.${ext}`
          let name = `${id}${page}`
          for (let n = 2; used.has(name); n++) name = `${id}_${n}${page}`
          used.add(name)
          return name
        }))
        const jsonPath = output ? resolve(output) : dir ? resolve(dir, "tables.json") : undefined
        // JSON·자른 그림이 입력(또는 그 별칭)이면 아무것도 쓰지 않는다: 종전엔 -o 입력이면 원본을 JSON 으로 덮었다
        createOutputGuard([file])([...(jsonPath ? [jsonPath] : []), ...(dir ? names.flat().map(n => resolve(dir, n)) : [])])
        if (dir) mkdirSync(dir, { recursive: true })
        const report = tables.map((t, ti) => {
          const crops = t.crops.map((c, ci) => {
            const name = names[ti][ci]
            if (dir) writeResult(resolve(dir, name), c.data)
            return { file: dir ? name : undefined, page: c.page, bbox: c.bbox }
          })
          return {
            id: t.id, sourceId: t.sourceId, page: t.page, classification: t.classification,
            table: { rows: t.table.rows, cols: t.table.cols, hasHeader: t.table.hasHeader, caption: t.table.caption, ...(opts.cells ? { cells: t.table.cells.map(r => r.map(c => c.text)) } : {}) },
            regions: t.regions, crops, warnings: t.warnings,
          }
        })
        const json = JSON.stringify(report, null, 2)
        if (jsonPath) { mkdirSync(dirname(jsonPath), { recursive: true }); writeResult(jsonPath, json + "\n") }
        else process.stdout.write(json + "\n")
        if (!silent) {
          const kinds = report.reduce<Record<string, number>>((m, r) => { m[r.classification.kind] = (m[r.classification.kind] ?? 0) + 1; return m }, {})
          process.stderr.write(`[kordoc] 표 ${report.length}개 (${Object.entries(kinds).map(([k, v]) => `${k} ${v}`).join(", ")}) crop ${report.reduce((n, r) => n + r.crops.length, 0)}건${jsonPath ? ` → ${jsonPath}` : ""}\n`)
        }
      } catch (err) {
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exitCode = 1
      }
    })

  program
    .command("render-worker")
    .description("persistent 렌더 워커 — stdin NDJSON 요청 → 조판 SVG 파일 출력 (프로세스 유지, 콜드스타트 제거)")
    .action(async () => {
      // 프로토콜(NDJSON, 한 줄=한 요청/응답):
      //  요청 {"id":1,"file":"a.hwpx","out":"a.svg","reflow":true,"highlight":["term"]}
      //  응답 {"id":1,"ok":true,"out":"a.svg","width":..,"height":..,"pageCount":..,"stats":{..},"warnings":[..]}
      //  {"cmd":"quit"} 로 종료. 모듈은 최초 1회만 로드 → 이후 요청은 콜드스타트 없음.
      const { renderHwpxToSvg } = await import("../render/index.js")
      // 요청 한 줄 상한은 parse-worker protocol 2 와 같다: 종전 readline 은 줄바꿈 없는 입력을 끝없이 모아 워커 메모리가 입력만큼 늘었다
      const { readLines, DEFAULT_MAX_REQUEST_BYTES } = await import("./parse-worker-v2.js")
      const write = (o: unknown): void => void process.stdout.write(JSON.stringify(o) + "\n")
      write({ ready: true, version: VERSION })
      for await (const { line, tooLarge } of readLines(process.stdin, DEFAULT_MAX_REQUEST_BYTES)) {
        if (tooLarge) { write({ ok: false, error: `요청이 상한(${DEFAULT_MAX_REQUEST_BYTES}바이트)을 넘습니다` }); continue }
        const t = line!.trim()
        if (!t) continue
        let req: { id?: number; cmd?: string; file?: string; out?: string; reflow?: boolean; reflowMode?: string; highlight?: string[] }
        // 비JSON 라인도 응답은 낸다 — 무음 삼킴이면 id 대기 클라이언트가 영구 행
        try { req = JSON.parse(t) } catch { write({ ok: false, error: "잘못된 JSON 라인" }); continue }
        if (req === null || typeof req !== "object") { write({ ok: false, error: "JSON 객체가 아닙니다" }); continue }
        if (req.cmd === "quit") break
        const id = req.id
        try {
          if (!req.file || !req.out) throw new Error("file·out 필수")
          // out 이 file 자신(또는 그 별칭)이면 렌더하기 전에 거절한다: 종전엔 원본 HWPX 를 SVG 로 덮었다
          const outPath = resolve(req.out)
          createOutputGuard([req.file])([outPath])
          const buffer = await readInputFile(resolve(req.file))
          const result = await renderHwpxToSvg(toArrayBuffer(buffer), {
            highlights: req.highlight, reflow: req.reflow, reflowMode: req.reflowMode as "keep" | "charAll" | undefined,
          })
          mkdirSync(dirname(outPath), { recursive: true })
          writeResult(outPath, result.svg)
          write({ id, ok: true, out: outPath, width: result.width, height: result.height, pageCount: result.pageCount, stats: result.stats, warnings: result.warnings })
        } catch (err) {
          write({ id, ok: false, error: commandError(err) })
        }
      }
    })
}
