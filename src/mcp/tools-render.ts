/** kordoc MCP 도구 — 렌더 — render_document·crop_regions·extract_tables */

import { z } from "zod"
import { mkdir } from "fs/promises"
import { dirname, join } from "path"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { MAX_FILE_SIZE, safeOutputPath, writeOutputFile, describeError, readValidatedFile, capResponseText, MAX_RESPONSE_CHARS, assertNotInput, withPasswordHints } from "./shared.js"
import { heavyTool } from "./limits.js"
import { jsonPage } from "./json-page.js"
import { firstPages, hasRequestedPagesAfter } from "../page-range.js"

/**
 * 세로로 쌓은 PNG 가 높이 상한(STACK_MAX_HEIGHT_PX)이나 4MB 상한 때문에 이 배율(px/pt, A4 세로 폭 700px) 아래로 줄면 쪽마다 한 장씩 낸다.
 * 종전엔 25쪽이면 쪽 폭 220px, 74쪽이면 74px 인 읽을 수 없는 그림 한 장을 알리지 않고 냈다
 */
const STACK_MIN_SCALE = 700 / 595
/** rasterizeSvg 의 기본 높이 상한 */
const STACK_MAX_HEIGHT_PX = 8000

export function registerRenderTools(mcp: McpServer): void {
  const server = withPasswordHints(mcp)
  // ─── 도구: render_document ───────────────────────────

  server.tool(
    "render_document",
    "HWPX·HWP 문서를 실제 조판 그대로 렌더해 PNG/JPEG 이미지로 응답하거나 SVG·HTML·PDF 파일로 저장합니다. generate_document·fill_form·patch_document·place_seal 결과물을 눈으로 확인하는 용도 — 생성/수정 후 이 도구로 렌더해 깨짐·잘림·배치를 검증하고 다시 고치는 루프를 권장합니다. 한컴 저장본(HWPX·HWP 모두)은 조판 캐시로 정확히, AI 생성본(캐시 없음)은 순수 조판 엔진(reflow)으로 렌더되며 후자는 한컴 실조판의 근사입니다 (참고용 미리보기).",
    {
      file_path: z.string().min(1).describe("렌더할 HWPX 또는 HWP(5.x) 파일의 절대 경로"),
      format: z.enum(["png", "jpeg", "svg", "html", "pdf"]).default("png").describe("png/jpeg=이미지로 응답에 직접 반환(output_path 는 선택) / svg·html·pdf=output_path 에 파일 저장(필수). svg 는 pages 미지정 HWPX 면 전체 세로 스택 1파일, 그 외 페이지별 파일. html=자급자족 레이아웃 HTML 1파일, pdf=Chromium 필요"),
      output_path: z.string().min(1).optional().describe("결과 저장 경로 (확장자는 format 과 일치 — .png/.jpg/.svg/.html/.pdf). 페이지별 산출은 _page_NNN 접미"),
      highlights: z.array(z.string().min(1)).optional().describe("형광펜 표시할 검색어 목록 — 채운 값·수정 문구 위치 확인용"),
      reflow_mode: z.enum(["keep", "charAll"]).default("keep").describe("reflow 줄바꿈: keep=어절 단위, charAll=글자 단위"),
      pages: z.string().min(1).optional().describe("페이지 선택(1-based: '3', '1-3', '1,3,7-9'). 지정하면 페이지별 산출(이미지 응답은 최대 8쪽, output_path 가 없으면 고른 쪽 가운데 앞 8쪽만 렌더). HWPX png/svg 에서 미지정이면 전체를 세로 스택 1장으로. png 는 쌓으면 글자를 볼 수 없게 줄어드는 길이(A4 8쪽쯤부터)면 HWP 처럼 쪽마다 한 장씩(응답은 앞 8쪽)"),
      max_width_px: z.number().int().min(200).max(4000).optional().describe("래스터(png/jpeg) 최대 폭 px — 큰 문서 응답 부피 조절"),
      password: z.string().optional().describe("암호로 보호된 HWPX·HWP 의 열기 암호 (렌더가 암호 안내로 실패하면 이 옵션으로 재시도하세요. 배포용·한컴 DRM 문서는 해당 없음)"),
    },
    async ({ file_path, format, output_path, highlights, reflow_mode, pages, max_width_px, password }, extra) => heavyTool(extra, async () => {
      try {
        const EXT: Record<string, string[]> = { png: [".png"], jpeg: [".jpg", ".jpeg"], svg: [".svg"], html: [".html", ".htm"], pdf: [".pdf"] }
        const needsFile = format === "svg" || format === "html" || format === "pdf"
        if (needsFile && !output_path) {
          return { content: [{ type: "text", text: `format: "${format}" 은 output_path(${EXT[format][0]})가 필수입니다 — 원문은 커서 응답에 직접 담지 않습니다.` }], isError: true }
        }
        const outPath = output_path ? safeOutputPath(output_path, new Set(EXT[format])) : undefined
        const { buffer, resolved } = await readValidatedFile(file_path, MAX_FILE_SIZE, new Set([".hwpx", ".hwp"]))
        // 확장자가 달라도(.svg·.png) 입력의 하드 링크면 원본을 덮는다. 쪽마다 붙는 이름은 렌더 뒤에 본다
        if (outPath) await assertNotInput([outPath], [resolved])
        let unstacked: string | undefined
        const isHwp5 = resolved.toLowerCase().endsWith(".hwp")
        if (!isHwp5 && !pages && (format === "png" || format === "svg")) {
          // 종전 동작(HWPX·pages 미지정): 전 페이지 세로 스택 1장/1파일
          const { layoutHwpxStack } = await import("../render/svg-render.js")
          // reflow는 조판 캐시가 있으면 무시되므로 항상 켠다 — 한컴본·생성본 모두 커버
          const result = await layoutHwpxStack(buffer, { highlights, reflow: true, reflowMode: reflow_mode, password })
          // 그림 경고는 조립할 때 붙으므로 요약은 조립한 뒤에 쓴다
          const summarize = () => [
            `렌더 완료: ${result.pageCount}페이지, ${Math.round(result.width)}x${Math.round(result.height)}pt (텍스트 ${result.stats.texts}·이미지 ${result.stats.images}·표 ${result.stats.tables})`,
            ...result.warnings.map(w => `⚠️ ${w}`),
          ]
          if (format === "svg") {
            await mkdir(dirname(outPath!), { recursive: true })
            await writeOutputFile(outPath!, result.svg(), "utf-8")
            return { content: [{ type: "text", text: [...summarize(), `저장: ${outPath}`].join("\n") }] }
          }
          const { rasterizeSvg } = await import("../render/rasterize.js")
          // 폭만 맞췄을 때의 배율(rasterizeSvg 와 같은 값): 쌓은 높이·크기 상한이 이보다 더 줄였는지 본다
          const full = Math.min((max_width_px ?? 1400) / result.width, 2)
          const illegible = (scale: number) => result.pageCount > 1 && scale < STACK_MIN_SCALE && scale < full * 0.99
          const raster = illegible(STACK_MAX_HEIGHT_PX / result.height) ? undefined
            : await rasterizeSvg(result.raster(), result.width, result.height, max_width_px ? { maxWidthPx: max_width_px } : undefined)
          if (raster && !illegible(raster.scale)) {
            const summary = summarize()
            for (const w of raster.warnings ?? []) summary.push(`⚠️ ${w}`)
            if (outPath) {
              await mkdir(dirname(outPath), { recursive: true })
              await writeOutputFile(outPath, raster.png)
              summary.push(`저장: ${outPath}`)
            }
            summary.push(`이미지 ${raster.widthPx}x${raster.heightPx}px — 잘림·겹침·빈칸·페이지 넘침이 보이면 원인 텍스트를 수정해 다시 생성/패치하세요.`)
            return {
              content: [
                { type: "image", data: raster.png.toString("base64"), mimeType: "image/png" },
                { type: "text", text: summary.join("\n") },
              ],
            }
          }
          unstacked = `${result.pageCount}쪽을 한 장에 쌓으면 글자를 볼 수 없게 줄어들어 쪽마다 한 장씩 그렸습니다`
        }
        // 통합 렌더러(renderDocument) — 페이지별 산출. HWP5 는 항상 이 경로
        const MAX_PAGES = 8
        // 파일로 저장하지 않는 PNG·JPEG 는 응답에 담을 앞 8쪽만 래스터한다: 144쪽 문서 pages "1-200" 이 PNG 145장(11.2초)을 만들고 8장만 담았다
        const imageOnly = !outPath && (format === "png" || format === "jpeg")
        const { renderDocument, assertSvgFilesSize } = await import("../render/index.js")
        const { scene, assets } = await renderDocument(buffer, { format, pages: imageOnly ? firstPages(pages ?? `1-${MAX_PAGES}`, MAX_PAGES) : pages, highlights, reflow: true, reflowMode: reflow_mode, maxWidthPx: max_width_px, password })
        const summary = [
          `렌더 완료: 문서 ${scene.pages.length}페이지 중 ${assets.filter(a => a.page !== undefined).length || 1}건 (텍스트 ${scene.stats.texts}·이미지 ${scene.stats.images}·표 ${scene.stats.tables}·도형 ${scene.stats.shapes})`,
          ...scene.warnings.map(w => `⚠️ ${w}`),
          ...(unstacked ? [unstacked] : []),
        ]
        const suffixed = (p: string, page: number) => p.replace(/(\.[^.]+)$/, `_page_${String(page).padStart(3, "0")}$1`)
        if (outPath) {
          const files = assets.map(a => a.page === undefined || assets.length === 1 ? outPath : suffixed(outPath, a.page))
          await assertNotInput(files, [resolved])
          assertSvgFilesSize(assets)
          await mkdir(dirname(outPath), { recursive: true })
          for (const [i, a] of assets.entries()) {
            await writeOutputFile(files[i], a.data as Buffer | string)
            summary.push(`저장: ${files[i]}`)
          }
        }
        if (format === "png" || format === "jpeg") {
          const shown = assets.slice(0, MAX_PAGES)
          const total = scene.pages.length
          const more = imageOnly ? hasRequestedPagesAfter(pages ?? `1-${total}`, shown.at(-1)?.page ?? 0, total) : assets.length > MAX_PAGES
          if (more) summary.push(`⚠️ 앞 ${MAX_PAGES}쪽만 응답에 담았습니다. 나머지 쪽은 ${outPath ? "저장한 파일로 보세요" : "pages 로 고르거나 output_path 로 저장하세요"}`)
          return {
            content: [
              ...shown.map(a => ({ type: "image" as const, data: (a.data as Buffer).toString("base64"), mimeType: format === "jpeg" ? "image/jpeg" : "image/png" })),
              { type: "text", text: summary.join("\n") },
            ],
          }
        }
        return { content: [{ type: "text", text: summary.join("\n") }] }
      } catch (err) {
        return {
          content: [{ type: "text", text: `렌더 실패: ${describeError(err)}` }],
          isError: true,
        }
      }
    }),
  )

  // ─── 도구: crop_regions ──────────────────────────────

  server.tool(
    "crop_regions",
    "HWPX·HWP 문서를 렌더해 표·이미지·문단·도형 영역을 페이지 이미지에서 잘라 파일로 저장합니다(render_document 와 같은 조판 엔진, 페이지 로컬 pt bbox 를 실배율로 환산). 표가 진짜 데이터표인지 조직도인지는 판단하지 않습니다(그건 extract_tables) — 렌더러가 아는 개체를 자를 뿐. 결과: output_dir/<유형>_<번호>_page_<쪽>.png + regions.json(id·유형·페이지·bbox pt).",
    {
      file_path: z.string().min(1).describe("HWPX 또는 HWP(5.x) 파일 절대 경로"),
      output_dir: z.string().min(1).describe("crop 파일 저장 디렉토리"),
      target: z.array(z.enum(["table", "image", "paragraph", "shape"])).default(["table"]).describe("잘라낼 개체 유형"),
      format: z.enum(["png", "jpeg"]).default("png"),
      pages: z.string().min(1).optional().describe("대상 페이지(1-based 범위)"),
      padding_pt: z.number().min(0).max(100).default(0).describe("bbox 둘레 여백 pt"),
    },
    async ({ file_path, output_dir, target, format, pages, padding_pt }, extra) => heavyTool(extra, async () => {
      try {
        const { buffer, resolved } = await readValidatedFile(file_path, MAX_FILE_SIZE, new Set([".hwpx", ".hwp"]))
        const dir = safeOutputPath(join(output_dir, "regions.json"), new Set([".json"])).replace(/[\\/]regions\.json$/, "")
        const { extractRenderedRegions } = await import("../render/index.js")
        const regions = await extractRenderedRegions(buffer, { types: target, format, pages, paddingPt: padding_pt, reflow: true })
        const ext = format === "jpeg" ? "jpg" : "png"
        const names = regions.map(r => `${r.region.id.replace("-", "_")}_page_${String(r.page).padStart(3, "0")}.${ext}`)
        await assertNotInput([...names, "regions.json"].map(n => join(dir, n)), [resolved])
        await mkdir(dir, { recursive: true })
        const manifest = []
        for (const [i, r] of regions.entries()) {
          const name = names[i]
          await writeOutputFile(join(dir, name), r.data)
          manifest.push({ file: name, id: r.region.id, type: r.region.type, sourceId: r.region.sourceId, parentId: r.region.parentId, page: r.page, bbox: r.bbox, widthPx: r.widthPx, heightPx: r.heightPx })
        }
        await writeOutputFile(join(dir, "regions.json"), JSON.stringify(manifest, null, 2))
        return { content: [{ type: "text", text: capResponseText(`crop ${regions.length}건 → ${dir}\n` + manifest.map(m => `${m.file}  p${m.page} (${m.bbox.x},${m.bbox.y} ${m.bbox.width}×${m.bbox.height}pt)${m.sourceId ? ` src=${m.sourceId}` : ""}`).join("\n")) }] }
      } catch (err) {
        return { content: [{ type: "text", text: `crop 실패: ${describeError(err)}` }], isError: true }
      }
    }),
  )

  // ─── 도구: extract_tables ────────────────────────────

  server.tool(
    "extract_tables",
    "HWPX·HWP 문서의 표를 추출·분류합니다(#76). 표마다 semantic-table(데이터표) / non-tabular-layout(조직도·연락망·결재란처럼 표를 캔버스로 쓴 것) / uncertain 분류와 근거 신호, 페이지·bbox(pt, 렌더 region 조인), 정책(visual)에 따른 crop 이미지를 돌려줍니다 — 조직도는 이미지로, 데이터표는 셀 구조로 넘기는 멀티모달 파이프라인용. 휴리스틱(네트워크·LLM 없음), 중첩표도 독립 분류. crop 은 output_dir 에 저장하고 8장까지 응답에 함께 담습니다. 응답이 200,000자를 넘거나 table_offset 을 주면 표 경계에서 끊은 { total, offset, next_offset, tables } 로 답합니다: next_offset 을 table_offset 에 넣어 이어 받으세요. 표 하나가 상한보다 크면 앞 행만 싣고 cells_truncated 를 답니다(전체는 output_dir 의 tables.json).",
    {
      file_path: z.string().min(1).describe("HWPX 또는 HWP(5.x) 파일 절대 경로"),
      output_dir: z.string().min(1).optional().describe("crop 파일·tables.json 저장 디렉토리 (visual 이 none 이 아니면 필수)"),
      visual: z.enum(["none", "non-tabular", "non-tabular-and-uncertain", "all"]).default("none").describe("crop 대상: none=분류·bbox 만 / non-tabular=조직도류만 / non-tabular-and-uncertain(권장) / all"),
      format: z.enum(["png", "jpeg"]).default("png"),
      padding_pt: z.number().min(0).max(100).default(0).describe("crop 둘레 여백 pt"),
      cells: z.boolean().default(false).describe("응답 JSON 에 셀 텍스트 격자 포함"),
      table_offset: z.number().int().min(0).optional().describe("이 순번(0부터) 표부터 답합니다(crop 그림도). 앞 응답의 next_offset 을 넣어 이어 받기"),
    },
    async ({ file_path, output_dir, visual, format, padding_pt, cells, table_offset }, extra) => heavyTool(extra, async () => {
      try {
        if (visual !== "none" && !output_dir) {
          return { content: [{ type: "text", text: "visual 이 none 이 아니면 crop 파일을 저장할 output_dir 이 필요합니다." }], isError: true }
        }
        const { buffer, resolved } = await readValidatedFile(file_path, MAX_FILE_SIZE, new Set([".hwpx", ".hwp"]))
        const dir = output_dir ? safeOutputPath(join(output_dir, "tables.json"), new Set([".json"])).replace(/[\\/]tables\.json$/, "") : undefined
        const { extractTables } = await import("../table/visual.js")
        const tables = await extractTables(buffer, { policy: visual, format, paddingPt: padding_pt })
        const ext = format === "jpeg" ? "jpg" : "png"
        // 같은 id 를 여러 표가 쓰는 문서(hp:tbl id 가 모두 "0")는 이름이 겹친다: 뒤 조각에 _2·_3 을 붙인다(조각 파일을 덮어썼다)
        const used = new Set<string>()
        const names = tables.map(t => t.crops.map(c => {
          const id = t.id.replace(/[^\w.-]/g, "_"), page = `_page_${String(c.page).padStart(3, "0")}.${ext}`
          let name = `${id}${page}`
          for (let n = 2; used.has(name); n++) name = `${id}_${n}${page}`
          used.add(name)
          return name
        }))
        if (dir) await assertNotInput([...names.flat(), "tables.json"].map(n => join(dir, n)), [resolved])
        if (dir) await mkdir(dir, { recursive: true })
        const images: Array<{ type: "image"; data: string; mimeType: string }> = []
        const report = []
        for (const [ti, t] of tables.entries()) {
          const crops = []
          for (const [ci, c] of t.crops.entries()) {
            const name = names[ti][ci]
            if (dir) await writeOutputFile(join(dir, name), c.data)
            if (images.length < 8 && ti >= (table_offset ?? 0)) images.push({ type: "image", data: c.data.toString("base64"), mimeType: c.mimeType })
            crops.push({ file: dir ? name : undefined, page: c.page, bbox: c.bbox })
          }
          report.push({
            id: t.id, sourceId: t.sourceId, page: t.page, classification: t.classification,
            table: { rows: t.table.rows, cols: t.table.cols, hasHeader: t.table.hasHeader, caption: t.table.caption, ...(cells ? { cells: t.table.cells.map(r => r.map(c => c.text)) } : {}) },
            regions: t.regions, crops, warnings: t.warnings,
          })
        }
        const json = JSON.stringify(report, null, 2)
        if (dir) await writeOutputFile(join(dir, "tables.json"), json + "\n")
        const kinds = report.reduce<Record<string, number>>((m, r) => { m[r.classification.kind] = (m[r.classification.kind] ?? 0) + 1; return m }, {})
        const head = `표 ${report.length}개 (${Object.entries(kinds).map(([k, v]) => `${k} ${v}`).join(", ") || "없음"}) crop ${report.reduce((n, r) => n + r.crops.length, 0)}건${dir ? ` → ${dir}` : ""}${images.length < report.reduce((n, r) => n + r.crops.length, 0) ? " (응답에는 8장까지)" : ""}`
        const page = jsonPage(json, "tables", report, {}, table_offset, (t, keep) => {
          const { cells: grid, ...table } = t.table
          return { ...t, table: { ...table, ...(grid ? { cells: grid.slice(0, Math.floor(grid.length * keep)), cells_truncated: true } : {}) } }
        }, MAX_RESPONSE_CHARS - head.length - 1)
        return { content: [...images, { type: "text", text: `${head}\n${page}` }] }
      } catch (err) {
        return { content: [{ type: "text", text: `표 추출 실패: ${describeError(err)}` }], isError: true }
      }
    }),
  )
}
