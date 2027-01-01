#!/usr/bin/env node
/** kordoc CLI — 모두 파싱해버리겠다 (하위 명령은 cli/ 아래 명령군 모듈) */

import { Command, Help, Option } from "commander"
import { VERSION, sanitizeError, routeConsoleToStderr } from "./utils.js"
import { reexecInSandbox } from "./shared/sandbox.js"
import { convertFiles, ocrModes, outputFormat } from "./cli/convert.js"
import { assertDistinctStems, convertParallel, registerBatchWorker } from "./cli/batch.js"
import { expandWildcards } from "./cli/wildcards.js"
import { registerDocCommands } from "./cli/commands-docs.js"
import { registerConvertCommands } from "./cli/commands-convert.js"
import { registerLockCommands } from "./cli/commands-lock.js"
import { registerGenerateCommands } from "./cli/commands-generate.js"
import { registerPackCommands } from "./cli/commands-pack.js"
import { registerRenderCommands } from "./cli/commands-render.js"
import { registerSystemCommands } from "./cli/commands-system.js"
import { registerServeCommand } from "./cli/commands-serve.js"
import { installPasswordHint } from "./cli/password-hint.js"
import { plainTerminal } from "./cli/plain-terminal.js"
import { registerWorkerCommands } from "./cli/commands-worker.js"

// 파이프로 받는 표준 출력·오류는 비동기라 큰 JSON 을 쓴 뒤 process.exit 하면 64KB 에서 잘렸다(맥: lint --json 이 표기법 위반 많은
// 문서에서 깨진 JSON → 앱의 결재 전 점검 전체 실패). 막힘 쓰기로 바꿔 나가기 전에 다 쓴다 (Windows 파이프는 이미 막힘 쓰기)
for (const s of [process.stdout, process.stderr]) (s as unknown as { _handle?: { setBlocking?: (b: boolean) => void } })._handle?.setBlocking?.(true)
// 받는 쪽이 먼저 닫으면(| head) 쓰기가 EPIPE 로 실패한다. 처리하지 않은 'error' 로 스택을 찍고 exit 1 로 죽지 않게,
// 더 쓸 곳이 없으니 조용히 끝낸다(그때까지 정한 종료 코드 그대로). 모든 하위 명령의 stdout·stderr 쓰기에 걸린다.
// Node 가 띄운 자식의 표준 출력은 소켓이라, 맥은 같은 일을 ENOTCONN 으로도 알린다(맥미니에서 600번에 197번)
for (const s of [process.stdout, process.stderr]) {
  s.on("error", (err: NodeJS.ErrnoException) => {
    // 명령이 쓰기 오류를 스스로 다루면 맡긴다(parse-worker protocol 2 는 못 보낸 응답의 파일을 치우고 끝낸다)
    if (s.listenerCount("error") > 1) return
    if (err.code === "EPIPE" || err.code === "ENOTCONN") process.exit()
    throw err
  })
}

const ocrOptions = [
  new Option("--ocr-mode <mode>", "텍스트 OCR 모드 (내장 PP-OCRv5 korean): auto (기본, PDF 는 모델 캐시가 있을 때 자동 인식) | on (필요한 쪽·그림 인식, 첫 사용 시 모델 ~18MB 다운로드) | off (끄기) | force (PDF 전 쪽 재인식)")
    .choices([...ocrModes.keys()])
    .conflicts(["ocr", "ocrForce"]),
  new Option("--ocr").hideHelp(),
  new Option("--no-ocr").hideHelp(),
  new Option("--ocr-force").hideHelp(),
  new Option("--formula-ocr", "PDF 수식 OCR 활성화 (MFD+MFR ONNX, 첫 사용 시 모델 ~155MB 자동 다운로드)"),
  new Option("--ocr-watermark", "스캔 OCR 입력에서 연한 워터마크 완화 (실험적)"),
  new Option("--ocr-lines", "내장 OCR 이 읽은 줄(래스터 px 상자·신뢰도)을 --format json 결과 ocrLines 로"),
  new Option("--ocr-lines-all", "--ocr-lines 에 저신뢰로 버린 줄도 dropped 표시로 함께"),
  new Option("--ocr-line-candidates <n>", "--ocr-lines 의 줄마다 인식 모델의 상위 읽기 후보 n 개(1~5)를 candidates 로"),
  new Option("--ocr-chars [n]", "--ocr-lines 의 줄마다 글자별 신뢰도·상자를 chars 로 (n: 글자마다 대안 1~5 개를 함께)"),
  new Option("--page-images <format>", "--format json 결과 pageImages 에 쪽 그림을 담는다 (OCR 을 꺼도 가능). png | webp (무손실, sharp 필요) | watermark-reduced (워터마크를 완화한 PNG)"),
  new Option("--ocr-det <model>", "OCR 글줄 검출 모델: mobile (기본) | server (~88MB 첫 사용 시 다운로드) | medium (PP-OCRv6 ~62MB, 기울임·흐림·스캔 입력용) | 로컬 ONNX 경로 (--ocr-det-sha256 필수)"),
  new Option("--ocr-det-sha256 <hex>", "--ocr-det 로컬 파일의 SHA-256 — 다르면 로드 거부"),
  new Option("--ocr-det-long-side <px>", "OCR 글줄 검출 입력 긴 변 (32~4096, 기본 960) — 키우면 작은 글자를 더 잡고 느려진다"),
  new Option("--ocr-rec <model>", "OCR 글자 인식 모델: handwriting (수기 서류용 한국어 손글씨 rec, ~15MB 첫 사용 시 다운로드) | auto (기본보다 너그러운 문턱으로 손글씨 쪽을 손글씨 rec 로 다시 읽음 — 기본도 뚜렷한 손글씨 쪽은 바꾼다) | printed (기본 rec 만) | 로컬 ONNX 경로 (--ocr-rec-sha256 필수)"),
  new Option("--ocr-rec-sha256 <hex>", "--ocr-rec 파일의 SHA-256"),
  new Option("--ocr-rec-dict <path>", "OCR 글자 인식 사전을 로컬 inference.yml 로 (--ocr-rec-dict-sha256 필수, 기본 내장 한국어 사전)"),
  new Option("--ocr-rec-dict-sha256 <hex>", "--ocr-rec-dict 파일의 SHA-256"),
]

const program = new Command()

program
  .name("kordoc")
  .description("모두 파싱해버리겠다 — HWP, HWPX, PDF, XLSX, DOCX, ODT, 이미지(PNG/JPG/WebP/TIFF/GIF/BMP/AVIF/HEIC/PCX) → Markdown")
  .version(VERSION)
  .argument("<files...>", "변환할 파일 경로 (HWP, HWPX, PDF, XLSX, DOCX, ODT, PNG/JPG/WebP/TIFF/GIF/BMP/AVIF/HEIC/PCX — 이미지는 OCR 자동 적용)")
  .option("-o, --output <path>", "출력 파일 경로 (단일 파일 시)")
  .option("--jobs <count>", "병렬 변환 프로세스 수 (기본 1, 다중 파일은 -d 필요)", "1")
  .option("-d, --out-dir <dir>", "출력 디렉토리 (다중 파일 시)")
  .option("-p, --pages <range>", "페이지 범위 (예: 1-3, 1,3,5) — 한컴 저장본은 실제 페이지, 조판 캐시 없으면 섹션 근사")
  .option("--format <type>", "출력 형식: markdown·md (기본), json, chunks (RAG용 구조 청크 JSON — 헤딩·개조식 위계 breadcrumb + 표 독립 청크)", "markdown")
  .option("--no-header-footer", "PDF 머리글/바닥글 자동 제거 끄기 (기본: 제거함)")
  .option("--no-tables", "PDF 표 감지 끄기 — 테두리 박스를 표로 오인해 읽기 순서가 뒤집히는 문서(2단 시험지 등)에서 자연 읽기순 텍스트만 뽑는다 (#64)")
  .option("--dedupe-headers", "HWP5 레이아웃 표 페이지 반복 러닝 헤더 중복 제거 (기본 off — 붙임별 재번호 오삭제 주의)")
  .option("--keep-empty-cols", "표 오른쪽 끝 빈 열(서식 입력란) 보존 (#47, 기본 off: 후행 빈 열 트림)")
  .option("--keep-empty-paragraphs", "빈 문단 보존 — 본문은 빈 paragraph 블록, 표 셀은 빈 줄로 (#57, 기본 off: 빈 문단 제거)")
  .option("--include-field-placeholders", "미기입 누름틀 안내문도 출력 — 빈 서식의 칸 용도 보존 (#92, 기본 off: 인쇄되지 않는 안내문 제외)")
  .option("--memos", "메모(한글 메모 넣기)를 문서 끝 '메모' 절로: 작성자·시각·붙은 글·메모 글 (#180, HWPX·HWP5·DOCX·XLSX·ODT·PPTX·PPT). --format json 결과에는 memos 목록이 늘 들어간다")
  .option("--inline-images", "이미지를 base64 data URI 로 마크다운에 인라인 (BMP→PNG 압축, HWP5 전용 — 인라인된 경우만 파일 미저장, 그 외 포맷은 저장 유지)")
  .option("--image-refs", "--format json 에서 이미지 바이트를 인라인하지 않고 파일 참조(images/<문서 이름>/<파일명>)만 남김 (#65 — 이미지가 수백 장인 문서의 직렬화 한계 회피, -o/-d 와 함께 사용)")
  // 환경 변수로도 받는다: 명령줄 인자는 변환하는 동안 같은 PC 의 다른 프로그램이 프로세스 목록에서 볼 수 있다
  .addOption(new Option("--password <pw>", "암호로 보호된 문서의 열기 암호 (#59, HWPX·HWP3·HWP5. 한컴 DRM 문서는 해당 없음). 프로세스 목록에 남기지 않으려면 환경 변수 KORDOC_PASSWORD 로").env("KORDOC_PASSWORD"))
  .option("--html-tables", "모든 표를 HTML 로 — 파이프 표도 HTML 표로, 태그마다 한 줄씩 들여써 냄")
  .option("--html-cell-links", "HTML 표 셀의 [텍스트](URL)·URL 을 <a href> 로 (뷰어에서 클릭, 기본 꺼짐)")
  .option("--table-format <format>", "표 출력 형식: gfm — 모든 표를 HTML 없이 GFM 파이프 표로, 셀 안 표는 부모 뒤 독립 표 + 관계 표지(<!-- <table … /> -->) (RAG 색인용, --html-tables 와 함께 못 씀)")
  .option("--row-pages", "표 행마다 원본 쪽 범위(start·end·근거)를 --format json 의 표 rowPages, chunks 의 표 요약에 (#373, PDF·조판 쪽 HWP·HWPX, 기본 꺼짐)")
  .option("--reflow-pages", "조판 캐시가 없어 쪽을 세지 못한 HWP·HWPX 구역을 렌더러로 줄을 다시 짜서 쪽을 센다 (pageMode reflow, 다시 짠 쪽부터 PAGE_BOUNDARY_APPROXIMATE 경고). 기본 켬, 글 40만 자나 문단·표 칸 50,000개를 넘는 문서는 이 옵션을 줄 때만 다시 짠다")
  .option("--no-reflow-pages", "줄을 다시 짜지 않고 그런 구역의 쪽을 섹션 단위로 근사 (pageMode section, 종전 기본)")
  .option("--keep-layout-tables", "테두리가 안 보이는 틀 표도 원본 표 구조 그대로 (기본: 보이는 대로 — 틀은 글, 칸으로 조립한 분수는 수식). patch 로 되돌릴 편집본은 이 옵션으로 뽑는다")
  .option("--script-tags", "위·아래첨자를 <sup>·<sub> 로 표기. 기본: HWPX·HWP·DOCX 는 켬, PDF 는 떼면 옆의 수가 바뀌는 첨자만(논문·수식 PDF 에 권장)")
  .option("--no-script-tags", "첨자 표기 끄기 — 모든 형식에서 평문(\"104 m2\")")
  .option("--plain", "평문 Markdown — 그림 자리 표시·링크 URL·밑줄/굵게 표기를 빼고 글만 (제목·목록·표 구조는 유지, 색인·RAG 용)")
  .option("--no-images", "이미지 바이트를 추출·출력하지 않음: 글자만 필요할 때 (그림 자리 표시는 남김, PDF 는 PNG 인코딩을 건너뜀)")
  .option("--image-format <format>", "그림 형식: png | webp — 지정하면 모든 그림을 그 형식으로 (webp 는 무손실, optional dependency sharp 필요). 지정하지 않으면 PDF 는 PNG, 다른 형식은 원본 그대로")
  .option("--image-placement <placement>", "PDF 그림 블록 자리: page-end (기본, 쪽 끝) | flow (쪽 위 자리로 글 사이, 그림 블록에 bbox)")
  .option("--drop-blank-images", "거의 한 색인 그림(빈 판·단색 띠·옅은 그러데이션)을 뺀다")
  .option("--max-images <count>", "PDF 문서당 그림 추출 개수 상한 (기본 200)")
  .option("--max-image-bytes <bytes>", "PDF 문서당 추출 그림 누적 바이트 상한 (기본 134217728 = 128MB)")
  .option("--charts", "차트 값은 표로, SmartArt 는 목록으로 (HWP·HWPX·DOCX·PPTX·XLSX·ODT), HWP·HWPX·PPT·PPTX·DOCX 안 엑셀 개체도 표로")
  .option("--chart-images", "HWP5·HWPX 차트를 그림으로 추출 (optional dependency @rhwp/core 및 sharp 필요)")
  .option("--qr-codes", "그림 속 QR 코드 값을 그림 블록 qr 과 그림 자리 다음 줄에 (optional dependency zxing-wasm 필요)")
  .option("--image-alt", "그림 설명(대체 텍스트)을 그림 블록 alt 와 그림 자리 다음 줄 \"*그림: 설명*\" 으로 (자동 생성·경로·파일 이름·숫자만인 설명은 뺌, PPTX·DOCX·PPT·ODT·HWPX·HWP, XLSX·XLS 는 --xlsx-images 와 함께)")
  .option("--xlsx-percent", "엑셀 백분율 서식 칸을 화면처럼 \"25%\" 로 (기본은 칸의 원래 값 0.25)")
  .option("--xlsx-images", "엑셀(XLSX·XLS) 시트 그림을 시트 표 뒤 그림 블록과 그림 파일로 (기본은 내지 않음)")
  .option("--pptx-order <order>", "PPTX·PPT 도형 읽는 순서: xml (기본, 저장 순서) | position (화면 위 자리로 위→아래·왼→오른쪽, 제목 먼저)")
  .option("--silent", "진행 메시지 숨기기")
  .action(async (inputs: string[], opts) => {
    const files = expandWildcards(inputs)
    const format = outputFormat(opts.format)
    if (!format) {
      process.stderr.write(`[kordoc] 지원하지 않는 형식: ${opts.format} (markdown, md, json, chunks)\n`)
      process.exit(1)
    }
    opts.format = format
    if (opts.tableFormat !== undefined && opts.tableFormat !== "gfm") {
      process.stderr.write(`[kordoc] 지원하지 않는 표 형식: ${opts.tableFormat} (gfm)\n`)
      process.exit(1)
    }
    if (opts.imageFormat !== undefined && !["png", "webp"].includes(opts.imageFormat)) {
      process.stderr.write(`[kordoc] 지원하지 않는 그림 형식: ${opts.imageFormat} (png, webp)\n`)
      process.exit(1)
    }
    if (opts.imagePlacement !== undefined && !["page-end", "flow"].includes(opts.imagePlacement)) {
      process.stderr.write(`[kordoc] 지원하지 않는 그림 자리: ${opts.imagePlacement} (page-end, flow)\n`)
      process.exit(1)
    }
    if (opts.pptxOrder !== undefined && !["xml", "position"].includes(opts.pptxOrder)) {
      process.stderr.write(`[kordoc] 지원하지 않는 PPTX 읽는 순서: ${opts.pptxOrder} (xml, position)\n`)
      process.exit(1)
    }
    // 틀린 값은 parse 가 기본 상한으로 읽어, "--max-images 0"·오타가 말없이 200개를 뽑았다
    for (const [flag, value] of [["--max-images", opts.maxImages], ["--max-image-bytes", opts.maxImageBytes]]) {
      if (value === undefined || /^\d+$/.test(value) && Number(value) > 0) continue
      process.stderr.write(`[kordoc] ${flag} 는 1 이상의 정수여야 합니다: ${value} (그림을 빼려면 --no-images)\n`)
      process.exit(1)
    }
    if (opts.tableFormat && opts.htmlTables) {
      process.stderr.write(`[kordoc] --table-format 과 --html-tables 는 함께 쓸 수 없습니다\n`)
      process.exit(1)
    }
    // -o는 단일 파일 전용 — 다중 파일에서 무음 무시되지 않게 경고
    if (opts.output && files.length > 1) {
      process.stderr.write(`[kordoc] ⚠️ -o/--output 은 단일 파일 전용이라 무시됩니다 — 다중 파일은 -d/--out-dir 를 사용하세요\n`)
    }
    const jobs = Number(opts.jobs)
    if (!/^\d+$/.test(opts.jobs) || !Number.isSafeInteger(jobs) || jobs < 1) {
      program.error(`[kordoc] --jobs 는 1 이상의 정수여야 합니다: ${opts.jobs}`)
    }
    if (jobs > 1 && files.length > 1) {
      if (!opts.outDir) program.error("[kordoc] 여러 파일을 --jobs 로 함께 변환하려면 결과 폴더 -d(--out-dir)를 지정하세요")
      try {
        if (!await convertParallel(files, opts, jobs)) process.exitCode = 1
      } catch (err) {
        program.error(`[kordoc] ${sanitizeError(err)}`)
      }
    } else {
      if (opts.outDir && files.length > 1) {
        try { assertDistinctStems(files) } catch (err) { program.error(`[kordoc] ${sanitizeError(err)}`) }
      }
      if (!await convertFiles(files, opts)) process.exitCode = 1
    }
  })

for (const option of ocrOptions) program.addOption(option)

registerDocCommands(program)
registerConvertCommands(program)
registerLockCommands(program)
registerGenerateCommands(program)
registerPackCommands(program)
registerRenderCommands(program)
registerSystemCommands(program)
registerWorkerCommands(program)
registerServeCommand(program)
registerBatchWorker(program)

// Commander 13's second option section can display the root OCR options.
program.configureHelp({
  formatHelp(command, helper) {
    if (command !== program) return Help.prototype.formatHelp.call(helper, command, helper)
    const visible = helper.visibleOptions(command)
    const grouped = Object.assign(new Help(), helper, {
      showGlobalOptions: true,
      visibleOptions: () => visible.filter(option => !ocrOptions.includes(option)),
      visibleGlobalOptions: () => visible.filter(option => ocrOptions.includes(option)),
      styleTitle: (title: string) => helper.styleTitle(title === "Global Options:" ? "OCR options:" : title),
    })
    return Help.prototype.formatHelp.call(grouped, command, grouped)
  },
})

// stdout 은 마크다운·JSON·생성 바이너리 채널 — pdfjs 등이 console 로 찍는 경고가 섞이지 않게 stderr 로
// (parse-worker·MCP 와 같은 처리). setup 은 사람이 보는 설치 화면이라 그대로 둔다
program.hook("preAction", (_program, action) => {
  if (action.name() !== "setup") {
    routeConsoleToStderr()
    plainTerminal()
  }
  installPasswordHint(program, action)
})

// 출처를 node 로 고정 — 정하지 않으면 commander 가 process.versions.electron 을 보고 Electron 앱 방식(argv[1]부터)으로
// 읽어, Electron 을 node 로 띄운(ELECTRON_RUN_AS_NODE) 데스크톱 앱에서 cli.js 자신이 입력 파일로 잡힌다
// KORDOC_SANDBOX=gvisor 면 gVisor 안에서 다시 실행한다(꺼져 있으면 아무것도 안 함).
// 샌드박스 안에서 쓴 파일은 사라지므로 표준 출력 파싱(하위 명령 없음·-o/-d 없음)과 parse-worker 만 받는다
const sub = process.argv[2]
const isSubcommand = program.commands.some((c) => c.name() === sub || c.aliases().includes(sub))
const writesFiles = process.argv.slice(2).some((a) => /^(-o|-d|--output|--out-dir)(=|$)/.test(a))
reexecInSandbox(sub === "parse-worker" || (!isSubcommand && !writesFiles))
program.parse(process.argv, { from: "node" })
