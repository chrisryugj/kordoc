/** kordoc CLI 명령 — 문서 처리 — watch·fill·seal·patch·validate */

import { mkdirSync, statSync } from "fs"
import { basename, dirname, resolve, extname } from "path"
import { Command } from "commander"
import type { FillInput } from "../index.js"
import { toArrayBuffer, KordocError } from "../utils.js"
import { decodeText, readInputFile } from "../shared/input-file.js"
import { stringifyWithBase64 } from "../shared/bytes-json.js"
import { outputFormat } from "./convert.js"
import { assertOutputExt, createOutputGuard } from "./output-path.js"
import { unlinkSavedImages, writeResult } from "../shared/write-result.js"
import { commandError } from "./command-error.js"
import { assertNotLockedHwpx } from "../hwpx/crypto.js"
import { cellChangeLines, changedExcerpts, sameTextNote } from "../diff/excerpt.js"

/** fill 이 받는 {라벨: 값} JSON. 종전엔 틀린 JSON 이 "문서 처리 중 오류" 로만 끝났고, 배열은 한 칸도 못 채운 문서를 만들고 성공으로 끝났다 */
function jsonObject(text: string, what: string, hint = '{"성명":"홍길동"} 꼴로 적으세요'): Record<string, string> {
  let data: unknown
  try { data = JSON.parse(text) } catch { throw new KordocError(`${what}: 올바른 JSON 이 아닙니다. ${hint}`) }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new KordocError(`${what}: {라벨: 값} JSON 객체여야 합니다`)
  return data as Record<string, string>
}

/** -o 없이 만든 HWPX 는 파이프나 파일로만 보낸다. 화면에 내면 압축 파일의 바이트가 글자로 찍히고, 그 안의 제어 문자를 터미널이 명령으로 읽는다 */
function writeHwpxToStdout(bytes: ArrayBuffer): void {
  if (process.stdout.isTTY) throw new KordocError("HWPX 파일 내용은 화면에 내지 않습니다. -o 로 저장할 경로를 주세요")
  process.stdout.write(Buffer.from(bytes))
}

export function registerDocCommands(program: Command): void {
  program
    .command("watch <dir>")
    .description("디렉토리 감시 — 새 문서 자동 변환")
    .option("--webhook <url>", "결과 전송 웹훅 URL")
    .option("-d, --out-dir <dir>", "변환 결과 출력 디렉토리")
    .option("-p, --pages <range>", "페이지/섹션 범위")
    .option("--format <type>", "출력 형식: markdown·md (기본), json, chunks (RAG용 청크 JSON). 변환의 --format 과 같다", "markdown")
    .option("--silent", "진행 메시지 숨기기")
    .action(async (dir: string, opts, command: Command) => {
      // 루트 커맨드의 동명 옵션(-d/--out-dir·-p/--pages·--format·--silent)이 서브커맨드 뒤에서도 루트로 흡수되는 commander 동작 보완
      const rootOpts = program.opts()
      opts.outDir ??= rootOpts.outDir
      opts.pages ??= rootOpts.pages
      opts.silent ??= rootOpts.silent
      if (command.getOptionValueSource("format") === "default" && program.getOptionValueSource("format") === "cli") {
        opts.format = rootOpts.format
      }
      // 시작하지 못한 이유(없는 폴더·막힌 웹훅 주소)이 처리되지 않은 거절이 되어 소스 줄과 스택으로 찍혔다
      try {
        const format = outputFormat(opts.format)
        if (!format) throw new KordocError(`--format 은 markdown·md·json·chunks 중 하나여야 합니다: ${opts.format}`)
        const { watchDirectory } = await import("../watch.js")
        await watchDirectory({
          dir,
          outDir: opts.outDir,
          webhook: opts.webhook,
          format,
          pages: opts.pages,
          silent: opts.silent,
        })
      } catch (err) {
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exit(1)
      }
    })

  program
    .command("fill [file]")
    .description("서식 문서의 빈칸을 채워서 출력 — kordoc fill 신청서.hwpx -f '성명=홍길동,전화=010-1234-5678' -o 결과.hwpx / 내장 기안문 서식은 kordoc fill --template gian")
    .option("-f, --fields <pairs>", "채울 필드 (key=value 쉼표 구분 또는 JSON)")
    .option("-j, --json <path>", "채울 필드 JSON 파일 경로. 서식에 적은 {{#명단}}…{{/명단}} 에는 \"명단\": [{…}, …] 처럼 목록을 주면 줄·문단을 항목 수만큼 늘림")
    .option("-o, --output <path>", "출력 파일 경로 (확장자로 포맷 결정: .md, .hwpx, .hwp — .hwp 는 채운 뒤 HWP 5.x 로 저장)")
    .option("--format <type>", "출력 포맷: hwpx-preserve (기본, 원본 스타일 보존), hwpx, markdown", "hwpx-preserve")
    .option("--formats <json>", "필드별 값 서식 JSON (라벨→포맷) — 예: '{\"날짜\":\"yy.mm.dd\",\"주민등록번호\":\"rrn:masked\"}'")
    .option("--template <name>", "내장 표준 서식 사용 (파일 경로 불필요): gian(일반기안문) | gian-simple(간이기안문). 위치 인자 'templates:일반기안문' 표기도 동일")
    .option("--list-templates", "내장 표준 서식 목록 + 누름틀 필드 나열")
    .option("--require-unique", "한 키가 서식의 2곳 이상에 매칭되면 채우지 않고 거부 (반복 라벨 양식 오염 방지)")
    .option("--mask", "채운 값 미노출 — 출력 파일 없이 markdown을 stdout으로 낼 때 본문 대신 안내만 표시")
    .option("--dry-run", "채우지 않고 서식 필드 목록만 출력 — -j/-f 를 함께 주면 키·배열 번호별로 값을 쓸 칸(표·행·열)을 JSON 으로")
    .option("--rows <path>", "명단 파일(.xlsx·.xls·.csv): 첫 행은 열 이름(서식 칸 이름), 한 줄마다 서식을 채워 --out-dir 에 사람마다 HWPX 하나씩")
    .option("--out-dir <dir>", "--rows 결과를 저장할 폴더")
    .option("--name <template>", "--rows 결과 파일 이름 틀: {열 이름} 을 그 줄 값으로 (기본: 성명·이름 열, 없으면 첫 열)")
    .option("--silent", "진행 메시지 숨기기")
    .action(async (file: string | undefined, opts, command: Command) => {
      try {
        const {
          parse, detectFormat, detectZipFormat, extractFormFields, blocksToMarkdown, markdownToHwpx,
          hwpxToHwp, fillHwpx, fillWithUniqueGuard, extractClickHereFields, BUILTIN_TEMPLATES, resolveBuiltinTemplate,
          readBuiltinTemplate,
        } = await import("../index.js")
        const { fillPlan } = await import("../form/match.js")
        const { replacedNote } = await import("../form/keep.js")
        const { fillBlocks, listFormFields } = await import("../form/fill-blocks.js")
        // 루트 커맨드의 동명 옵션(-o/--output·--format·--silent)이 서브커맨드 뒤에서도 루트로 흡수되는 commander 동작 보완
        const rootOpts = program.opts()
        opts.output ??= rootOpts.output
        opts.silent ??= rootOpts.silent
        if (command.getOptionValueSource("format") === "default" && program.getOptionValueSource("format") === "cli") {
          opts.format = rootOpts.format
        }

        if (!["hwpx-preserve", "hwpx", "markdown"].includes(opts.format)) {
          process.stderr.write(`[kordoc] --format 는 hwpx-preserve/hwpx/markdown 중 하나여야 합니다: ${opts.format}\n`)
          process.exit(1)
        }

        // --list-templates: 내장 서식 목록 + 누름틀 필드
        if (opts.listTemplates) {
          const list = []
          for (const t of BUILTIN_TEMPLATES) {
            const fields = await extractClickHereFields(readBuiltinTemplate(t))
            list.push({ id: t.id, aliases: t.aliases, title: t.title, fields: fields.map(f => f.name) })
          }
          process.stdout.write(JSON.stringify(list, null, 2) + "\n")
          return
        }

        // 입력 소스 결정 — 내장 템플릿(--template 또는 'templates:이름' 위치 인자) 우선
        const templateName = opts.template ?? (file && /^templates?:/i.test(file) ? file : undefined)
        let arrayBuffer: ArrayBuffer
        let inputName: string
        if (templateName) {
          const t = resolveBuiltinTemplate(templateName)
          if (!t) {
            process.stderr.write(`[kordoc] 알 수 없는 내장 템플릿: ${templateName} (사용 가능: ${BUILTIN_TEMPLATES.map(x => `${x.id}(${x.aliases[0]})`).join(", ")})\n`)
            process.exit(1)
          }
          arrayBuffer = readBuiltinTemplate(t)
          inputName = t.file
        } else if (file) {
          const absPath = resolve(file)
          const fileSize = statSync(absPath).size
          if (fileSize > 500 * 1024 * 1024) {
            process.stderr.write(`[kordoc] 파일이 너무 큽니다 (${(fileSize / 1024 / 1024).toFixed(1)}MB)\n`)
            process.exit(1)
          }
          arrayBuffer = toArrayBuffer(await readInputFile(absPath))
          inputName = basename(absPath)
        } else {
          process.stderr.write(`[kordoc] 서식 파일 경로 또는 --template 을 지정해주세요 (목록: kordoc fill --list-templates)\n`)
          process.exit(1)
          return
        }

        // --rows: 명단 한 줄마다 채워 --out-dir 에 사람마다 HWPX 하나씩 (편지 병합)
        if (opts.rows) {
          opts.outDir ??= rootOpts.outDir
          if (!opts.outDir) throw new KordocError("--rows 를 쓰면 --out-dir(결과를 저장할 폴더)을 지정해주세요")
          if (opts.fields || opts.json || opts.output || opts.format !== "hwpx-preserve") throw new KordocError("--rows 는 -f·-j·-o 와 같이 쓸 수 없고 hwpx-preserve 만 지원합니다")
          const { readRoster, fillRoster } = await import("../form/batch.js")
          const rowsPath = resolve(String(opts.rows))
          const roster = await readRoster(toArrayBuffer(await readInputFile(rowsPath)), extname(rowsPath))
          let form = arrayBuffer, format: string = detectFormat(form)
          const lost = new Set<string>(), notes = new Set<string>()
          if (format === "hwpx") { const z = await detectZipFormat(form); if (z !== "unknown") format = z }
          if (format !== "hwp" && format !== "hwpx") throw new KordocError(`--rows 는 HWPX·HWP 5.x 서식만 지원합니다 (감지된 포맷: ${format})`)
          if (format === "hwp") {
            const { hwpToHwpxWithWarnings } = await import("../hwp5/to-hwpx/index.js")
            const conv = await hwpToHwpxWithWarnings(new Uint8Array(form))
            for (const w of conv.warnings) notes.add(w.message)
            form = conv.data.buffer.slice(conv.data.byteOffset, conv.data.byteOffset + conv.data.byteLength) as ArrayBuffer
          } else await assertNotLockedHwpx(form)
          const dir = resolve(String(opts.outDir))
          mkdirSync(dir, { recursive: true })
          const guard = createOutputGuard([...(templateName ? [] : [file!]), rowsPath])
          const formats = opts.formats ? jsonObject(String(opts.formats), "--formats", '{"날짜":"yy.mm.dd"} 꼴로 적으세요') : undefined
          let empty = 0
          await fillRoster(form, roster, { formats, fileName: opts.name }, async ({ name, result }) => {
            const out = resolve(dir, `${name}.hwpx`)
            guard([out])
            writeResult(out, Buffer.from(result.buffer))
            if (result.filled.length === 0) empty++
            for (const u of result.unmatched) lost.add(u)
            for (const w of [...result.warnings ?? [], ...replacedNote(result.filled, opts.mask)]) notes.add(w)
          })
          if (opts.silent) return
          process.stderr.write(`[kordoc] 명단 ${roster.rows.length}줄 → ${dir} 에 HWPX ${roster.rows.length}개${empty ? ` (한 칸도 못 채운 줄 ${empty}개)` : ""}\n`)
          // 못 넣은 열과 경고는 사람마다 같으니 모아서 한 번. 종전엔 서식에 없는 열 이름이 말없이 빠졌다
          if (lost.size > 0) process.stderr.write(`[kordoc] ⚠️ 서식에서 칸을 찾지 못한 열: ${[...lost].join(", ")} (fill --dry-run 으로 칸 이름을 보고 열 이름을 그대로 맞추세요)\n`)
          for (const w of [...notes].slice(0, 10)) process.stderr.write(`[kordoc] ⚠️ ${w}\n`)
          return
        }

        // -o 가 입력 서식(또는 값 JSON)과 같은 파일이면 쓰지 않는다: 종전엔 원본 서식을 덮었다 (patch·memo 와 같은 규칙)
        if (opts.output && !opts.dryRun) {
          try {
            createOutputGuard([...(templateName ? [] : [file!]), ...(opts.json ? [String(opts.json)] : [])])([String(opts.output)])
          } catch (err) {
            process.stderr.write(`[kordoc] ${err instanceof Error ? err.message : String(err)}. 원본을 덮지 않습니다. -o 로 다른 경로를 지정하세요\n`)
            process.exit(1)
          }
        }

        if (!opts.silent) process.stderr.write(`[kordoc] ${inputName} 파싱 중...\n`)

        // HWP 5.x 서식은 서식 그대로 HWPX 로 바꿔 원본 서식 채우기에 쓴다 (못 바꾸면 null).
        // 변환에서 빠진 내용(읽지 못한 구역 등)은 convertWarnings 에 모아 원본 서식 채우기 경고와 함께 보인다
        const convertWarnings: string[] = []
        const hwpAsHwpx = async (): Promise<ArrayBuffer | null> => {
          if (detectFormat(arrayBuffer) !== "hwp") return null
          try {
            const { hwpToHwpxWithWarnings } = await import("../hwp5/to-hwpx/index.js")
            const conv = await hwpToHwpxWithWarnings(new Uint8Array(arrayBuffer))
            convertWarnings.push(...conv.warnings.map(w => w.message))
            const hwpx = conv.data
            return hwpx.buffer.slice(hwpx.byteOffset, hwpx.byteOffset + hwpx.byteLength) as ArrayBuffer
          } catch {
            return null
          }
        }

        // --dry-run: 필드 목록만 출력 — 서식 입력란(빈 후행 열)이 목록에 나오도록 보존 (#47). 값을 함께 주면 아래에서 대상 칸을 낸다
        if (opts.dryRun && !opts.json && !opts.fields) {
          const result = await parse(arrayBuffer, { keepTrailingEmptyCols: true, layoutTables: "keep", reflowPages: false })
          if (!result.success) {
            process.stderr.write(`[kordoc] 파싱 실패: ${result.error}\n`)
            process.exit(1)
          }
          // 누름틀(CLICK_HERE)과 {{변수}} 도 함께 나열: 표준 서식은 라벨 표 없이 누름틀만 있을 수 있다
          const form = await listFormFields(arrayBuffer, result.blocks)
          if (form.fields.length === 0 && !form.clickHereFields && !form.variables) {
            process.stderr.write(`[kordoc] 서식 필드를 찾을 수 없습니다.\n`)
            process.exit(1)
          }
          process.stdout.write(JSON.stringify(form, null, 2) + "\n")
          return
        }

        // 필드 값 파싱
        let values: Record<string, string> = {}
        if (opts.json) {
          values = jsonObject(decodeText(await readInputFile(resolve(opts.json))), `값 파일(${basename(String(opts.json))})`)
        } else if (opts.fields) {
          const fieldsStr: string = opts.fields
          if (fieldsStr.startsWith("{")) {
            values = jsonObject(fieldsStr, "-f", "윈도우 명령 창은 따옴표를 빼고 넘기기도 하니 -f 성명=홍길동 꼴이나 -j 값.json 을 쓰세요")
          } else {
            // "key1=value1,key2=value2" 파싱 — 값에 쉼표가 있을 수 있으므로
            // '=' 앞의 키를 기준으로 분리 (쉼표 뒤 공백과 키의 숫자·괄호·붙임표·가운뎃점·빗금 허용: "면적(m2)"·"성명·직위"·"전화/팩스").
            // 키에 쌍점은 넣지 않는다: 값 "https://a.kr, https://b.kr/?x=1" 이 갈린다
            const pairs = fieldsStr.split(/,(?=\s*[가-힣A-Za-z][가-힣A-Za-z0-9\s()·ㆍ/-]*=)/)
            for (const pair of pairs) {
              const eqIdx = pair.indexOf("=")
              if (eqIdx > 0) {
                const key = pair.slice(0, eqIdx).trim()
                const val = pair.slice(eqIdx + 1).trim()
                values[key] = val
              }
            }
          }
        } else {
          process.stderr.write(`[kordoc] 채울 필드를 지정해주세요 (-f 또는 -j 옵션)\n`)
          process.exit(1)
        }

        // 필드별 값 서식 결합 — MCP fill_form(formats)과 동일 의미론 (form/match.js FillInput)
        let inputs: Record<string, FillInput> = values
        if (opts.formats) {
          const formatMap = jsonObject(String(opts.formats), "--formats", '{"날짜":"yy.mm.dd"} 꼴로 적으세요')
          inputs = Object.fromEntries(Object.entries(values).map(([k, v]) => {
            const format = formatMap[k]
            return [k, format ? { value: v, format } : v]
          }))
        }

        // 출력 포맷 결정 — 확장자 오버라이드가 명시 --format 과 충돌하면 경고 후 확장자 우선
        let outputFormat = opts.format as string
        if (opts.output) {
          const ext = extname(opts.output).toLowerCase()
          const explicitFormat = command.getOptionValueSource("format") === "cli" || program.getOptionValueSource("format") === "cli"
          const before = outputFormat
          if (ext === ".hwpx" || ext === ".hwp") outputFormat = outputFormat === "markdown" ? "hwpx-preserve" : outputFormat
          else if (ext === ".md") outputFormat = "markdown"
          if (explicitFormat && before !== outputFormat) {
            process.stderr.write(`[kordoc] ⚠️ --format ${before} 가 출력 확장자(${ext})와 충돌합니다 — 확장자 기준 ${outputFormat} 로 진행\n`)
          }
          if (!opts.dryRun) assertOutputExt(opts.output, outputFormat === "markdown" ? [".md", ".markdown", ".txt"] : [".hwpx", ".hwp"], "결과는 HWPX·HWP·마크다운이니 .hwpx·.hwp·.md 로 저장하세요")
        }

        // -o 결과.hwp — 채운 HWPX 를 HWP 5.x 로 바꿔 쓴다 (종전엔 zip 을 .hwp 이름으로 써서 한글이 못 열었다)
        const hwpxOut = async (buf: ArrayBuffer | Uint8Array): Promise<Buffer> => {
          if (!/\.hwp$/i.test(opts.output ?? "")) return Buffer.from(buf as ArrayBuffer)
          const warnings: string[] = []
          const bytes = await hwpxToHwp(buf, { warnings, worker: true })
          if (!opts.silent) for (const w of warnings) process.stderr.write(`[kordoc] ⚠ ${w}\n`)
          return Buffer.from(bytes)
        }

        // ─── hwpx-preserve: 원본 ZIP 직접 수정 ───
        if (outputFormat === "hwpx-preserve") {
          const format = detectFormat(arrayBuffer)
          let isHwpx = format === "hwpx"
          if (isHwpx) {
            const zipFormat = await detectZipFormat(arrayBuffer)
            isHwpx = zipFormat === "hwpx"
          }
          const converted = await hwpAsHwpx()
          if (converted) {
            arrayBuffer = converted
            isHwpx = true
            if (!opts.silent) process.stderr.write(`[kordoc] HWP 를 서식 그대로 HWPX 로 바꿔 채웁니다\n`)
          }
          if (!isHwpx) {
            if (!opts.silent) process.stderr.write(`[kordoc] HWPX가 아니므로 hwpx 모드로 전환합니다\n`)
            outputFormat = "hwpx"
          } else {
            await assertNotLockedHwpx(arrayBuffer)
            const hwpxResult = opts.requireUnique
              ? await fillWithUniqueGuard(inputs, (vals, blocked) => fillHwpx(arrayBuffer, vals, blocked))
              : { ...(await fillHwpx(arrayBuffer, inputs)), rejected: [] as string[] }
            if (opts.dryRun) {
              process.stdout.write(JSON.stringify(fillPlan(inputs, hwpxResult.filled, hwpxResult.unmatched, hwpxResult.rejected), null, 2) + "\n")
              return
            }
            if (!opts.silent) {
              process.stderr.write(`[kordoc] ${hwpxResult.filled.length}개 필드 채움 (원본 스타일 보존)\n`)
              if (hwpxResult.rejected.length > 0) {
                process.stderr.write(`[kordoc] ⚠️ 모호 라벨 거부(2곳+ 매칭): ${hwpxResult.rejected.join(", ")}\n`)
              }
              if (hwpxResult.unmatched.length > 0) {
                process.stderr.write(`[kordoc] ⚠️ 매칭 실패: ${hwpxResult.unmatched.join(", ")}\n`)
              }
              for (const w of [...convertWarnings, ...hwpxResult.warnings ?? [], ...replacedNote(hwpxResult.filled, opts.mask)]) process.stderr.write(`[kordoc] ⚠️ ${w}\n`)
            }
            if (opts.output) {
              mkdirSync(dirname(resolve(opts.output)), { recursive: true })
              writeResult(resolve(opts.output), await hwpxOut(hwpxResult.buffer))
              if (!opts.silent) process.stderr.write(`[kordoc] → ${resolve(opts.output)}\n`)
            } else {
              writeHwpxToStdout(hwpxResult.buffer)
            }
            return
          }
        }

        // ─── 일반 경로: parse → fill → output ─── (양식 입력란 보존, #47)
        const result = await parse(arrayBuffer, { keepTrailingEmptyCols: true, layoutTables: "keep", reflowPages: false })
        if (!result.success) {
          process.stderr.write(`[kordoc] 파싱 실패: ${result.error}\n`)
          process.exit(1)
        }

        const formInfo = extractFormFields(result.blocks)
        const fillResult = await fillBlocks(arrayBuffer, result.blocks, inputs, { requireUnique: opts.requireUnique })
        if (!opts.silent) {
          process.stderr.write(`[kordoc] 서식 필드 ${formInfo.fields.length}개 감지 (확신도 ${(formInfo.confidence * 100).toFixed(0)}%)${fillResult.clickHere > 0 ? `, 누름틀 ${fillResult.clickHere}개` : ""}\n`)
        }

        if (opts.dryRun) {
          process.stdout.write(JSON.stringify(fillPlan(inputs, fillResult.filled, fillResult.unmatched, fillResult.rejected), null, 2) + "\n")
          return
        }
        if (!opts.silent) {
          process.stderr.write(`[kordoc] ${fillResult.filled.length}개 필드 채움\n`)
          if (fillResult.rejected.length > 0) {
            process.stderr.write(`[kordoc] ⚠️ 모호 라벨 거부(2곳+ 매칭): ${fillResult.rejected.join(", ")}\n`)
          }
          if (fillResult.unmatched.length > 0) {
            process.stderr.write(`[kordoc] ⚠️ 매칭 실패: ${fillResult.unmatched.join(", ")}\n`)
          }
          for (const w of [...fillResult.warnings ?? [], ...replacedNote(fillResult.filled, opts.mask)]) process.stderr.write(`[kordoc] ⚠️ ${w}\n`)
        }

        const markdown = blocksToMarkdown(fillResult.blocks)

        if (outputFormat === "hwpx") {
          const hwpxBuffer = await markdownToHwpx(markdown)
          if (opts.output) {
            mkdirSync(dirname(resolve(opts.output)), { recursive: true })
            writeResult(resolve(opts.output), await hwpxOut(hwpxBuffer))
            if (!opts.silent) process.stderr.write(`[kordoc] → ${resolve(opts.output)}\n`)
          } else {
            writeHwpxToStdout(hwpxBuffer)
          }
        } else {
          if (opts.output) {
            mkdirSync(dirname(resolve(opts.output)), { recursive: true })
            writeResult(resolve(opts.output), markdown)
            if (!opts.silent) process.stderr.write(`[kordoc] → ${resolve(opts.output)}\n`)
          } else if (opts.mask) {
            // 채운 값(주민번호·연락처 등)이 터미널 로그에 남지 않게 본문 대신 안내 (MCP mask_values와 동일 취지)
            process.stdout.write(`⚠️ --mask 활성 — 개인정보 노출 방지를 위해 본문을 출력하지 않습니다. -o 로 파일 저장 후 확인하세요.\n`)
          } else {
            process.stdout.write(markdown + "\n")
          }
        }
      } catch (err) {
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exit(1)
      }
    })

  program
    .command("seal <file>")
    .description('도장/서명 이미지를 앵커 문구 위에 부유 배치 (표/페이지 불확장) — kordoc seal 신청서.hwpx --image 도장.png --anchor "(인)" -o 결과.hwpx')
    .requiredOption("--image <path>", "도장/서명 이미지 (투명 배경 PNG 권장)")
    .option("--anchor <text>", "앵커 문구", "(인)")
    .option("-n, --occurrence <num>", "같은 앵커가 여럿일 때 0-based 선택", "0")
    .option("--size-mm <num>", "도장 한 변 크기 mm (기본: 줄높이×1.6, 7~18 클램프)")
    .option("--mode <mode>", "overlap(문구 위 겹침) | right(오른쪽 옆) | auto", "auto")
    .option("--dx <mm>", "x 미세조정 mm", "0")
    .option("--dy <mm>", "y 미세조정 mm", "0")
    .option("-o, --output <path>", "출력 경로 (기본: <입력>.sealed.hwpx)")
    .option("--silent", "진행 메시지 숨기기")
    .action(async (file: string, opts) => {
      try {
        const { placeSealHwpx, detectFormat } = await import("../index.js")
        const { hwpToHwpxWithWarnings } = await import("../hwp5/to-hwpx/index.js")
        const rootOpts = program.opts()
        const output: string | undefined = opts.output ?? rootOpts.output
        const silent: boolean = opts.silent ?? rootOpts.silent
        const mode = String(opts.mode).toLowerCase()
        if (!["overlap", "right", "auto"].includes(mode)) {
          process.stderr.write(`[kordoc] --mode 는 overlap/right/auto 중 하나여야 합니다\n`)
          process.exit(1)
        }
        let buf: Uint8Array = new Uint8Array(await readInputFile(resolve(file)))
        let format = detectFormat(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
        // 변환에서 빠진 내용(읽지 못한 구역 등)은 도장 배치 경고와 함께 보인다
        let convertWarnings: string[] = []
        if (format === "hwp") {
          // HWP 5.x 는 서식 그대로 HWPX 로 바꿔 찍는다
          const conv = await hwpToHwpxWithWarnings(buf)
          buf = conv.data
          convertWarnings = conv.warnings.map(w => w.message)
          format = "hwpx"
          if (!silent) process.stderr.write(`[kordoc] HWP 를 서식 그대로 HWPX 로 바꿔 찍습니다\n`)
        }
        if (format !== "hwpx") {
          process.stderr.write(`[kordoc] seal 은 HWPX·HWP 5.x 전용입니다 (감지된 포맷: ${format})\n`)
          process.exit(1)
        }
        await assertNotLockedHwpx(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
        assertOutputExt(output, [".hwpx"], "결과는 HWPX 이니 .hwpx 로 저장하세요", [file, opts.image])
        const imgPath = resolve(opts.image)
        const imgSize = statSync(imgPath).size
        if (imgSize > 500 * 1024 * 1024) {
          process.stderr.write(`[kordoc] 도장 이미지가 너무 큽니다 (${(imgSize / 1024 / 1024).toFixed(0)}MB)\n`)
          process.exit(1)
        }
        const image = new Uint8Array(await readInputFile(imgPath))
        const ext = extname(opts.image).slice(1).toLowerCase() || "png"
        // 숫자 플래그 엄격 검증 — 비숫자가 NaN→0 무증상 강제, 음수 occurrence가 truthy로
        // 통과하던 것 차단 (MCP zod와 동등, v4.0.6: --size-mm만 검증하던 것을 전 숫자 플래그로)
        const parseNum = (flag: string, raw: unknown, { min, allowNeg = false }: { min?: number; allowNeg?: boolean } = {}): number => {
          const n = Number(raw)
          if (!Number.isFinite(n) || (!allowNeg && n < 0) || (min !== undefined && n < min)) {
            process.stderr.write(`[kordoc] ${flag} 값이 잘못됐습니다: ${raw}${allowNeg ? "" : " (0 이상 숫자)"}\n`)
            process.exit(1)
          }
          return n
        }
        let sizeMm: number | undefined
        if (opts.sizeMm != null) {
          const n = Number(opts.sizeMm)
          if (!Number.isFinite(n) || n <= 0) {
            process.stderr.write(`[kordoc] --size-mm 은 양수여야 합니다: ${opts.sizeMm}\n`)
            process.exit(1)
          }
          sizeMm = n
        }
        const result = await placeSealHwpx(
          buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
          [{
            anchor: opts.anchor,
            occurrence: parseNum("--occurrence", opts.occurrence),
            image,
            ext: ext as "png" | "jpg" | "jpeg" | "bmp" | "gif",
            sizeMm,
            mode: mode as "overlap" | "right" | "auto",
            dxMm: parseNum("--dx", opts.dx, { allowNeg: true }),
            dyMm: parseNum("--dy", opts.dy, { allowNeg: true }),
          }],
        )
        const outPath = resolve(output ?? file.replace(/\.hwpx?$/i, "") + ".sealed.hwpx")
        // 출력이 입력 서식·도장 그림(또는 그 별칭)이면 쓰지 않는다: 종전엔 -o 입력이면 원본을 덮었다 (memo·patch 와 같은 규칙)
        createOutputGuard([file, opts.image])([outPath])
        mkdirSync(dirname(outPath), { recursive: true })
        writeResult(outPath, Buffer.from(result.buffer))
        if (!silent) {
          for (const w of convertWarnings) process.stderr.write(`[kordoc] ⚠️ ${w}\n`)
          for (const p of result.placed) {
            process.stderr.write(`[kordoc] 도장 배치: "${p.anchor}" #${p.occurrence} → ${p.mode} (${p.posXMm}mm, ${p.posYMm}mm, ${p.sizeMm}mm) [${p.entry}]\n`)
            for (const w of p.warnings ?? []) process.stderr.write(`[kordoc] ⚠️ ${w}\n`)
          }
          process.stderr.write(`[kordoc] → ${outPath}\n`)
        }
      } catch (err) {
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exit(1)
      }
    })

  program
    .command("memo <file>")
    .description('앵커 문구에 메모(한글 메모 넣기)를 단다 — 본문 글·서식은 그대로 (#180) — kordoc memo 보고서.hwpx --anchor "찾을 문구" --text "메모 내용" -o 결과.hwpx')
    .requiredOption("--anchor <text>", "메모를 붙일 본문 글 (한 문단 안)")
    .requiredOption("--text <text>", "메모 글 (\\n 은 메모 안 줄바꿈)")
    .option("--author <name>", "작성자", "kordoc")
    .option("-n, --occurrence <num>", "같은 앵커가 여럿일 때 0-based 선택", "0")
    .option("-o, --output <path>", "출력 경로 (기본: <입력>.memo.hwpx)")
    .option("--silent", "진행 메시지 숨기기")
    .action(async (file: string, opts) => {
      try {
        const { addMemoHwpx, detectFormat } = await import("../index.js")
        const { hwpToHwpxWithWarnings } = await import("../hwp5/to-hwpx/index.js")
        const rootOpts = program.opts()
        const output: string | undefined = opts.output ?? rootOpts.output
        const silent: boolean = opts.silent ?? rootOpts.silent
        let buf: Uint8Array = new Uint8Array(await readInputFile(resolve(file)))
        let format = detectFormat(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
        // 변환에서 빠진 내용(읽지 못한 구역 등)은 메모 결과와 함께 보인다 (seal 과 같은 규칙. 종전엔 구역이 빠진 HWPX 를 경고 없이 냈다)
        let convertWarnings: string[] = []
        if (format === "hwp") {
          // HWP 5.x 는 서식 그대로 HWPX 로 바꿔 메모를 단다
          const conv = await hwpToHwpxWithWarnings(buf)
          buf = conv.data
          convertWarnings = conv.warnings.map(w => w.message)
          format = "hwpx"
          if (!silent) process.stderr.write(`[kordoc] HWP 를 서식 그대로 HWPX 로 바꿔 메모를 답니다\n`)
        }
        if (format !== "hwpx") {
          process.stderr.write(`[kordoc] memo 는 HWPX·HWP 5.x 전용입니다 (감지된 포맷: ${format})\n`)
          process.exit(1)
        }
        await assertNotLockedHwpx(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
        assertOutputExt(output, [".hwpx"], "결과는 HWPX 이니 .hwpx 로 저장하세요", [file])
        const occurrence = Number(opts.occurrence)
        if (!Number.isInteger(occurrence) || occurrence < 0) {
          process.stderr.write(`[kordoc] --occurrence 값이 잘못됐습니다: ${opts.occurrence} (0 이상 정수)\n`)
          process.exit(1)
        }
        const result = await addMemoHwpx(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
          [{ anchor: opts.anchor, text: String(opts.text).replace(/\\n/g, "\n"), author: opts.author, occurrence }])
        const outPath = resolve(output ?? file.replace(/\.hwpx?$/i, "") + ".memo.hwpx")
        // 출력이 입력과 같으면 쓰지 않는다 (원본을 덮었다)
        createOutputGuard([file])([outPath])
        mkdirSync(dirname(outPath), { recursive: true })
        writeResult(outPath, Buffer.from(result.buffer))
        if (!silent) {
          for (const w of convertWarnings) process.stderr.write(`[kordoc] ⚠️ ${w}\n`)
          for (const p of result.placed) process.stderr.write(`[kordoc] 메모 ${p.number}: "${p.anchor}" #${p.occurrence}\n`)
          process.stderr.write(`[kordoc] → ${outPath}\n`)
        }
      } catch (err) {
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exit(1)
      }
    })

  program
    .command("patch <original> <edited>")
    .description("서식 보존 라운드트립 패치 — 편집된 마크다운을 원본 HWPX/HWP에 in-place 반영 (kordoc patch 원본.hwpx 편집.md -o 출력.hwpx). 견본 서식 그대로 새 문서 쓰기(서식 베끼기)도 이 경로: 견본을 --keep-layout-tables 로 읽어 내용만 새로 쓴 뒤 patch — HWPX 는 문단 추가·삭제를 같은 항목 부호 견본 문단 서식으로 반영. 제자리 반영 못 한 편집(HWP 의 문단 추가·삭제 등)이 있으면 편집한 글을 다 담은 대체본 <출력>.rewrite.hwpx(HWP 는 서식 그대로 HWPX 로 바꿔 반영, HWPX 는 원본 서식 새로쓰기로 본문 그림은 빠짐)도 쓰고 exit 2")
    .option("-o, --output <path>", "출력 경로 (기본: <원본>.patched.hwpx|.hwp)")
    .option("--no-verify", "패치 후 재파싱 자동 검증 생략")
    .option("--no-structure", "문단 추가·삭제를 반영하지 않고 건너뜀 (HWPX — 글 수정만, 문서 골격 고정)")
    .option("--image-dir <dir>", "그림 교체용 새 그림 폴더 (기본: 편집 마크다운 파일 폴더). 편집본에서 그림 경로만 새 파일로 바꾸면 개체 틀은 두고 그림만 바뀐다")
    .option("--keep-lineseg", "글이 바뀐 문단의 줄 나눔 정보를 지우지 않고 원본 줄 위치를 남김 (HWP 5.x — 기본은 지워서 한컴이 다시 짬)")
    .option("--json", "결과(적용 수·건너뛴 편집·검증 잔차)를 JSON 으로 stdout 출력 — --silent 와 함께 써도 나온다")
    .option("--silent", "진행 메시지 숨기기")
    .action(async (original: string, edited: string, opts) => {
      try {
        const { patchHwpx, patchHwp, detectFormat, parse } = await import("../index.js")
        // 루트 커맨드의 동명 옵션(-o/--silent)이 서브커맨드 옵션을 가로채는 commander 동작 보완
        const rootOpts = program.opts()
        const output: string | undefined = opts.output ?? rootOpts.output
        const silent: boolean = opts.silent ?? rootOpts.silent
        const originalBuf = new Uint8Array(await readInputFile(resolve(original)))
        const format = detectFormat(originalBuf.buffer as ArrayBuffer)
        const { patchImageLoader } = await import("../shared/generate-images.js")
        const editedDir = dirname(resolve(edited)), imageDir = opts.imageDir ? resolve(String(opts.imageDir)) : editedDir
        const text = decodeText(await readInputFile(resolve(edited)))
        const [beside, given] = [editedDir, imageDir].map(dir => patchImageLoader(text, dir))
        const { markdown: editedMarkdown, written } = await unlinkSavedImages(text, [edited, original].map(f => basename(f).replace(/\.[^.]+$/, "")), async () => {
          const source = format === "hwp" || format === "hwpx" ? await parse(originalBuf.buffer as ArrayBuffer, { layoutTables: "keep", reflowPages: false }) : undefined
          return source?.success ? source : { markdown: "" }
        }, async url => await beside(url) ?? await given(url).catch(() => undefined))

        // 결과는 원본 형식 그대로라 -o 확장자도 같아야 한다(MCP patch_document 와 같은 검사). 종전엔 HWPX 결과를 .hwp 로 써
        // 한글이 못 여는 파일을 만들고 exit 0 이었다
        const wantExt = format === "hwp" ? ".hwp" : ".hwpx"
        // 패치할 수 없는 형식(HWP 3.x·PDF 등)은 아래 패처가 그렇게 알린다. 종전엔 "원본 형식(HWPX)과 다르니 .hwpx 로 저장하세요" 라고 했다
        if (output && (format === "hwp" || format === "hwpx") && extname(output).toLowerCase() !== wantExt) {
          throw new KordocError(`-o 확장자(${extname(output) || "없음"})가 원본 형식(${format === "hwp" ? "HWP" : "HWPX"})과 다릅니다. 결과는 원본 형식으로 나오니 ${wantExt} 로 저장하세요`)
        }
        const loadImage = patchImageLoader(editedMarkdown, imageDir)
        const images = (url: string) => loadImage(written.get(url.replace(/\.\w+$/, "")) ?? url)
        const result = format === "hwp"
          ? await patchHwp(originalBuf, editedMarkdown, { verify: opts.verify !== false, keepLineseg: opts.keepLineseg === true, images })
          : await patchHwpx(originalBuf, editedMarkdown, { verify: opts.verify !== false, structure: opts.structure !== false, images })
        const ext = format === "hwp" ? ".hwp" : ".hwpx"
        const outPath = resolve(output ?? original.replace(/\.hwpx?$/i, "") + ".patched" + ext)
        // 출력·대체본이 원본(또는 편집 마크다운)과 같으면 쓰지 않는다 (원본을 덮었다)
        createOutputGuard([original, edited])([outPath])
        // 제자리 반영 못 한 편집이 있으면 편집 내용을 다 담은 대체본(원본 서식 새로쓰기)도 쓴다
        const { needsRewrite, rewriteEdited, rewriteNotes, rewritePath } = await import("../roundtrip/rewrite-fallback.js")
        const rewrite = needsRewrite(result) ? await rewriteEdited(originalBuf, format !== "hwp", editedMarkdown, result.success) : null
        const { what, notes } = rewriteNotes(rewrite)
        const rewriteOut = rewrite ? rewritePath(outPath) : undefined
        if (rewrite && rewriteOut) {
          createOutputGuard([original, edited])([rewriteOut])
          mkdirSync(dirname(rewriteOut), { recursive: true })
          writeResult(rewriteOut, rewrite.data)
          if (!silent && !opts.json) process.stderr.write(`[kordoc] 대체본(${what}, ${{ patch: "원본 서식 그대로 HWPX 로 바꿔 반영", template: "원본 서식 견본", plain: "kordoc 기본 서식" }[rewrite.how]}) → ${rewriteOut}\n${notes.map(w => `[kordoc] ⚠️ ${w}\n`).join("")}`)
        }

        if (!result.success || !result.data) {
          if (opts.json) process.stdout.write(JSON.stringify({ success: false, error: result.error ?? "알 수 없는 오류", applied: result.applied, skipped: result.skipped, ...(rewriteOut ? { rewrite: rewriteOut } : {}), ...(notes.length ? { warnings: notes } : {}) }, null, 2) + "\n")
          process.stderr.write(`[kordoc] 패치 실패: ${result.error ?? "알 수 없는 오류"}\n`)
          process.exit(rewriteOut ? 2 : 1)
        }

        mkdirSync(dirname(outPath), { recursive: true })
        writeResult(outPath, result.data)

        if (opts.json) {
          // 외부 도구가 부분 적용(skip)·검증 잔차를 사용자에게 알릴 수 있게 — --silent 로는 사유가 통째로 사라졌다
          process.stdout.write(JSON.stringify({
            success: true, output: outPath, applied: result.applied, skipped: result.skipped, ...(rewriteOut ? { rewrite: rewriteOut } : {}),
            ...(result.warnings || notes.length ? { warnings: [...result.warnings ?? [], ...notes] } : {}),
            ...(result.verification ? { verification: result.verification.stats } : {}),
          }, null, 2) + "\n")
        }
        if (!silent && !opts.json) {
          process.stderr.write(`[kordoc] ${result.applied}개 변경 적용 (원본 서식 보존) → ${outPath}\n`)
          for (const s of result.skipped) {
            process.stderr.write(`[kordoc] ⚠️ SKIP: ${s.reason}${s.before ? ` | ${s.before}` : ""}\n`)
          }
          for (const w of result.warnings ?? []) process.stderr.write(`[kordoc] ⚠️ ${w}\n`)
          if (result.verification) {
            const v = result.verification.stats
            const residual = v.added + v.removed + v.modified
            process.stderr.write(residual === 0
              ? `[kordoc] ✓ 검증: 편집 마크다운과 재파싱 결과 완전 일치 (${v.unchanged}블록)\n`
              : `[kordoc] ⚠️ 검증 잔차: 수정 ${v.modified}, 추가 ${v.added}, 삭제 ${v.removed} (미지원 변경은 skip 목록 참조)\n`)
          }
        }
        if (result.skipped.length > 0) process.exitCode = 2
      } catch (err) {
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exit(1)
      }
    })

  program
    .command("compare <a> <b>")
    .description("두 문서 비교 — 추가·삭제·변경 블록 (HWP↔HWPX 등 형식이 달라도 됨, 신구대조표용). 차이가 있으면 exit 1")
    .option("--json", "비교 결과(stats·diffs)를 JSON 으로 stdout 출력")
    .action(async (a: string, b: string, opts) => {
      try {
        const { compare } = await import("../index.js")
        const read = async (p: string): Promise<ArrayBuffer> => { const buf = await readInputFile(resolve(p)); return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer }
        const result = await compare(await read(a), await read(b))
        const { stats, diffs } = result
        // 블록 그림 바이트는 싣지 않는다(imageData 의 mimeType·filename 은 남는다). 그대로 JSON.stringify 하면 Uint8Array 가
        // 바이트마다 "0": 137 키로 펼쳐져 6KB HWPX 가 257MB 였고, 그림 하나를 블록 수천 개가 가리키는 10MB 편람은 실패했다
        if (opts.json) process.stdout.write(stringifyWithBase64(result, { space: 2, omitBlockBytes: true }) + "\n")
        else {
          process.stdout.write(`추가 ${stats.added} · 삭제 ${stats.removed} · 변경 ${stats.modified} · 동일 ${stats.unchanged}\n`)
          for (const d of diffs) {
            if (d.type === "unchanged") continue
            const mark = d.type === "added" ? "+" : d.type === "removed" ? "-" : "~"
            const text = (blk?: { text?: string; table?: { caption?: string } }) => (blk?.text ?? (blk?.table ? `[표] ${blk.table.caption ?? ""}`.trimEnd() : "")).replace(/\s+/g, " ")
            if (d.type === "modified") {
              // 앞 160자만 보이면 긴 문단의 뒤쪽 변경이 보이지 않고, 표는 어느 칸이 바뀌었는지 알 수 없었다
              const [before, after] = changedExcerpts(text(d.before), text(d.after), 160)
              const cells = d.cellDiffs ? cellChangeLines(d.cellDiffs) : []
              const notes = before === after && !cells.length ? [sameTextNote(d)] : cells
              process.stdout.write(`~ ${before}\n  → ${after}\n${notes.map(line => `  ${line}\n`).join("")}`)
            } else process.stdout.write(`${mark} ${text(d.after ?? d.before).slice(0, 160)}\n`)
          }
        }
        process.exit(stats.added + stats.removed + stats.modified > 0 ? 1 : 0)
      } catch (err) {
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exit(2)
      }
    })

  program
    .command("validate <file>")
    .description("HWPX 구조 검증 — ZIP·mimetype·필수 파일·XML 웰폼드·secCnt·manifest 참조 (한컴독스 거부 요인 사전 차단)")
    .option("--json", "결과를 JSON으로 stdout에 출력")
    .action(async (file: string, opts) => {
      try {
        const { validateHwpx } = await import("../index.js")
        const buf = new Uint8Array(await readInputFile(resolve(file)))
        const result = await validateHwpx(buf)
        if (opts.json) {
          process.stdout.write(JSON.stringify(result, null, 2) + "\n")
        } else if (result.ok) {
          process.stderr.write(`[kordoc] ✓ 구조 검증 통과 (엔트리 ${result.entryCount}개): ${file}\n`)
        } else {
          process.stderr.write(`[kordoc] ✗ 구조 문제 ${result.issues.length}건: ${file}\n`)
          for (const i of result.issues) {
            process.stderr.write(`[kordoc]   - ${i.path ? `${i.path}: ` : ""}${i.message}\n`)
          }
        }
        if (!result.ok) process.exit(1)
      } catch (err) {
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exit(1)
      }
    })

  // 공문서 프리셋 별칭(한글/영문) → 내부 preset 키 — gongmun.ts와 공용(PRESET_ALIAS)
}
