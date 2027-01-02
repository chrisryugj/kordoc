/** kordoc CLI 명령 — 생성·검수 — generate·profile·lint·redact */

import { mkdirSync, statSync, existsSync } from "fs"
import { basename, dirname, extname, resolve } from "path"
import type { numberBlocksFromIR } from "../hwpx/number-lint.js"
import type { DocType, WritingProfile } from "../hwpx/writing-profile.js"
import { buildGongmunOptions, BODY_FONTS, H2_MARKERS, BULLET2_CHARS, TOTAL_ROWS, parseLevelsSpec, levelFontRecord, templateConflictMessage, GONGMUN_ONLY_KEYS, gongmunOnlyMessage } from "../hwpx/gongmun-surface.js"
import type { FormatProfile } from "../hwpx/gen-profile.js"
import { toArrayBuffer, sanitizeError, classifyError, KordocError } from "../utils.js"
import { decodeText, readInputFile, readInputStdin } from "../shared/input-file.js"
import type { Command } from "commander"
import { assertOutputExt, createOutputGuard } from "./output-path.js"
import { writeResult } from "../shared/write-result.js"
import { commandError } from "./command-error.js"
import { expandWildcards } from "./wildcards.js"

/** --template 과 함께 못 쓰는 옵션 (commander 키) — 서식·쪽·이미지는 견본이 정한다 */
const TEMPLATE_CLI_CONFLICTS = [
  "preset", "font", "pt", "lineSpacing", "profile", "org", "date", "toc", "cover", "approval", "pageNumbers", "endMark",
  "bodyTitleBox", "chapterFit", "h2Marker", "bandColor", "bandTextColor", "summary", "docInfo", "dept", "checklist", "coverLabel",
  "fonts", "sizes", "levels", "levelsFrom", "layout", "bullet2", "agency", "suppressSingle", "docHead", "docFoot", "reportInfo",
  "noticeHead", "pressHead", "pressSub", "pressPeople", "plain", "paper", "landscape", "columns", "columnGap", "columnLine", "header", "footer",
  "imageDir", "inlineMath",
]

/**
 * lint 가 문서를 읽는 parse 옵션. 쪽 수는 견본 대비 검수(--pack·--writing)만 쓰므로 그 밖에는 줄을 다시 짜지 않는다(reflowPages: false):
 * 줄 캐시 없는 문서를 검수할 때마다 렌더러가 문서 전체를 한 번 더 읽고 조판했다. 검수하는 글과 표는 다시 짜도 같다
 */
export function lintParseOptions(filePath: string | undefined, needPages: boolean): { filePath?: string; reflowPages?: false } {
  return { ...(filePath ? { filePath } : {}), ...(needPages ? {} : { reflowPages: false as const }) }
}

export function registerGenerateCommands(program: Command): void {
  program
    .command("generate <markdown>")
    .alias("gen")
    .description("마크다운 → 공문서 HWPX 생성 — kordoc generate 보고서.md -o 보고서.hwpx --preset 보고서 (markdown에 '-' 지정 시 stdin)")
    .option("-o, --output <path>", "출력 HWPX 경로 (기본: <입력>.hwpx) — .hwp 로 끝나면 HWP 로 저장 (optional peer dep @rhwp/core 필요)")
    .option("--preset <name>", "공문서 프리셋: 기안문(official)·보고서(report)·계획서(plan)·통지(notice)·회의록(minutes)·개조식(gaejosik: 표지·목차·장헤더 자동)·업무보고(ministry: 중앙부처 업무보고: 장 띠·절 숫자칸·소제목 박스·① 항목 띠·성과 요약박스·별첨 띠)·서울방침(bangchim: 서울시 방침서: 제목표·파랑 부제·요약박스·[Ⅰ] 장 상자·절 띠·❶ 과제)·광진구(gwangjin: 광진구 보고서: 머리 표(제목·날짜·담당)·바탕 없는 요지 상자·Ⅰ 장 제목 밑줄·⇒ 결론 상자·본문 > 인용은 ※ 참고 상자)·보도자료(press)", "기안문")
    .option("--font <type>", "본문 글꼴: myeongjo(함초롬바탕) 또는 gothic(맑은 고딕)")
    .option("--pt <size>", "본문 글자 크기(pt)")
    .option("--line-spacing <percent>", "본문 줄간격(%)")
    .option("--profile <path>", "서식 프로필 JSON (kordoc profile로 추출) — 참조 문서의 표 테두리·음영·열폭·셀 글꼴 재현")
    .option("--template <hwpx>", "부서 서식 견본 HWPX — 견본의 쪽 설정·글꼴·제목표·담당 줄·요약 상자·□○-·※ 문단·표·참고 띠 서식을 그대로 쓰고 내용만 마크다운으로 (프리셋·서식·쪽 옵션과 함께 못 씀)")
    .option("--pack <kpack>", "기관팩(.kpack, kordoc pack build 로 만든 것) — 팩의 견본으로 --template 과 같이 생성 (프리셋·서식·쪽 옵션과 함께 못 씀)")
    .option("--pack-kind <kind>", "기관팩 안 문서 종류 (기본: 종류가 하나면 그것, 여럿이면 report)")
    .option("--org <name>", "표지 기관명 (표지를 켜는 프리셋 공통)")
    .option("--date <date>", "표지 날짜 (기본 오늘 — 'YYYY. M. D.')")
    .option("--toc", "목차 페이지 강제 켜기 (개조식 외 프리셋에서도 h2 목록으로 생성)")
    .option("--no-toc", "목차 페이지 끄기 (개조식 프리셋 기본 켜짐)")
    .option("--cover", "표지 페이지 강제 켜기 (개조식 외 프리셋에서도 첫 h1을 표지로)")
    .option("--no-cover", "표지 페이지 끄기 (개조식 프리셋 기본 켜짐)")
    .option("--approval <labels>", "결재란 직위 라벨 (쉼표 구분, 예: 담당,팀장,과장) — 문서 최상단 우측")
    .option("--page-numbers", "쪽번호 강제 켜기 (하단 중앙 '- 1 -')")
    .option("--no-page-numbers", "쪽번호 끄기 (개조식·보고서·계획서 기본 켜짐)")
    .option("--end-mark", "본문 끝 '끝.' 표시 강제 켜기")
    .option("--no-end-mark", "'끝.' 표시 끄기 (기안문 기본 켜짐)")
    .option("--no-body-title-box", "본문 첫 페이지 제목 반복 박스 끄기 (개조식+표지 기본 켜짐)")
    .option("--chapter-fit", "개조식 장 헤더 제목 칸을 글자 폭에 맞춤 (기본: 본문 폭까지)")
    .option("--h2-marker <type>", "h2 장 제목 표기: band(로마자 채움 칸 + 제목 띠 표 — 보고서·계획서 기본)·roman(Ⅰ. 텍스트)·number(1. — 통지 기본)·box(장 없이 □ 대항목)·none")
    .option("--band-color <hex>", "띠 제목 번호칸 채움색 #RRGGBB (기본 #003366 — 실측 최다. 교육청형 밝은 띠: #DFE6F7)")
    .option("--band-text-color <hex>", "띠 제목 번호 글자색 #RRGGBB (기본 #FFFFFF — 밝은 띠면 #000000)")
    .option("--summary-fill <color>", "요약 박스 바탕: #RRGGBB 또는 none(바탕 없음, 광진구 프리셋 기본)")
    .option("--summary <text>", "요약 박스 — 보고서·계획서·개조식·서울방침 (제목표·개조식 본문 첫 쪽 제목 상자 아래 음영 상자 — 마크다운 제목 직후 인용문(>)으로도 지정)")
    .option("--doc-info <spec>", "보고서 표지 문서정보표: docNum=스마트도시과-123,date=2026. 9. 6.,disclosure=공개,policyNo= (--cover와 함께)")
    .option("--dept <name>", "표지 부서명 (기관명 아래 괄호)")
    .option("--checklist [na]", "서울 사전 검토항목 점검표(보고서·계획서·서울방침) — 값 없으면 빈 서식, 해당없음 문항 번호를 주면(6,7,8) 나머지는 검토완료")
    .option("--cover-label <text>", "표지 우상단 취급 표시 — '대외주의'·'비공개' 빨간 테두리 박스 (업무보고 프리셋 실측)")
    .option("--fonts <spec>", "요소별 글꼴 오버라이드: body=나눔명조,heading=나눔고딕,ref=한양중고딕,table=맑은 고딕")
    .option("--sizes <spec>", "개조식 요소별 크기(pt): dae=16,cham=13,table=12,coverTitle=30 …")
    .option("--levels <spec>", "항목부호 단계별 위계 타이포: 0=HY견고딕/17/bold,1=한컴돋움/15/bold,2=휴먼명조/14 (depth 0~7, 숫자=pt·bold·plain·글꼴명)")
    .option("--levels-from <hwpx>", "견본 HWPX 에서 항목부호 단계별 글꼴·크기·굵기를 배워 적용 (kordoc levels 와 같은 추출, --levels 로 준 단계가 우선)")
    .option("--layout <pdf>", "보고서 PDF 의 모양을 재서 적용: 여백·줄간격·단계별(□ㅇ-※) 글꼴·크기·장 번호칸 색 (kordoc measure 와 같은 측정, 직접 준 옵션이 우선, --plain 과 함께 쓸 수 없음)")
    .option("--bullet2 <char>", "2단계 항목부호: ㅇ(이응 — 기안문·공고문 실측 지배)·○(원 — 보고서 양식)·◦·❍")
    .option("--agency <name>", "기관 서식 — 중앙행정기관 이름(국세청·교육부 …) 또는 공통. 보도자료 2,670건 실측 단계 글꼴·크기·2단계 부호·표 머리·기관 색 (보고서·계획서·업무보고·개조식·보도자료)")
    .option("--suppress-single", "단일 형제 항목 부호 생략 (편람 규정 — 기본은 하나여도 부호 부여)")
    .option("--total-row <pos>", "표 합계·총계·계 행 위치: top(머리행 바로 아래, 기본 — 공문 실무 관행) | bottom | keep(원고 그대로)")
    .option("--doc-head <spec>", "기안문 두문표: org=기관명,slogan=원훈,to=수신처,title=제목 (별지 제1호서식·서울 실결재 6행 표)")
    .option("--doc-foot <spec>", "기안문 결문표: sender=발신명의,drafter=주무관 홍길동,reviewer=과장 김철수,approver=국장 박영희,cooperator=협조자,docNum=시행(과-번호 (날짜)),receive=접수,zip=우편번호,address=주소,site=홈페이지,phone=전화,fax=전송,email=메일,disclosure=공개구분")
    .option("--report-info <text>", "보고서 담당자 행(제목표 아래) / 기안문 우상단 보고정보 행 — 예: '(2026. 7. 11., 과장 홍길동, ☎02-120)'")
    .option("--notice-head <spec>", "공고문 두문·결문: no=공고 제2026-1호,date=2026년 7월 11일,sender=행정안전부장관")
    .option("--press-head <spec>", "보도자료 머리: release=보도시점,distribute=배포일,dept=담당부서,manager=담당자,phone=연락처")
    .option("--press-sub <items>", "보도자료 부제 (세미콜론 구분, 제목 아래 '- … -')")
    .option("--press-people <items>", "보도자료 담당 표 사람별 행 — 구분/직급/이름/전화 를 세미콜론으로: '책임자/과장/이○○/044-000-0000;담당자/사무관/김○○/044-000-0001' (부서는 --press-head dept=)")
    .option("--plain", "공문서 모드 끄기 (범용 마크다운 변환)")
    .option("--paper <size>", "용지: A4·A3·B4·B5·Letter 또는 '210x297'(mm)")
    .option("--landscape", "용지 가로 방향")
    .option("--columns <n>", "다단 개수 (1~8)")
    .option("--column-gap <mm>", "단 사이 간격 mm (기본 8, 시험지 2단은 3)")
    .option("--column-line", "단 구분선 — 시험지처럼 가는 검은 실선")
    .option("--header <text>", "머리말 텍스트 (모든 쪽, 인라인 마크다운 허용)")
    .option("--footer <text>", "꼬리말 텍스트")
    .option("--image-dir <dir>", "마크다운 이미지 참조(![](x.png))를 이 디렉토리에서 읽어 실데이터 임베드")
    .option("--inline-math", "본문·표 셀의 인라인 수식 $…$ 를 한글 수식 개체로 (기본: 글자 유지 — 가격 표기 $ 오인 방지)")
    .option("--gate", "공문서 게이트 — 표기법·문체 error 와 윤문(AI 문체)·구성(논리 구조) 지적이 하나라도 있으면 파일을 만들지 않고 exit 1")
    .option("--json", "결과를 JSON 한 줄로 stdout 출력 — {output, preset, bytes, warnings}")
    .option("--silent", "진행 메시지 숨기기")
    .action(async (markdown: string, opts, cmd: Command) => {
      try {
        const {
          markdownToHwpx, hwpxToHwp, loadAgencyPack, packTemplate, resolvePackKind, packRoleWarnings, PRESET_ALIAS,
          unknownFontWarnings, incompatibleGongmunWarnings, gongmunLintWarnings, muncheLintWarnings, usesGaejosikMunche,
          slopLintWarnings, logicLintWarnings, usesLogicStructure, gongmunGate, formatGateFinding, applyMeasuredLayout,
          measurePdfLayout,
        } = await import("../index.js")
        const rootOpts = program.opts()
        const output: string | undefined = opts.output ?? rootOpts.output
        const silent: boolean = opts.silent ?? rootOpts.silent
        const plain: boolean = opts.plain ?? rootOpts.plain
        assertOutputExt(output, [".hwpx", ".hwp"], "결과는 HWPX·HWP 이니 .hwpx·.hwp 로 저장하세요", markdown === "-" ? [] : [markdown])

        // 입력: '-' 이면 stdin, 아니면 파일
        let md: string
        let baseName = "document"
        if (markdown === "-") {
          md = decodeText(await readInputStdin())
        } else {
          const inPath = resolve(markdown)
          md = decodeText(await readInputFile(inPath))
          baseName = basename(inPath).replace(/\.(md|markdown|txt)$/i, "")
        }

        // 부서 서식 견본 — 서식은 견본이 정하므로 프리셋·서식·쪽 옵션과 함께 쓰면 조용히 버리지 않고 멈춘다
        if (opts.template && opts.pack) {
          process.stderr.write("[kordoc] --template 과 --pack 은 함께 쓸 수 없습니다 — 하나만 주세요\n")
          process.exit(1)
        }
        if (opts.template || opts.pack) {
          const clash = TEMPLATE_CLI_CONFLICTS.filter((k) => cmd.getOptionValueSource(k) === "cli")
          // 루트에 준 --plain(kordoc --plain generate …)도 같은 충돌
          if (plain && !clash.includes("plain")) clash.push("plain")
          if (clash.length) {
            // --no-x 로 준 플래그는 값이 false — 사용자가 친 이름 그대로 알린다
            process.stderr.write(`[kordoc] ${templateConflictMessage(clash.map((k) => `--${opts[k] === false ? "no-" : ""}${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`))}\n`)
            process.exit(1)
          }
          if (!silent) {
            for (const w of [...gongmunLintWarnings(md, 5), ...muncheLintWarnings(md, 5), ...(opts.gate ? [] : slopLintWarnings(md, 5))]) process.stderr.write(`[kordoc] ⚠ ${w}\n`)
          }
          if (opts.gate) {
            const gate = gongmunGate(md, {})
            if (!gate.pass) {
              process.stderr.write(`[kordoc] 게이트 미통과 — ${gate.blocking.length}건을 고쳐 쓰고 다시 생성하세요 (파일 미생성)\n`)
              for (const f of gate.blocking) process.stderr.write(`  ${formatGateFinding(f)}\n`)
              process.exit(1)
            }
          }
          const tplPath = resolve(String(opts.template ?? opts.pack))
          let tplBytes: Uint8Array
          const warnings: string[] = []
          try {
            if (opts.pack) {
              const p = await loadAgencyPack(await readInputFile(tplPath))
              const kind = resolvePackKind(p, opts.packKind)
              tplBytes = packTemplate(p, kind)
              warnings.push(...packRoleWarnings(p.manifest.kinds[kind], md))
            } else tplBytes = await readInputFile(tplPath)
          } catch (err) {
            process.stderr.write(`[kordoc] ${commandError(err)}\n`)
            process.exit(1)
          }
          if (opts.totalRow !== undefined && !(TOTAL_ROWS as readonly string[]).includes(String(opts.totalRow))) {
            process.stderr.write(`[kordoc] --total-row 는 ${TOTAL_ROWS.join("/")}\n`)
            process.exit(1)
          }
          const buf = await markdownToHwpx(md, { template: tplBytes, warnings, ...(opts.totalRow ? { totalRow: opts.totalRow } : {}) })
          const outPath = resolve(output ?? (markdown === "-" ? `${baseName}.hwpx` : markdown.replace(/\.(md|markdown|txt)$/i, "") + ".hwpx"))
          // 원고와 견본 이름이 같으면(보고서.md --template 보고서.hwpx) 기본 출력 경로가 견본이 된다
          let sameAsTemplate = outPath === tplPath
          try { const a = statSync(outPath), b = statSync(tplPath); sameAsTemplate ||= a.ino === b.ino && a.dev === b.dev } catch { /* 출력 파일 없음 */ }
          if (sameAsTemplate) {
            process.stderr.write(`[kordoc] 출력 경로가 견본과 같습니다. 견본을 덮어쓰지 않습니다. -o 로 다른 경로를 지정하세요\n`)
            process.exit(1)
          }
          // -o 가 원고 마크다운(또는 그 별칭)이면 원고를 HWPX 로 덮었다
          createOutputGuard(markdown === "-" ? [] : [markdown])([outPath])
          const asHwp = /\.hwp$/i.test(outPath)
          const bytes = asHwp ? await hwpxToHwp(buf, { warnings, worker: true }) : new Uint8Array(buf)
          if (!silent) for (const w of warnings) process.stderr.write(`[kordoc] ⚠ ${w}\n`)
          mkdirSync(dirname(outPath), { recursive: true })
          writeResult(outPath, Buffer.from(bytes))
          if (!silent) process.stderr.write(`[kordoc] ${asHwp ? "HWP" : "HWPX"} 생성 (${opts.pack ? "기관팩" : "견본"}:${basename(tplPath)}) → ${outPath}\n`)
          if (opts.json) process.stdout.write(JSON.stringify({ output: outPath, preset: null, ...(opts.pack ? { pack: tplPath, packKind: opts.packKind ?? null } : { template: tplPath }), bytes: bytes.byteLength, warnings }) + "\n")
          return
        }

        if (plain && opts.layout !== undefined) {
          process.stderr.write("[kordoc] --layout 은 --plain 과 함께 쓸 수 없습니다\n")
          process.exit(1)
        }
        // 공문서 옵션은 프리셋이 있을 때만 쓰인다. 종전엔 --plain 이 말없이 버리고 범용으로 성공했다(MCP generate_document 와 같은 목록)
        if (plain) {
          const keys = ["preset", ...GONGMUN_ONLY_KEYS.flatMap((k) => k === "bodyPt" ? ["pt"] : k === "press" ? ["pressHead", "pressSub", "pressPeople"] : [k]), "levelsFrom"]
          const clash = keys.filter((k) => cmd.getOptionValueSource(k) === "cli")
          if (clash.length) {
            process.stderr.write(`[kordoc] ${gongmunOnlyMessage(clash.map((k) => `--${opts[k] === false ? "no-" : ""}${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`), "cli")}\n`)
            process.exit(1)
          }
        }

        // 공문서 옵션 구성 — 값 검증(열거)과 조립은 gongmun-surface SSOT, 여기는
        // commander 표면 사정(kv 파싱·--no-x 기본값)을 중립 입력으로 정돈하는 어댑터만
        let gongmun: import("../index.js").GongmunOptions | undefined
        if (!plain) {
          const presetKey = String(opts.preset).trim()
          const preset = Object.hasOwn(PRESET_ALIAS, presetKey) ? PRESET_ALIAS[presetKey] : undefined
          if (!preset) {
            process.stderr.write(`[kordoc] 알 수 없는 프리셋: ${opts.preset} (기안문/보고서/계획서/통지/회의록/개조식/업무보고/서울방침/광진구/보도자료)\n`)
            process.exit(1)
          }
          const enumCheck = <T extends readonly string[]>(flag: string, value: unknown, allowed: T): (typeof allowed)[number] | undefined => {
            if (value === undefined) return undefined
            if (!allowed.includes(String(value))) {
              process.stderr.write(`[kordoc] ${flag} 는 ${allowed.join("/")}\n`)
              process.exit(1)
            }
            return value as (typeof allowed)[number]
          }
          // 견본 HWPX 단계별 서식 — 대표값이 정해진 단계·속성만 (--levels 가 우선)
          let learnedLevels: Record<string, { font?: string; pt?: number; bold?: boolean }> | undefined
          if (opts.levelsFrom) {
            const { extractLevelStyles } = await import("../hwpx/level-styles.js")
            const learned = await extractLevelStyles(toArrayBuffer(await readInputFile(resolve(String(opts.levelsFrom)))))
            learnedLevels = learned.levels
            if (!silent) process.stderr.write(learned.spec
              ? `[kordoc] 견본 단계별 서식: ${learned.spec}\n`
              : `[kordoc] ⚠️ 견본에서 단계별 대표 서식을 정하지 못함 (단계마다 표본 3개 이상·한 값 60% 이상 필요) — 엔진 기본값 사용\n`)
          }
          // "key=value,key=value" 스펙 파싱 — 값의 '='는 보존(첫 '='만 분리). 쉼표는
          // 구분자라 값에 못 들어감 — '=' 없는 조각(잘린 값의 꼬리 등)은 무증상 드랍
          // 대신 경고로 노출 (v4.0.6: 두문 title 값 유실이 조용히 지나가던 것 봉합)
          const parseKv = (spec: string, flag: string): Record<string, string> => {
            const out: Record<string, string> = {}
            for (const piece of spec.split(",")) {
              const p = piece.trim()
              if (!p) continue
              const eq = p.indexOf("=")
              const key = eq > 0 ? p.slice(0, eq).trim() : ""
              const value = eq > 0 ? p.slice(eq + 1).trim() : ""
              if (!key || !value) {
                process.stderr.write(`[kordoc] ${flag}: 'key=value' 형식이 아닌 조각 무시 — "${p}" (값에 쉼표는 쓸 수 없습니다)\n`)
                continue
              }
              out[key] = value
            }
            return out
          }
          const pressKv = opts.pressHead ? parseKv(String(opts.pressHead), "--press-head") : {}
          gongmun = buildGongmunOptions({
            preset,
            font: enumCheck("--font", opts.font, BODY_FONTS),
            bodyPt: opts.pt ? Number(opts.pt) : undefined,
            lineSpacing: opts.lineSpacing ? Number(opts.lineSpacing) : undefined,
            org: opts.org, date: opts.date,
            cover: opts.cover, toc: opts.toc,
            approval: opts.approval ? String(opts.approval).split(",").map((s: string) => s.trim()).filter(Boolean) : undefined,
            pageNumbers: opts.pageNumbers, endMark: opts.endMark,
            // --no-body-title-box 단독 플래그 — commander 기본 true는 "미지정"으로 정돈
            bodyTitleBox: opts.bodyTitleBox === false ? false : undefined,
            chapterFit: opts.chapterFit,
            h2Marker: enumCheck("--h2-marker", opts.h2Marker, H2_MARKERS),
            bandColor: opts.bandColor, bandTextColor: opts.bandTextColor,
            fonts: opts.fonts ? parseKv(String(opts.fonts), "--fonts") : undefined,
            sizes: opts.sizes
              ? Object.fromEntries(
                Object.entries(parseKv(String(opts.sizes), "--sizes")).map(([k, v]) => [k, Number(v)]).filter(([, v]) => Number.isFinite(v as number)),
              )
              : undefined,
            levels: opts.levels || learnedLevels
              ? { ...learnedLevels, ...(opts.levels ? parseLevelsSpec(String(opts.levels)) : {}) }
              : undefined,
            bullet2: enumCheck("--bullet2", opts.bullet2, BULLET2_CHARS),
            suppressSingle: opts.suppressSingle ? true : undefined,
            totalRow: enumCheck("--total-row", opts.totalRow, TOTAL_ROWS),
            docHead: opts.docHead ? parseKv(String(opts.docHead), "--doc-head") : undefined,
            docFoot: opts.docFoot ? parseKv(String(opts.docFoot), "--doc-foot") : undefined,
            reportInfo: opts.reportInfo ? String(opts.reportInfo) : undefined,
            summary: opts.summary ? String(opts.summary) : undefined,
            summaryFill: opts.summaryFill ? String(opts.summaryFill) : undefined,
            docInfo: opts.docInfo ? parseKv(String(opts.docInfo), "--doc-info") : undefined,
            checklist: opts.checklist === undefined ? undefined : opts.checklist === true ? true : { na: String(opts.checklist).split(",").map((x) => Number(x.trim())).filter((x) => x !== 0) },
            dept: opts.dept ? String(opts.dept) : undefined,
            coverLabel: opts.coverLabel ? String(opts.coverLabel) : undefined,
            agency: opts.agency ? String(opts.agency) : undefined,
            noticeHead: opts.noticeHead ? parseKv(String(opts.noticeHead), "--notice-head") : undefined,
            press: opts.pressHead || opts.pressSub || opts.pressPeople
              ? {
                release: pressKv.release, distribute: pressKv.distribute,
                sub: opts.pressSub ? String(opts.pressSub).split(";").map((s: string) => s.trim()).filter(Boolean) : undefined,
                contact: pressKv.dept || pressKv.manager || pressKv.phone || opts.pressPeople
                  ? {
                    dept: pressKv.dept, manager: pressKv.manager, phone: pressKv.phone,
                    ...(opts.pressPeople ? {
                      people: String(opts.pressPeople).split(";").map((s: string) => s.trim()).filter(Boolean)
                        .map((s: string) => { const [role, title, name, phone] = s.split("/").map((x) => x.trim()); return { role, title, name, phone } }),
                    } : {}),
                  }
                  : undefined,
              }
              : undefined,
          })
        }

        // 보고서 PDF 에서 잰 모양 — 직접 준 옵션이 비운 자리만 채운다
        if (gongmun && opts.layout) {
          const measured = applyMeasuredLayout(gongmun, await measurePdfLayout(await readInputFile(resolve(String(opts.layout)))))
          gongmun = measured.gongmun
          if (!silent) {
            process.stderr.write(`[kordoc] PDF 모양 적용: ${measured.applied.join(" · ") || "없음"}\n`)
            for (const w of measured.warnings) process.stderr.write(`[kordoc] ⚠ ${w}\n`)
          }
        }
        // 폰트 오버라이드 오타·미설치 경고 (A2) — 생성은 진행
        if (gongmun?.fonts && !silent) {
          for (const w of unknownFontWarnings(gongmun.fonts)) process.stderr.write(`[kordoc] ${w}\n`)
        }
        if (gongmun?.levels && !silent) {
          for (const w of unknownFontWarnings(levelFontRecord(gongmun.levels))) process.stderr.write(`[kordoc] ${w}\n`)
        }
        // 프리셋 비호환 옵션 경고 (v4.0.6) — 조용한 폐기 대신 노출, 생성은 진행
        if (gongmun && !silent) {
          for (const w of incompatibleGongmunWarnings(gongmun)) process.stderr.write(`[kordoc] ⚠ ${w}\n`)
        }
        // 공문서 표기법 검수 (편람 기준, 조언용) — 생성은 진행, stderr 경고만
        if (gongmun && !silent) {
          for (const w of gongmunLintWarnings(md, 5, { refEnDash: gongmun.preset === "gwangjin" })) process.stderr.write(`[kordoc] ⚠ ${w}\n`)
        }
        // 개조식 문체 검수: 보고서·계획서·개조식·업무보고·광진구 보고서 프리셋만. 기안문(경어)·통지·보도자료는
        // 문체 관행이 달라 적용하지 않는다 (범위를 좁히는 것이 오탐을 막는다)
        if (gongmun && !silent && usesGaejosikMunche(gongmun.preset)) {
          for (const w of muncheLintWarnings(md, 5)) process.stderr.write(`[kordoc] ⚠ ${w}\n`)
        }
        // 윤문(AI 문체)·구성(논리 구조) 검수 — 구성은 보고서·계획서 계열만 (기안문·통지·회의록·보도자료는 서식이 따로 있다)
        if (gongmun && !silent && !opts.gate) {
          for (const w of slopLintWarnings(md, 5)) process.stderr.write(`[kordoc] ⚠ ${w}\n`)
          if (usesLogicStructure(gongmun.preset)) for (const w of logicLintWarnings(md, 5)) process.stderr.write(`[kordoc] ⚠ ${w}\n`)
        }
        if (opts.gate) {
          const gate = gongmunGate(md, { preset: gongmun?.preset })
          if (!gate.pass) {
            process.stderr.write(`[kordoc] 게이트 미통과 — ${gate.blocking.length}건을 고쳐 쓰고 다시 생성하세요 (파일 미생성)\n`)
            for (const f of gate.blocking) process.stderr.write(`  ${formatGateFinding(f)}\n`)
            process.exit(1)
          }
          if (!silent) process.stderr.write(`[kordoc] 게이트 통과 (표기법·문체·윤문·구성)\n`)
        }

        // 서식 프로필 (이슈 #41) — 경계 zod 검증 후 라이브러리에 전달 (MCP와 공유 스키마)
        let profile: FormatProfile | undefined
        if (opts.profile) {
          const { parseFormatProfileJson } = await import("../hwpx/profile-io.js")
          profile = parseFormatProfileJson(decodeText(await readInputFile(resolve(String(opts.profile)))))
          if (!silent) process.stderr.write(`[kordoc] 서식 프로필 적용: 표 ${profile.tables.length}개 (${opts.profile})\n`)
        }

        // 페이지 옵션 (v4.5.0) — 용지·방향·다단·머리말/꼬리말
        let page: import("../index.js").PageOptions | undefined
        if (opts.paper || opts.landscape || opts.columns || opts.columnGap || opts.columnLine || opts.header || opts.footer) {
          let size: import("../index.js").PageOptions["size"]
          if (opts.paper) {
            const wh = /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/i.exec(String(opts.paper).trim())
            size = wh ? { widthMm: Number(wh[1]), heightMm: Number(wh[2]) } : (String(opts.paper) as "A4")
          }
          page = {
            ...(size !== undefined ? { size } : {}),
            ...(opts.landscape ? { orientation: "landscape" as const } : {}),
            ...(opts.columns ? { columns: Number(opts.columns) } : {}),
            ...(opts.columnGap ? { columnGapMm: Number(opts.columnGap) } : {}),
            ...(opts.columnLine ? { columnLine: true } : {}),
            ...(opts.header ? { header: String(opts.header) } : {}),
            ...(opts.footer ? { footer: String(opts.footer) } : {}),
          }
        }
        // MCP와 같은 Unicode·실경로 검증을 적용한다.
        let imageBytes: Record<string, Uint8Array> | undefined
        if (opts.imageDir) {
          const { loadGenerationImages } = await import("../shared/generate-images.js")
          const dir = resolve(String(opts.imageDir))
          const loaded = await loadGenerationImages(md, dir)
          imageBytes = loaded.images
          if (!silent) {
            process.stderr.write(`[kordoc] 이미지 임베드: ${Object.keys(imageBytes ?? {}).length}개 (${dir})\n`)
            for (const warning of loaded.warnings) process.stderr.write(`[kordoc] ⚠ ${warning}\n`)
          }
        }

        const genWarnings: string[] = []
        if (!opts.imageDir) {
          const { missingImageDirWarning } = await import("../shared/generate-images.js")
          const missing = missingImageDirWarning(md, "--image-dir")
          if (missing) genWarnings.push(missing)
        }
        const inlineMath = opts.inlineMath === true
        const buf = await markdownToHwpx(md, gongmun || profile || page || imageBytes || inlineMath
          ? {
            ...(gongmun ? { gongmun } : {}), ...(profile ? { profile } : {}),
            ...(page ? { page } : {}), ...(imageBytes ? { images: imageBytes } : {}),
            ...(inlineMath ? { inlineMath } : {}),
            warnings: genWarnings,
          }
          : undefined)
        const outPath = resolve(output ?? (markdown === "-" ? `${baseName}.hwpx` : markdown.replace(/\.(md|markdown|txt)$/i, "") + ".hwpx"))
        // 출력이 원고·서식 프로필·견본(--levels-from)·모양 PDF(--layout) 가운데 하나(또는 그 별칭)면 쓰지 않는다: 종전엔 -o 원고.md 가 원고를 덮었다
        createOutputGuard([...(markdown === "-" ? [] : [markdown]), ...[opts.profile, opts.levelsFrom, opts.layout].filter((p): p is string => typeof p === "string")])([outPath])
        const asHwp = /\.hwp$/i.test(outPath)
        const bytes = asHwp ? await hwpxToHwp(buf, { warnings: genWarnings, worker: true }) : new Uint8Array(buf)
        if (!silent) for (const w of genWarnings) process.stderr.write(`[kordoc] ⚠ ${w}\n`)
        mkdirSync(dirname(outPath), { recursive: true })
        writeResult(outPath, Buffer.from(bytes))

        if (!silent) {
          const mode = gongmun ? `공문서:${gongmun.preset}` : "범용"
          process.stderr.write(`[kordoc] ${asHwp ? "HWP" : "HWPX"} 생성 (${mode}) → ${outPath}\n`)
        }
        // 다른 프로그램(한/글 실시간 편집 도구 등)이 결과를 받아 이어 쓰도록 — 사람용 메시지는 그대로 stderr
        if (opts.json) {
          process.stdout.write(JSON.stringify({ output: outPath, preset: gongmun?.preset ?? null, bytes: bytes.byteLength, warnings: genWarnings }) + "\n")
        }
      } catch (err) {
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exit(1)
      }
    })

  program
    .command("measure <pdf>")
    .description("보고서 PDF 의 모양 재기: 쪽 여백·줄간격·단계별(□ㅇ-※) 글꼴·크기·들여쓰기·장 번호칸 색 (generate --layout 으로 바로 적용)")
    .option("--json", "잰 값을 JSON 으로 stdout 출력")
    .option("--preset <name>", "이 프리셋에 적용될 값도 보이기 (기본: 보고서)", "보고서")
    .action(async (file: string, opts) => {
      try {
        const { applyMeasuredLayout, measurePdfLayout, PRESET_ALIAS } = await import("../index.js")
        const spec = await measurePdfLayout(await readInputFile(resolve(file)))
        const presetKey = String(opts.preset).trim()
        const preset = Object.hasOwn(PRESET_ALIAS, presetKey) ? PRESET_ALIAS[presetKey] : "report"
        const result = applyMeasuredLayout({ preset }, spec)
        if (opts.json) {
          process.stdout.write(JSON.stringify({ spec, preset, gongmun: result.gongmun, applied: result.applied, warnings: result.warnings }, null, 2) + "\n")
          return
        }
        const sampled = spec.sampledPages < spec.pageCount ? ` 앞 ${spec.sampledPages}쪽을 훑어` : ""
        process.stdout.write(`쪽 ${spec.pageCount}개 중${sampled} ${spec.measuredPages.length}개를 쟀습니다 (${spec.page.widthMm}×${spec.page.heightMm}mm)\n`)
        if (spec.edges) process.stdout.write(`가장자리 위 ${spec.edges.top}·아래 ${spec.edges.bottom}·왼쪽 ${spec.edges.left}·오른쪽 ${spec.edges.right}mm\n`)
        for (const lv of spec.levels) process.stdout.write(`${lv.depth}단계 ${lv.marker} ${lv.font ?? `(알 수 없는 글꼴 ${lv.pdfFont})`} ${lv.pt}pt · 부호 ${lv.markerMm}mm·글 ${lv.textMm}mm · ${lv.lines}줄\n`)
        if (spec.ref) process.stdout.write(`※ ${spec.ref.font ?? `(알 수 없는 글꼴 ${spec.ref.pdfFont})`} ${spec.ref.pt}pt\n`)
        if (spec.lineSpacing) process.stdout.write(`줄간격 ${spec.lineSpacing}%\n`)
        if (spec.chapterFill) process.stdout.write(`장 번호칸 ${spec.chapterFill}\n`)
        process.stdout.write(`${opts.preset} 프리셋에 적용: ${result.applied.join(" · ") || "없음"}\n`)
        for (const w of result.warnings) process.stderr.write(`[kordoc] ⚠ ${w}\n`)
      } catch (err) {
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exit(1)
      }
    })

  program
    .command("levels <file>")
    .description("견본 HWPX 의 항목부호 단계별 글꼴·크기·굵기 추출 — generate --levels 값과 단계별 분포·서식 편차 (kordoc levels 견본.hwpx, generate --levels-from 으로 바로 적용)")
    .option("--json", "추출 결과(levels·spec·stats·deviations)를 JSON 으로 stdout 출력")
    .action(async (file: string, opts) => {
      try {
        const { extractLevelStyles } = await import("../hwpx/level-styles.js")
        const r = await extractLevelStyles(toArrayBuffer(await readInputFile(resolve(file))))
        if (opts.json) {
          process.stdout.write(JSON.stringify(r, null, 2) + "\n")
          return
        }
        if (!r.scheme) {
          process.stderr.write(`[kordoc] ${r.note ?? "항목부호(□·ㅇ·- 또는 1.·가.)로 시작하는 문단이 없음"}\n`)
          return
        }
        process.stdout.write(`${r.spec || "(대표값 없음 — 단계마다 표본 3개 이상·한 값 60% 이상 필요)"}\n`)
        for (const st of r.stats.filter(x => x.scheme === r.scheme)) {
          const top = (m: Record<string, number>) => Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}×${n}`).join(" ")
          process.stderr.write(`  ${st.depth}단계 ${st.markers.join("")} 표본 ${st.samples} — 글꼴 ${top(st.font)} · 크기 ${top(st.pt)} · 굵게 ${top(st.bold)}\n`)
        }
        if (r.deviations.length) process.stderr.write(`[kordoc] 서식 편차 ${r.deviations.length}건 — kordoc lint ${file} --styles 로 확인\n`)
      } catch (err) {
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exit(1)
      }
    })

  program
    .command("profile <file>")
    .description("HWPX 표 서식 프로필 추출 — 참조 문서의 표 테두리·음영·열폭·셀 글꼴을 JSON으로 (generate --profile로 재현) — kordoc profile 참조.hwpx -o 서식.json")
    .option("-o, --output <path>", "출력 JSON 경로 (기본: <입력>.profile.json)")
    .option("--silent", "진행 메시지 숨기기")
    .action(async (file: string, opts) => {
      try {
        const rootOpts = program.opts()
        const output: string | undefined = opts.output ?? rootOpts.output
        const silent: boolean = opts.silent ?? rootOpts.silent
        const absPath = resolve(file)
        assertOutputExt(output, [".json"], "결과는 JSON 이니 .json 으로 저장하세요", [absPath])
        const { hwpxToProfile } = await import("../hwpx/extract-profile.js")
        const profile = await hwpxToProfile(await readInputFile(absPath))
        const outPath = resolve(output ?? absPath.replace(/\.hwpx$/i, "") + ".profile.json")
        // -o 가 입력 HWPX(또는 그 별칭)이면 원본을 JSON 으로 덮었다
        createOutputGuard([absPath])([outPath])
        mkdirSync(dirname(outPath), { recursive: true })
        writeResult(outPath, JSON.stringify(profile, null, 2))
        if (!silent) process.stderr.write(`[kordoc] 서식 프로필 추출: 표 ${profile.tables.length}개 → ${outPath}\n`)
      } catch (err) {
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exit(1)
      }
    })

  program
    .command("lint <file>")
    .description("공문서 표기법 검수 — 날짜·시간·금액·붙임 등 행정업무운영 편람 표기법 (md/txt 또는 HWPX·HWP·PDF 등 문서, '-'=stdin). error 있으면 exit 1")
    .option("--json", "JSON 출력")
    .option("--munche", "개조식 문체 검수 병행 — 서술형 종결·당위·수사·항목 길이 (보고서·계획서 원고용)")
    .option("--numbers", "본문 수치 ↔ 표 수치 대조 병행 — 표 가까이 본문의 수치가 그 표에 있는지 (확인 목록, exit 코드에는 영향 없음)")
    .option("--styles", "단계별 서식 편차 병행 (HWPX) — 같은 항목부호 단계인데 글꼴·크기·굵기가 대표값과 다른 문단 (exit 코드에는 영향 없음)")
    .option("--slop", "윤문 검수 병행 — 생성형 AI 문체(결산 접속어·평론 상투구·체감 상투구·추상 성과 줄·번역투)")
    .option("--logic", "구성 검수 병행 — 보고서·계획서의 논리 구조(왜→무엇→어떻게, 문제점↔방안 짝, 배경 사실·기대효과 목표치)")
    .option("--budget", "예산 문서 검수 병행 — 산출근거 곱셈 검산·표 합계 재계산(틀리면 error, exit 1)·합계 행 위치·외화 표기(원화 먼저·환율 기준)·증감 기준(본예산/최종예산)")
    .option("--gate", "공문서 게이트 — 표기법·문체 error 와 윤문·구성 지적(경고 포함)이 하나라도 있으면 exit 1 (결재 올리기 전 최종 점검)")
    .option("--preset <name>", "게이트 범위를 프리셋에 맞춤 — 개조식 계열이면 문체, 보고서·계획서 계열이면 구성 검수를 켬")
    .option("--pack <kpack>", "기관팩 견본과 견주기: 구성 순서·빠진 절·□·ㅇ 개수·끝맺음·(소제목) 비율·표기 (exit 코드에는 영향 없음)")
    .option("--pack-kind <kind>", "--pack 의 문서 종류 (기본: 종류가 하나면 그것)")
    .option("--writing <name>", "내장 글쓰기 프로필과 견주기 (예: 광진구). --pack 과 같은 검수")
    .option("--doc-type <type>", "--pack·--writing 견주기의 문서 종류: 원페이퍼·계획·검토·결과·착수·기본계획·사업별쪽 (없으면 제목·쪽수·□ 개수로 가름)")
    .action(async (file: string, opts) => {
      try {
        const { detectFormat, PRESET_ALIAS, runLintSuite, usesGaejosikMunche } = await import("../index.js")
        const { DOC_TYPES } = await import("../hwpx/writing-profile.js")
        const raw = file === "-" ? await readInputStdin() : await readInputFile(resolve(file))
        // 문서 파일은 파싱한 본문 마크다운을 검사한다 — UTF-8 텍스트로 읽으면 압축 바이트가 본문으로 둔갑해
        // 위반 수백~수천 건이 쏟아졌다("보고서.hwpx" 실측 1,193건)
        const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer
        const kind = detectFormat(ab)
        let text: string
        let irBlocks: Parameters<typeof numberBlocksFromIR>[0] | undefined
        let pages: number | undefined
        if (kind === "unknown") text = decodeText(raw)
        else {
          const { parse } = await import("../index.js")
          const parsed = await parse(ab, lintParseOptions(file === "-" ? undefined : resolve(file), !!(opts.pack || opts.writing)))
          if (!parsed.success) {
            process.stderr.write(`[kordoc] 오류: ${kind} 문서를 읽지 못했습니다 — ${parsed.error}\n`)
            process.exit(1)
          }
          text = parsed.markdown
          irBlocks = parsed.blocks
          // 쪽 수는 실제 쪽일 때만(HWPX 줄 배치 정보·PDF). 원페이퍼 가르기
          if (parsed.metadata?.pageMode !== "section") pages = parsed.metadata?.pageCount
        }
        // 문체 검수는 옵트인 — 축이 다르고(표기법 vs 종결·수사), 개조식이 아닌 원고에는
        // 적용하면 안 되기 때문에 기본 동작은 종전 그대로 둔다 (판정은 MCP lint_document 와 같은 runLintSuite)
        const presetKey = opts.preset === undefined ? undefined : String(opts.preset).trim()
        const preset = presetKey !== undefined && Object.hasOwn(PRESET_ALIAS, presetKey) ? PRESET_ALIAS[presetKey] : undefined
        if (opts.preset !== undefined && !preset) {
          process.stderr.write(`[kordoc] 알 수 없는 프리셋: ${opts.preset}\n`)
          process.exit(1)
        }
        if (opts.pack && opts.writing) {
          process.stderr.write(`[kordoc] --pack 과 --writing 은 함께 쓸 수 없습니다\n`)
          process.exit(1)
        }
        let writing: WritingProfile | undefined
        if (opts.pack) {
          const { loadAgencyPack, packWriting } = await import("../hwpx/agency-pack.js")
          writing = packWriting(await loadAgencyPack(await readInputFile(resolve(String(opts.pack)))), opts.packKind)
        } else if (opts.writing) {
          const { builtinWriting, builtinWritingNames } = await import("../hwpx/writing-builtin.js")
          const b = builtinWriting(String(opts.writing))
          if (!b) {
            process.stderr.write(`[kordoc] 내장 글쓰기 프로필이 없습니다: ${opts.writing} (있는 것: ${builtinWritingNames().join("·")})\n`)
            process.exit(1)
          }
          writing = b.profile
        }
        if (opts.docType !== undefined && !(DOC_TYPES as readonly string[]).includes(String(opts.docType))) {
          process.stderr.write(`[kordoc] 알 수 없는 문서 종류: ${opts.docType} (${DOC_TYPES.join("·")})\n`)
          process.exit(1)
        }
        const suite = runLintSuite(text, {
          parsed: kind !== "unknown", irBlocks, preset, writing, writingDocType: opts.docType as DocType | undefined, pages,
          munche: opts.munche, numbers: opts.numbers, budget: opts.budget, slop: opts.slop, logic: opts.logic, gate: opts.gate,
        })
        const { findings, numbers } = suite
        const munche = suite.munche ?? [], slop = suite.slop ?? [], logic = suite.logic ?? [], budget = suite.budget ?? []
        const { extractLevelStyles } = await import("../hwpx/level-styles.js")
        const styles = opts.styles && kind === "hwpx" ? (await extractLevelStyles(ab)).deviations : undefined
        if (opts.styles && kind !== "hwpx") process.stderr.write(`[kordoc] --styles 는 HWPX 문서만 — 건너뜀\n`)
        const failed = !suite.summary.ok
        if (opts.json) {
          const { summary, ...rest } = suite
          process.stdout.write(JSON.stringify({ ...rest, ...(styles ? { styles } : {}), summary }, null, 2) + "\n")
        } else {
          // 사람용 리포트는 stderr — 기계용(--json)만 stdout (validate와 채널 일관)
          process.stderr.write(`[kordoc] 표기법 검수: 위반 ${findings.length}건 (error ${findings.filter((f) => f.severity === "error").length}, warning ${findings.filter((f) => f.severity !== "error").length})\n`)
          for (const f of findings) {
            process.stderr.write(`  L${f.line} [${f.severity}] ${f.rule}: "${f.match}" — ${f.message}${f.suggest ? ` → ${f.suggest}` : ""}\n`)
          }
          if (styles) {
            process.stderr.write(`[kordoc] 단계별 서식 편차: ${styles.length}건\n`)
            const show = (st: { font?: string; pt?: number; bold?: boolean }) => [st.font, st.pt === undefined ? undefined : `${st.pt}pt`, st.bold === undefined ? undefined : st.bold ? "굵게" : "보통"].filter(Boolean).join("/")
            for (const d of styles) process.stderr.write(`  ${d.depth}단계 "${d.text}" — ${show(d.got)} (대표 ${show(d.expected)})\n`)
          }
          if (numbers) {
            process.stderr.write(`[kordoc] 수치 대조: 표 가까이 본문 수치 ${numbers.checked}개 중 표에서 못 찾은 ${numbers.review.length}개 (확인 필요)\n`)
            for (const r of numbers.review) process.stderr.write(`  "${r.match}" — ${r.context}\n`)
          }
          const section = (label: string, list: typeof findings) => {
            const e = list.filter((f) => f.severity === "error").length
            process.stderr.write(`[kordoc] ${label}: 위반 ${list.length}건 (error ${e}, warning ${list.length - e})\n`)
            for (const f of list) process.stderr.write(`  L${f.line} [${f.severity}] ${f.rule}: "${f.match}" — ${f.message}${f.suggest ? ` → ${f.suggest}` : ""}\n`)
          }
          if (opts.slop || opts.gate) section("윤문 검수", slop)
          if (opts.logic || opts.gate) section("구성 검수", logic)
          if (opts.budget) section("예산 검수", budget)
          if (writing) section("견본 대비 검수", suite.writing ?? [])
          if (munche.length || opts.munche || (opts.gate && preset && usesGaejosikMunche(preset))) {
            const me = munche.filter((f) => f.severity === "error").length
            process.stderr.write(`[kordoc] 문체 검수: 위반 ${munche.length}건 (error ${me}, warning ${munche.length - me})\n`)
            for (const f of munche) {
              process.stderr.write(`  L${f.line} [${f.severity}] ${f.rule}: "${f.match}" — ${f.message}${f.suggest ? ` → ${f.suggest}` : ""}\n`)
            }
          }
          if (opts.gate) process.stderr.write(failed ? `[kordoc] 게이트 미통과 — 표기법·문체 error 와 윤문·구성 지적을 모두 고쳐 쓰세요\n` : `[kordoc] 게이트 통과\n`)
        }
        process.exit(failed ? 1 : 0)
      } catch (err) {
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exit(1)
      }
    })

  program
    .command("lint-blocks <file>")
    .description("블록 단위 검수 — JSON {blocks:[{id,text,table?:{id,row,col}}], options?:{munche,slop,logic,numbers,budget,gate,preset}} 를 받아 지적마다 block·offset·length 로 (열린 문서 편집 도구용, '-'=stdin). 결과 JSON 은 stdout, error 있으면 exit 1")
    .action(async (file: string) => {
      try {
        const { lintBlocks, PRESET_ALIAS } = await import("../index.js")
        const raw = decodeText(file === "-" ? await readInputStdin() : await readInputFile(resolve(file)))
        // 입력 잘못은 할 일이 보이는 문구로(KordocError). 일반 Error 는 sanitizeError 가 "문서 처리 중 오류" 로 가린다
        let input: { blocks?: unknown; options?: Record<string, unknown> } | null
        try {
          input = JSON.parse(raw)
        } catch {
          throw new KordocError(`입력이 JSON 이 아닙니다. {"blocks":[{"id":"p1","text":"검수할 글"}]} 꼴로 주세요`)
        }
        if (!input || !Array.isArray(input.blocks)) throw new KordocError(`blocks 배열이 없습니다. {"blocks":[{"id":"p1","text":"검수할 글"}]} 꼴로 주세요`)
        // 블록 범위는 MCP lint_document·워커 lint_blocks·라이브러리와 한 곳(lint-blocks-schema.ts). 음수 행 번호를 받아 그 칸 글을 검수하지 않은 채 exit 0 이었다
        const { lintBlockListSchema, lintBlockIssues } = await import("../hwpx/lint-blocks-schema.js")
        const checked = lintBlockListSchema.safeParse(input.blocks)
        if (!checked.success) throw new KordocError(lintBlockIssues(checked.error, "blocks"))
        const blocks = checked.data
        const opt = input.options ?? {}
        const presetKey = typeof opt.preset === "string" ? opt.preset.trim() : undefined
        const preset = presetKey !== undefined && Object.hasOwn(PRESET_ALIAS, presetKey) ? PRESET_ALIAS[presetKey] : undefined
        if (presetKey !== undefined && !preset) throw new KordocError(`알 수 없는 프리셋: ${presetKey}`)
        const flag = (k: string) => opt[k] === true
        const result = lintBlocks(blocks, { preset, munche: flag("munche"), slop: flag("slop"), logic: flag("logic"), numbers: flag("numbers"), budget: flag("budget"), gate: flag("gate") })
        process.stdout.write(JSON.stringify(result) + "\n")
        process.exitCode = result.summary.ok ? 0 : 1
      } catch (err) {
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exitCode = 2
      }
    })

  program
    .command("redact <files...>")
    .description("개인정보 서식 보존 마스킹 — 주민·외국인등록번호·전화·이메일·카드·계좌·사업자등록번호·여권·운전면허(--rules 로 인명·주소 opt-in)를 탐지해 HWPX/HWP는 원본 서식 그대로 같은 길이로 가린 파일(본문·표·머리말/꼬리말·각주·글상자·미리보기·메타데이터 포함), 그 외 포맷(PDF 등)은 원본을 건드리지 않고 마스킹된 마크다운만 출력. 자동 검출 보조 도구이므로 결과는 반드시 사람이 최종 확인하세요 (이미지 속 글자는 탐지 불가)")
    .option("--rules <csv>", "적용 룰 (기본: rrn,phone,email,card,account,brn,passport,driver — crn(법인등록번호),ip,name(인명),address(주소)는 opt-in)")
    .option("--model [variant]", "인명·주소를 학습 모델(schift-ko-pii-ax-v1)로도 탐지: name·address 룰을 함께 켬. variant: int8(기본, 처음 151MB 받음)·q4(81MB). onnxruntime-node 필요, 모델은 Schift License(기관 업무에 쓰기 전에 사용 조건 확인)")
    .option("--mask-char <ch>", "마스크 문자 1글자 (기본: ●)")
    .option("--keep <text>", "가리지 않고 남길 글 (기관 대표번호·담당자 이름 등, 여러 번 줄 수 있음). 걸린 글이 이 글과 같거나(띄어쓰기·하이픈 무시) 이 글 안에 낱말째 들어 있으면 남긴다",
      (v: string, prev: string[]) => [...prev, v], [] as string[])
    .option("-o, --output <path>", "출력 경로 (단일 파일 시)")
    .option("-d, --out-dir <dir>", "출력 디렉토리 (다중 파일 시)")
    .option("--dry-run", "탐지 리포트만 출력, 파일 미생성")
    .option("--json", "리포트를 JSON으로 stdout 출력")
    .option("--silent", "진행 메시지 숨기기")
    .action(async (files: string[], opts) => {
      const { ALL_REDACT_RULES, DEFAULT_REDACT_RULES, redactText } = await import("../redact.js")
      const { redactDocument } = await import("../redact-doc.js")
      const rootOpts = program.opts()
      const output: string | undefined = opts.output ?? rootOpts.output
      // 루트 명령도 -d/--out-dir 를 정의해 먼저 삼킨다 — -o 와 같은 방식으로 양쪽을 본다
      const outDir: string | undefined = opts.outDir ?? rootOpts.outDir
      const silent: boolean = opts.silent ?? rootOpts.silent
      const KNOWN_RULES = new Set<string>(ALL_REDACT_RULES)
      const rules = opts.rules !== undefined
        ? String(opts.rules).split(",").map((r: string) => r.trim()).filter(Boolean)
        : [...DEFAULT_REDACT_RULES]
      // --model 의 값은 생략할 수 있어 "redact --model a.hwpx b.hwpx" 면 첫 파일이 값으로 들어온다. 있는 파일이면 파일로 돌려놓는다
      if (typeof opts.model === "string" && opts.model !== "int8" && opts.model !== "q4" && existsSync(opts.model)) {
        files.unshift(opts.model)
        opts.model = true
      }
      files = expandWildcards(files)
      const modelVariant = opts.model === undefined ? undefined : opts.model === true ? "int8" : String(opts.model)
      if (modelVariant && modelVariant !== "int8" && modelVariant !== "q4") {
        process.stderr.write(`[kordoc] 알 수 없는 모델: ${modelVariant} (허용: int8, q4)\n`)
        process.exit(1)
      }
      if (modelVariant) for (const r of ["name", "address"]) if (!rules.includes(r)) rules.push(r)
      // 빈 규칙("," 나 빈 변수)은 아무것도 찾지 않는데 "0건"·exit 0 으로 끝났다 (MCP rules: [] 와 같은 거절)
      if (rules.length === 0) {
        process.stderr.write(`[kordoc] --rules ${JSON.stringify(opts.rules)} 에 규칙이 없어 찾을 개인정보가 없습니다. 기본 규칙으로 찾으려면 --rules 를 빼고, 골라 쓰려면 하나 이상 주세요 (허용: ${[...KNOWN_RULES].join(", ")})\n`)
        process.exit(1)
      }
      const badRule = rules.find((r: string) => !KNOWN_RULES.has(r))
      if (badRule) {
        process.stderr.write(`[kordoc] 알 수 없는 룰: ${badRule} (허용: ${[...KNOWN_RULES].join(", ")})\n`)
        process.exit(1)
      }
      const maskChar: string = opts.maskChar ?? "●"
      const keepList: string[] = opts.keep ?? []
      // 라이브러리 규칙으로 보고 옵션 이름을 적어 거절한다(MCP mask_char 와 같은 안내). 종전엔 "문서 처리 중 오류가 발생했습니다" 로만 끝났다
      try { redactText("", { maskChar }) } catch {
        process.stderr.write(`[kordoc] --mask-char ${JSON.stringify(maskChar)} 는 쓸 수 없습니다. 가린 자리가 다시 번호·전자우편으로 읽히지 않게 영숫자·공백·구분 기호(| \\ < > & " ' . _ - @ + : / , ;)가 아닌 보이는 1글자를 주세요(기본 ●, 예: ■ ○ *)\n`)
        process.exit(1)
      }
      if (output && files.length > 1) {
        process.stderr.write(`[kordoc] ⚠️ -o/--output 은 단일 파일 전용이라 무시됩니다 — 다중 파일은 -d/--out-dir 를 사용하세요\n`)
      }
      // 파일 이름에도 PII 가 있을 수 있다 — 결과 파일 이름·메시지·JSON 에는 가린 이름을 쓴다
      // (디렉토리 이름은 그대로). 윈도가 파일 이름에 못 쓰는 마스크 문자(* ?)는 ●로
      const nameMask = /[*?]/.test(maskChar) ? "●" : maskChar
      const maskName = (name: string): string => {
        // 파일 이름은 _ 로 낱말을 잇는다("민원_010-2345-6789") — 탐지만 공백으로 보고 같은 자리를 가린다
        const probe = name.replace(/_/g, " ")
        const out = [...name]
        for (const h of redactText(probe, { rules: rules as never, maskChar: nameMask, ...(keepList.length ? { keep: keepList } : {}) }).hits) {
          for (let k = 0; k < h.length; k++) if (h.masked[k] !== probe[h.index + k]) out[h.index + k] = nameMask
        }
        return out.join("")
      }
      const shown = (p: string): string => resolve(dirname(p), maskName(basename(p)))
      const inputs = files.map((f) => resolve(f))
      const sameFile = (a: string, b: string): boolean => {
        if (a === b) return true
        try {
          const sa = statSync(a), sb = statSync(b)
          return sa.ino === sb.ino && sa.dev === sb.dev // 대소문자 무시 파일시스템·하드링크
        } catch { return false }
      }
      const written = new Set<string>()
      /** 기본 출력 경로 — 입력 파일·이번 실행의 다른 출력과 겹치면 -2, -3 … 을 붙인다 */
      const defaultOut = (absPath: string, ext: string): string => {
        const stem = maskName(basename(absPath)).replace(/\.[^.]+$/, "")
        const dir = resolve(outDir ?? dirname(absPath))
        for (let n = 1; ; n++) {
          const p = resolve(dir, `${stem}${n > 1 ? `-${n}` : ""}.redacted${ext}`)
          if (!written.has(p) && !inputs.some((i) => sameFile(i, p))) return p
        }
      }
      const MAX_LINES = 200
      const jsonReports: unknown[] = []
      /** 여러 파일이면 실패한 파일도 --json 배열에 남긴다: 종전엔 말없이 빠져, 가려지지 않은 파일이 있는 줄 표준 출력만으로는 몰랐다. 한 파일 실패는 종전처럼 null */
      const reportFailure = (absPath: string, error: string, code: string) => {
        process.exitCode = 1
        if (files.length > 1) jsonReports.push({ file: shown(absPath), rules, hits: [], fileHits: [], residual: [], unscanned: [], warnings: [], output: null, error, code })
      }
      for (const absPath of inputs) {
        const fileName = maskName(basename(absPath))
        if (output && files.length === 1 && !opts.dryRun && sameFile(absPath, resolve(output))) {
          process.stderr.write(`[kordoc] ERROR: ${fileName} — 출력 경로가 입력 파일과 같습니다. 원본을 덮어쓰지 않습니다 — 다른 -o 경로를 지정하세요\n`)
          process.exitCode = 1
          continue
        }
        try {
          const buffer = await readInputFile(absPath)
          const r = await redactDocument(toArrayBuffer(buffer), {
            rules: rules as never, maskChar, filePath: absPath, dryRun: opts.dryRun,
            model: modelVariant ? { variant: modelVariant as "int8" | "q4" } : undefined,
            ...(keepList.length ? { keep: keepList } : {}),
          })
          // 결과 형식은 정해져 있다: HWPX/HWP 는 원본 형식, 그 외는 마크다운 (MCP redact_document·patch -o 와 같은 검사). 종전엔 "-o 공문.pdf" 에
          // 마크다운 글을, "-o 공문.hwp" 에 HWPX 를 써서 열리지 않는 파일을 만들고 exit 0 이었다
          if (output && files.length === 1 && !opts.dryRun) {
            const allowed = r.format === "hwp" ? [".hwp"] : r.format === "hwpx" ? [".hwpx"] : [".md", ".markdown", ".txt"]
            if (!allowed.includes(extname(output).toLowerCase())) {
              process.stderr.write(`[kordoc] ERROR: ${fileName}: -o 확장자(${extname(output) || "없음"})가 결과 형식과 다릅니다. ${r.data ? "결과는 원본 형식으로 나오니" : `${r.format} 는 가린 마크다운으로 나오니`} ${allowed.join("·")} 로 저장하세요\n`)
              process.exitCode = 1
              continue
            }
          }
          // 리포트 기준: HWPX/HWP 는 파일 안 위치(본문·머리말·미리보기 …), 그 외 포맷은 본문 마크다운
          const listed = r.fileHits.length > 0
            ? r.fileHits.map((h) => ({ rule: h.rule, masked: h.masked, at: `${h.where} @ ${h.part}` }))
            : r.markdownHits.map((h) => ({ rule: h.rule, masked: h.masked, at: "" }))
          const byRule = new Map<string, number>()
          for (const h of listed) byRule.set(h.rule, (byRule.get(h.rule) ?? 0) + 1)
          const ruleSummary = [...byRule.entries()].map(([k, v]) => `${k} ${v}건`).join(", ") || "0건"
          const failed = r.residual.length > 0 || r.unscanned.length > 0

          let outPath: string | null = null
          let note = ""
          // HWPX/HWP 는 결과 바이트가 원본과 다르면 저장 (탐지 0건이어도 미할당 영역을 비웠으면 저장),
          // 그 외 포맷은 본문에서 찾은 게 있을 때 마스킹된 마크다운을 저장
          const save = r.data ? r.changed : r.markdownHits.length > 0
          if (!opts.dryRun && save) {
            const ext = r.data ? (r.format === "hwp" ? ".hwp" : ".hwpx") : ".md"
            outPath = output && files.length === 1 ? resolve(output) : defaultOut(absPath, ext)
            mkdirSync(dirname(outPath), { recursive: true })
            if (r.data) writeResult(outPath, r.data)
            else {
              writeResult(outPath, r.markdown)
              note = ` (${r.format} 원본은 수정하지 않음 — 마스킹된 마크다운만 출력)`
            }
            written.add(outPath)
          } else if (!opts.dryRun && r.data && listed.length > 0) {
            note = " (❌ 파일에서 가린 곳이 없어 출력하지 않음)"
          }
          if (failed && process.exitCode !== 1) process.exitCode = 2 // 실패(1)가 우선
          if (opts.json) {
            jsonReports.push({
              file: shown(absPath), format: r.format, rules, hits: r.markdownHits, fileHits: r.fileHits,
              residual: r.residual, unscanned: r.unscanned, warnings: r.warnings, output: outPath,
              ...(r.kept !== undefined ? { kept: r.kept } : {}),
            })
          }
          if (!silent) {
            process.stderr.write(`[kordoc] ${fileName}: ${ruleSummary}${r.kept ? ` (남긴 곳 ${r.kept}건)` : ""}${outPath ? ` → ${outPath}` : opts.dryRun ? " (dry-run)" : ""}${note}\n`)
            // 같은 값·같은 위치는 한 줄로 (미리보기·메타데이터에 같은 번호가 반복되는 경우), 너무 길면 자른다
            const grouped = new Map<string, number>()
            for (const h of listed) {
              const key = `  - [${h.rule}] ${h.masked}${h.at ? ` (${h.at})` : ""}`
              grouped.set(key, (grouped.get(key) ?? 0) + 1)
            }
            const lines = [...grouped].map(([line, n]) => `${line}${n > 1 ? ` ×${n}` : ""}`)
            for (const line of lines.slice(0, MAX_LINES)) process.stderr.write(`${line}\n`)
            if (lines.length > MAX_LINES) process.stderr.write(`  … 외 ${lines.length - MAX_LINES}줄 (전체는 --json)\n`)
            if (r.residual.length > 0) {
              process.stderr.write(`[kordoc] ❌ 마스킹 후 재검사에서 PII ${r.residual.length}건이 남아 있습니다 — 출력 파일을 공개하지 말고 수동 확인하세요:\n`)
              for (const h of r.residual.slice(0, MAX_LINES)) process.stderr.write(`  - [${h.rule}] ${h.masked} (${h.where} @ ${h.part})\n`)
              if (r.residual.length > MAX_LINES) process.stderr.write(`  … 외 ${r.residual.length - MAX_LINES}건 (전체는 --json)\n`)
            }
            if (r.unscanned.length > 0) {
              process.stderr.write(`[kordoc] ❌ 글자를 검사하지 못한 곳이 있습니다 — 출력 파일을 공개하지 말고 수동 확인하세요: ${r.unscanned.join(", ")}\n`)
            }
            for (const w of r.warnings) process.stderr.write(`[kordoc] ⚠️ ${w}\n`)
          }
        } catch (err) {
          process.stderr.write(`[kordoc] ERROR: ${fileName} — ${sanitizeError(err)}\n`)
          reportFailure(absPath, sanitizeError(err), classifyError(err))
        }
      }
      if (opts.json) process.stdout.write(JSON.stringify(files.length === 1 ? jsonReports[0] ?? null : jsonReports, null, 2) + "\n")
    })
}
