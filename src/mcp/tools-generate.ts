/** kordoc MCP 도구 — 생성 — extract_profile·generate_document */

import { z } from "zod"
import { mkdir, stat } from "fs/promises"
import { dirname } from "path"
import { markdownToHwpx, hwpxToHwp, buildAgencyPack, loadAgencyPack, packTemplate, resolvePackKind, packRoleWarnings, packSummary, unknownFontWarnings, usesGaejosikMunche, PRESET_ALIAS, incompatibleGongmunWarnings, gongmunLintWarnings, muncheLintWarnings, slopLintWarnings, logicLintWarnings, usesLogicStructure, gongmunGate, formatGateFinding } from "../index.js"
import type { GongmunOptions } from "../index.js"
import { measurePdfLayout } from "../pdf/layout-measure.js"
import { applyMeasuredLayout } from "../hwpx/layout-options.js"
import { buildGongmunOptions, BODY_FONTS, H2_MARKERS, BULLET2_CHARS, TOTAL_ROWS, FONT_ROLE_KEYS, SIZE_KEYS, DOC_HEAD_KEYS, DOC_FOOT_KEYS, DOC_INFO_KEYS, NOTICE_HEAD_KEYS, PRESS_CONTACT_KEYS, BODY_PT_RANGE, LINE_SPACING_RANGE, SIZE_PT_RANGE, APPROVAL_MAX, LEVEL_STYLE_KEYS, templateConflictMessage } from "../hwpx/gongmun-surface.js"
import { assertWithinRoot } from "../shared/offline.js"
import { agencyNames, AGENCY_COMMON_NAME } from "../hwpx/agency.js"
import { packWriting } from "../hwpx/agency-pack.js"
import { builtinWritingGuide, builtinWritingNames } from "../hwpx/writing-builtin.js"
import { DOC_TYPES, writingGuide } from "../hwpx/writing-profile.js"
import { KordocError } from "../utils.js"
import { loadGenerationImages } from "../shared/generate-images.js"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { PROFILE_EXTENSIONS, MAX_FILE_SIZE, safePath, safeOutputPath, writeOutputFile, describeError, readValidatedFile, isSameFile, assertNotInput, SAME_AS_INPUT, withPasswordHints } from "./shared.js"
import { heavyTool } from "./limits.js"

/** generate_document 원고 상한: lint_document 글 상한과 같다(원고 하나 약 300쪽). 더 긴 원고는 나눠 만든다 */
const MAX_MARKDOWN_CHARS = 1_000_000
/** build_agency_pack 견본 크기 합 상한: 견본은 모두 메모리에 두고 다수결·교차 재현을 한다 */
const MAX_PACK_SAMPLE_BYTES = 256 * 1024 * 1024

export function registerGenerateTools(mcp: McpServer): void {
  const server = withPasswordHints(mcp)
  // ─── 도구: extract_profile ───────────────────────────

  server.tool(
    "extract_profile",
    "참조 HWPX 문서에서 표 서식 프로필(테두리·음영·열 너비·셀 글꼴)을 JSON으로 추출합니다. 추출한 프로필을 generate_document의 profile_path로 넘기면 원본 문서 없이 같은 표 서식을 재현합니다(표만 — 문서 전체 분위기를 따라 쓰려면 견본을 patch_document 로 고쳐 쓰는 편이 정확).",
    {
      hwpx_path: z.string().min(1).describe("서식을 추출할 참조 HWPX 파일의 절대 경로"),
      output_path: z.string().min(1).describe("프로필 JSON 출력 절대 경로 (.json 권장)"),
    },
    async ({ hwpx_path, output_path }, extra) => heavyTool(extra, async () => {
      try {
        const out = safeOutputPath(output_path, PROFILE_EXTENSIONS)
        const { buffer, resolved } = await readValidatedFile(hwpx_path)
        // 확장자가 달라도(.json) 입력의 하드 링크면 원본을 JSON 으로 덮는다
        if (await isSameFile(out, resolved)) return { content: [{ type: "text", text: SAME_AS_INPUT }], isError: true }
        const { hwpxToProfile } = await import("../index.js")
        const profile = await hwpxToProfile(buffer)
        await mkdir(dirname(out), { recursive: true })
        await writeOutputFile(out, JSON.stringify(profile, null, 2))
        return {
          content: [{ type: "text", text: `서식 프로필 추출 완료: 표 ${profile.tables.length}개 → ${out}\n(generate_document의 profile_path로 사용)` }],
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `오류: ${describeError(err)}` }],
          isError: true,
        }
      }
    })
  )

  server.tool(
    "generate_document",
    "마크다운을 HWPX 한글 문서로 생성합니다(kordoc 공문서 서식). \"보고서로/공문서로/개조식으로/계획서로 뽑아줘·만들어줘\" 요청이 이 도구입니다. ⚠ 사용자가 견본 HWPX/HWP 를 주며 \"이 서식대로·똑같이·이거처럼 써줘\"라고 하면 이 도구가 아니라 parse_document → 내용만 새로 쓴 마크다운 → patch_document(견본 서식·로고·결재란·표 그대로, 문단 추가·삭제 가능)입니다 — 견본과 표·항목 구조가 다른 새 문서를 부서 서식으로 짤 때만 이 도구의 template_path. 프리셋 매핑: 정부 표준 보고서(표지·목차·로마숫자 장헤더 자동)='개조식', 중앙부처 업무보고·국회 서면보고(재경부 실측: 장 띠·절 숫자칸·소제목 박스·① 항목 띠·연노랑 성과 요약박스·별첨 띠, □ 뒤 (키워드) 파랑)='업무보고', 지방자치단체 방침서·추진계획(서울시 시장방침 실측: 제목표·파랑 부제·요약박스·[Ⅰ] 장 상자·절 띠)='서울방침' — 보고서·계획서를 만들 때 정부(업무보고)형과 지방(서울방침)형 중 무엇으로 할지 불명확하면 사용자에게 물어보세요, 기안문·시행문·알림공문='기안문', 1페이지 요약보고서='보고서', 추진계획='계획서'. 표는 실측 정부 서식(헤더 음영+이중선·외곽 굵은선·내용 비례 열폭), 쪽번호·결재란·'끝.' 표시 지원. ⚠ 생성 전 확인 권장: 문서종류(보고서/기안문)·제목·기관명(org)·날짜·목차 여부가 불명확하면 사용자에게 물어보세요 — 엉뚱한 프리셋 선택이 가장 흔한 오생성 원인. 마크다운 규칙(v4.13 서울 실결재 실측 위계): #(h1)=문서 제목, ##(h2)=장(보고서 Ⅰ Ⅱ / 기안문·통지는 법정 1.), ###(h3)=□ 대항목(기안문 가., 개조식 `### 1. 제목`=번호 절 띠), 그 아래 리스트=ㅇ → - → ㆍ(기안문 가. → 1) → 가)), 본문에 □/ㅇ/-/1./가. 를 직접 써도 같은 위계로 정규화, ※시작·'출처:'·'자료:'=참고(13pt), 제목 직후 인용문(>)=요약박스(보고서·계획서·개조식·서울방침 — 개조식은 본문 첫 쪽 제목 상자 아래·첫 장 앞 — cover:false 면 맨 앞 # 하나가 첫 쪽 제목 상자, 그 밖의 자리 인용문은 ※ 참고 / 업무보고는 `> ▪ …`=연노랑 성과 요약박스, 자리 무관) — ★내용 구성(보고서·계획서): 왜(추진배경·근거·현황 및 문제점) → 무엇을(추진개요·개선방안·세부 추진계획) → 어떻게(추진일정·소요예산·기대효과·향후계획)를 장 이름으로 — '서론·본론·결론'이라고 쓰지 말 것, 배경은 사실(지시 일자·법령 시행일·건수)로 열고 문제점마다 방안을 한 짝씩, 기대효과는 문제점 지표의 목표치, '결론적으로·만족도 향상·급변하는' 같은 AI 상투구 금지, 모르는 수치는 ○○ 자리표시. 결재용이면 gate: true(미통과면 지적 목록만 돌려줌 — 고쳐 쓰고 다시 호출). ★보고서·개조식은 반드시 제목 직후 `> …하고자 함` 한 문장(쉼표 허용·부호 없음·3줄 이내 약 90~100자)로 보고 목적을 넣을 것(3줄 초과·두 문장 이상이면 경고, 보고서·계획서·서울방침은 없어도 경고), <right>텍스트</right>=우측정렬. □·제목은 한 줄에 자동 축소, 본문은 어절 단위 줄바꿈(낱말·날짜가 줄 끝에서 안 쪼개짐)·부호 뒤 탭 정렬(둘째 줄이 첫 줄 내용과 같은 위치), 마지막 줄이 짧은 고아 줄과 공백이 크게 벌어지는 줄은 자간 축소로 정리, 곧은따옴표는 ‘’“”로. 법령 코드 (282791)·KOSIS 표 ID DT_…·(법정동코드 …)·○○ MCP 조회 같은 내부 식별자·도구 언급은 자동 제거 — 출처는 기관·자료명만 쓸 것. (원본 서식 보존 제자리 수정은 patch_document, 서식 빈칸 채우기는 fill_form)",
    {
      markdown: z.string().min(1).max(MAX_MARKDOWN_CHARS, `마크다운이 ${MAX_MARKDOWN_CHARS.toLocaleString()}자를 넘습니다. 원고를 나눠 만드세요`).describe("HWPX로 변환할 마크다운 전문. 표는 GFM 문법 사용 (예: '| 이름 | 부서 |\\n| --- | --- |\\n| 홍길동 | 기획팀 |')"),
      output_path: z.string().min(1).describe("출력 파일의 절대 경로 — .hwpx, 또는 .hwp(HWP 5.0 바이너리로 저장. optional peer dep @rhwp/core 필요)"),
      profile_path: z.string().optional().describe("서식 프로필 JSON 경로 (extract_profile로 추출) — 참조 문서의 표 테두리·음영·열폭·셀 글꼴을 재현. 표 행·열 수와 첫 셀 텍스트가 일치하는 표에만 적용"),
      template_path: z.string().optional().describe("부서 서식 견본 HWPX 절대 경로 — 견본의 쪽 설정·글꼴·제목표·담당 줄(☎)·요약 상자(>)·□○-·※ 문단·데이터 표·참고N 띠 서식을 그대로 쓰고 내용만 markdown 으로 새로 짠다(견본 글은 남지 않음). 견본과 내용 구조가 달라도 된다 — 견본을 고쳐 쓰는(줄·칸 그대로) 일은 patch_document. preset·서식·쪽·image_dir·profile_path 와 함께 못 씀"),
      pack_path: z.string().optional().describe("기관팩(.kpack) 절대 경로: build_agency_pack 으로 만든 그 기관 서식 묶음. template_path 대신 팩의 견본으로 생성(규칙·제약은 template_path 와 같음). 원고는 agency_pack_info 의 작성 요령과 writing_guide 의 글쓰기 규칙(구성 순서·분량·끝맺음)대로 쓰고, 다 쓴 원고는 lint_document(pack_path)로 견본과 견줄 것"),
      pack_kind: z.string().optional().describe("기관팩 안 문서 종류 (기본: 종류가 하나면 그것, 여럿이면 report)"),
      layout_path: z.string().optional().describe("모양을 따라 할 보고서 PDF 절대 경로: 쪽 여백·줄간격·단계별(□ㅇ-※) 글꼴·크기·장 번호칸 색을 재서 preset 위에 적용(직접 준 옵션이 우선, 굵기는 프리셋 값). preset 과 함께"),
      // 값 집합·범위는 gongmun-surface SSOT에서 파생 (CLI와 드리프트 불가 — v4.0.4 영역1-1)
      preset: z.enum(Object.keys(PRESET_ALIAS) as [string, ...string[]]).optional()
        .describe("공문서 프리셋: 지정 시 한국 행정 공문서 표준 서식 적용. '개조식'=정부 표준 개조식 보고서(표지·목차·로마숫자 장 헤더 자동 + □○-※ 부호별 폰트), '업무보고'=중앙부처 업무보고(##=Ⅰ 장 띠, ###=파란 숫자칸 절, ####=남색 소제목 박스, #####=① 하늘색 항목 띠, > ▪…=연노랑 성과 요약박스, ## 별첨 …=별첨 띠, ❶⇒ 부호 보존, 함초롬바탕 15·각주 맑은 고딕 12), '서울방침'=서울시 방침서(# 제목 뒤 '- 부제 -' 줄=파랑 부제·☎ 줄=담당자 행·> =요약박스, ##=[Ⅰ] 장 상자, ###=파란 번호 절 띠, ####=❶ 과제 소제목, □ HY견고딕 17·ㅇ 한컴돋움 15 굵게·- 휴먼명조 14·▸ 13, 줄간격 200%), '광진구'=광진구 보고서(# 제목 뒤 날짜 줄 '2026\\. 10. 28.(수)'·☎ 담당 줄=머리 표 둘째 줄, > =바탕 없는 요지 상자, ##=Ⅰ 네모 칸 장 제목+밑줄, '⇒ …' 줄=결론 점선 상자, 본문의 > 인용=※ 참고 점선 회색 상자, 표 첫 칸에 '우리 구'·'광진' 이 든 줄=강조 바탕, □ HY견고딕 16·○ 신명 태명조 15·- 14, 두 글자 □ 제목은 '현    황'처럼 띄움. 글은 writing_guide(agency='광진구') 규칙대로), '보도자료'=머리박스+제목 25pt+□→ㅇ→*(각주) 체계. 미지정 시 범용 마크다운 변환(이때 font·org·toc·cover·approval 같은 공문서 서식 옵션을 주면 오류)"),
      font: z.enum(BODY_FONTS).optional().describe("본문 글꼴(공문서 모드): myeongjo=명조 계열(개조식·보고서·계획서는 실측 휴먼명조, 그 외 함초롬바탕), gothic=맑은 고딕"),
      body_pt: z.number().int().min(BODY_PT_RANGE.min).max(BODY_PT_RANGE.max).optional().describe("본문 글자 크기(pt, 공문서 모드). 기본: 기안문 12, 보고서·계획서·통지 15"),
      line_spacing: z.number().int().min(LINE_SPACING_RANGE.min).max(LINE_SPACING_RANGE.max).optional().describe("본문 줄간격(%, 공문서 모드). 기본: 프리셋별 실측값(기안문 160, 회의록 130 등)"),
      org: z.string().optional().describe("표지 기관명 (표지를 켜는 모든 프리셋에서 사용 가능). 미지정 시 표지에 기관명 생략"),
      date: z.string().optional().describe("표지 날짜 ('YYYY. M. D.' 표기 권장). 미지정 시 오늘 날짜"),
      toc: z.boolean().optional().describe("목차 페이지 생성 여부 — h2 목록을 Ⅰ Ⅱ Ⅲ 장으로 자동 구성. 전 프리셋 사용 가능(보도자료 제외). 미지정 시 개조식 프리셋만 켜짐"),
      cover: z.boolean().optional().describe("표지 페이지 생성 여부 — 첫 h1을 제목으로 파랑 장식 표지. 전 프리셋 사용 가능(보도자료 제외 — 머리박스 서식과 양립 불가). 미지정 시 개조식 프리셋만 켜짐 (org/date 지정 시 자동 켜짐)"),
      approval: z.array(z.string()).max(APPROVAL_MAX).optional().describe("결재란 직위 라벨 (최대 6개, 예: ['담당','팀장','과장']) — 문서 최상단 우측에 서명 공란 결재 표 생성"),
      page_numbers: z.boolean().optional().describe("쪽번호(하단 중앙 '- 1 -', 표지·목차 카운트 제외). 미지정 시 개조식·보고서·계획서 켜짐"),
      end_mark: z.boolean().optional().describe("본문 끝 '끝.' 표시 (행정업무규정). 미지정 시 기안문만 켜짐, 본문이 이미 '끝.'으로 끝나면 중복 생성 안 함"),
      body_title_box: z.boolean().optional().describe("본문 첫 페이지 제목 반복 박스 (개조식 실측 관행). 미지정 시 개조식+표지 조합에서 켜짐"),
      chapter_fit: z.boolean().optional().describe("개조식 장 헤더 제목 칸을 글자 폭에 맞춤. 미지정 시 제목 칸이 본문 폭까지"),
      h2_marker: z.enum(H2_MARKERS).optional().describe("h2 장 제목 표기: band=로마자 채움 칸+제목 띠 표(보고서·계획서 기본), roman='Ⅰ. 제목' 텍스트, number='1. 제목'(통지 기본), box=장 없이 □ 대항목으로, none=번호 없음. 기안문 본문의 h2는 항상 법정 '1.' 항목"),
      band_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional().describe("띠 제목 번호칸 채움색 #RRGGBB (기본 #003366 실측 최다. 교육청형 밝은 띠는 #DFE6F7 + band_text_color #000000)"),
      band_text_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional().describe("띠 제목 번호 글자색 #RRGGBB (기본 #FFFFFF)"),
      summary_fill: z.string().optional().describe("요약 박스 바탕: \"#RRGGBB\" 또는 \"none\"(바탕 없음). 광진구 프리셋은 기본 none"),
      summary: z.string().optional().describe("요약 박스(보고서·계획서·개조식·서울방침) — 제목표(개조식은 본문 첫 쪽 제목 상자) 아래 #DFE6F7 음영 상자(서울 실결재 관행). 마크다운 제목 직후 인용문(> …)으로도 지정 가능"),
      doc_info: z.object(Object.fromEntries(DOC_INFO_KEYS.map(k => [k, z.string().optional()]))).optional().describe("보고서 표지 문서정보표 — docNum=문서번호/date=결재일자/disclosure=공개여부/policyNo=방침번호 (cover=true와 함께)"),
      checklist: z.union([z.boolean(), z.object({ na: z.array(z.number().int()).optional(), notes: z.record(z.string(), z.string()).optional() })]).optional()
        .describe("서울 사전 검토항목 점검표(표지 다음 쪽, 보고서·계획서·서울방침) — true=표시 없는 빈 서식, {na:[6,7,…]}=적은 문항(1~14)은 해당없음·나머지 검토완료, notes={\"7\":\"교육\"}=비고"),
      dept: z.string().optional().describe("표지 부서명 — 기관명 아래 '(스마트도시과)' (cover와 함께)"),
      cover_label: z.string().optional().describe("표지 우상단 취급 표시 — '대외주의'·'비공개' 빨간 테두리 박스 (업무보고 프리셋 실측, cover와 함께)"),
      fonts: z.object(Object.fromEntries(FONT_ROLE_KEYS.map(k => [k, z.string().optional()])))
        .optional().describe("요소별 글꼴 오버라이드(공문서 모드) — body=본문(○·-)/heading=제목 계열(□·장헤더·표지·목차)/ref=※ 참고/table=표 셀. 개조식·보고서·계획서는 네 역할 전부, 그 외 프리셋은 body만 적용"),
      sizes: z.object(Object.fromEntries(SIZE_KEYS.map(k => [k, z.number().min(SIZE_PT_RANGE.min).max(SIZE_PT_RANGE.max).optional()])))
        .optional().describe("개조식 요소별 글자 크기(pt) 오버라이드 — dae=□/cham=※/chapter=장헤더/coverTitle·coverSub=표지/tocLabel·tocRoman·tocItem=목차/table=표 셀/bodyTitle=본문 첫 페이지 제목 반복 박스. 미지정 요소는 body_pt 비례 기본값"),
      levels: z.record(z.string().regex(/^[0-7]$/), z.object(Object.fromEntries(LEVEL_STYLE_KEYS.map(k => [k, k === "pt" ? z.number().min(SIZE_PT_RANGE.min).max(SIZE_PT_RANGE.max).optional() : k === "bold" ? z.boolean().optional() : z.string().optional()]))))
        .optional().describe("항목부호 단계별 위계 타이포(공문서 모드, v4.12.3) — {\"0\":{font:\"HY견고딕\",pt:17,bold:true},\"1\":{font:\"한컴돋움\",bold:true}} 꼴(depth 0~7). 실측: 전자결재 기안문 □/ㅇ/- 계열은 □=HY견고딕 +2~3pt 굵게·ㅇ=한컴돋움 굵게·-=휴먼명조 본문. 법정 8단계(1. 가.)는 본문 동일이 관행이라 기본 미적용"),
      bullet2: z.enum(BULLET2_CHARS).optional().describe("2단계 항목부호 — 'ㅇ'(이응, 전자결재 기안문·공고문 실측 지배) / '○'(원, 보고서 양식) / '◦'·'❍'(일부 중앙부처). 미지정 시 통지·보도자료 ㅇ, 그 외 ○"),
      agency: z.enum([AGENCY_COMMON_NAME, ...agencyNames()] as [string, ...string[]]).optional().describe("기관 서식 — 중앙행정기관 이름 또는 '공통'(기관 간 최빈값). 정책브리핑 보도자료 2,670건 실측으로 그 기관의 □·ㅇ·- 글꼴·크기, 2단계 부호, 표 머리, 기관 색을 기본값으로 깐다(명시 옵션이 우선). 보고서·계획서·업무보고·개조식·보도자료 전용"),
      total_row: z.enum(TOTAL_ROWS).optional().describe("표 합계·총계·계 행 위치: top=머리행 바로 아래(기본, 공문 실무 관행) | bottom=맨 아래 | keep=원고 그대로. GFM 표에만 적용"),
      suppress_single: z.boolean().optional().describe("단일 형제 항목 부호 생략(편람 규정, 법정 번호 standard 전용 — 불릿 체계인 보고서·계획서·개조식·보도자료엔 무효). 기본 false — 하나뿐인 항목에도 부호(1. 가.)를 부여 (부호 없는 계단 들여쓰기가 실무 눈에 어색)"),
      doc_head: z.object(Object.fromEntries(DOC_HEAD_KEYS.map(k => [k, z.string().optional()])))
        .optional().describe("기안문 두문표(별지 제1호서식·서울 실결재 6행 표) — org=행정기관명(굴림 20pt bold 자간띄움)/slogan=원훈(상단 10pt)/to=수신('내부결재'면 발신명의 생략)/via=경유/title=제목(미지정 시 첫 h1). 기안문 프리셋 전용"),
      doc_foot: z.object(Object.fromEntries(DOC_FOOT_KEYS.map(k => [k, z.string().optional()])))
        .optional().describe("기안문 결문표 — sender=발신명의(18pt bold 중앙)/drafter·reviewer·approver='직위 성명' 결재선/cooperator=협조자/recipients=수신자 목록/docNum=시행 '과-번호 (날짜)'/receive=접수/zip·address·site/phone·fax·email/disclosure=공개구분. 기안문 프리셋 전용"),
      report_info: z.string().optional().describe("보고서: 제목표 아래 담당자 행 '(2026. 9. 6., 스마트도시과 홍길동, ☎450-1234)' / 기안문: 우상단 12pt 보고정보 행"),
      notice_head: z.object(Object.fromEntries(NOTICE_HEAD_KEYS.map(k => [k, z.string().optional()])))
        .optional().describe("공고문 두문·결문 — no=공고번호(본문 위 bold)/date=날짜(본문 아래 우측)/sender=발신명의(우측 bold). 통지 프리셋 전용"),
      press: z.object({
        release: z.string().optional(), distribute: z.string().optional(),
        sub: z.array(z.string()).optional(),
        contact: z.object({
          ...Object.fromEntries(PRESS_CONTACT_KEYS.map(k => [k, z.string().optional()])),
          people: z.array(z.object({ role: z.string().optional(), title: z.string().optional(), name: z.string().optional(), phone: z.string().optional() })).optional(),
        }).optional(),
      }).optional().describe("보도자료 옵션 — release=보도시점/distribute=배포일(머리박스)/sub=부제 배열('- … -')/contact=담당 표: dept=담당 부서, people=[{role:'책임자',title:'과장',name:'이○○',phone:'044-000-0000'},{role:'담당자',…}] 사람마다 한 행(실물 보도자료 꼴). people 없으면 manager·phone 한 행"),
      paper: z.enum(["A4", "A3", "B4", "B5", "Letter"]).optional().describe("용지 크기 (v4.5.0). 기본 A4"),
      landscape: z.boolean().optional().describe("용지 가로 방향 (v4.5.0). 기본 세로"),
      columns: z.number().int().min(1).max(8).optional().describe("다단 개수 (v4.5.0). 기본 1단"),
      column_gap_mm: z.number().min(0).max(100).optional().describe("단 사이 간격 mm (다단일 때). 기본 8 — 시험지 2단은 3"),
      column_line: z.boolean().optional().describe("단 구분선 (다단일 때) — 시험지처럼 가는 검은 실선"),
      header: z.string().optional().describe("머리말 텍스트 — 모든 쪽 상단, 인라인 마크다운 허용 (v4.5.0)"),
      footer: z.string().optional().describe("꼬리말 텍스트 — 모든 쪽 하단 (v4.5.0)"),
      image_dir: z.string().optional().describe("마크다운 이미지 참조(![](x.png))를 이 디렉토리에서 읽어 실데이터 임베드 (v4.5.0, PNG/JPEG/GIF/BMP). 미지정 시 참조만 placeholder로 보존"),
      inline_math: z.boolean().optional().describe("본문·표 셀의 인라인 수식 $…$ 를 한글 수식 개체로 생성 (블록 $$…$$ 는 늘 수식). 미지정 시 글자 그대로 — 가격 표기 같은 일반 $ 오인 방지. 켜도 짝이 맞는 $…$ 만(공백으로 시작·끝나거나 \\$ 이스케이프면 제외)"),
      gate: z.boolean().optional().describe("공문서 게이트 — 표기법·문체 error 와 윤문(생성형 AI 문체)·구성(왜→무엇→어떻게, 문제점↔방안 짝, 배경 사실·기대효과 목표치) 지적이 하나라도 있으면 파일을 만들지 않고 지적 목록을 돌려준다. 결재용 원고는 켜고, 지적을 고쳐 쓴 뒤 다시 호출"),
    },
    async ({ markdown, output_path, profile_path, template_path, pack_path, pack_kind, layout_path, preset, font, body_pt, line_spacing, org, date, toc, cover, approval, page_numbers, end_mark, body_title_box, chapter_fit, h2_marker, band_color, band_text_color, summary, summary_fill, doc_info, checklist, dept, cover_label, fonts, sizes, levels, bullet2, agency, suppress_single, total_row, doc_head, doc_foot, report_info, notice_head, press, paper, landscape, columns, column_gap_mm, column_line, header, footer, image_dir, inline_math, gate }, extra) => heavyTool(extra, async (signal) => {
      try {
        // 부서 서식 견본 — 서식은 견본이 정한다. 함께 준 서식 옵션은 조용히 버리지 않고 오류
        if (template_path && pack_path) return { content: [{ type: "text", text: "오류: template_path 와 pack_path 는 함께 쓸 수 없습니다 — 하나만 주세요" }], isError: true }
        if (template_path || pack_path) {
          const given: Record<string, unknown> = { profile_path, layout_path, preset, font, body_pt, line_spacing, org, date, toc, cover, approval, page_numbers, end_mark, body_title_box, chapter_fit, h2_marker, band_color, band_text_color, summary, summary_fill, doc_info, checklist, dept, cover_label, fonts, sizes, levels, bullet2, agency, suppress_single, doc_head, doc_foot, report_info, notice_head, press, paper, landscape, columns, column_gap_mm, column_line, header, footer, image_dir, inline_math }
          const clash = Object.keys(given).filter((k) => given[k] !== undefined)
          if (clash.length) return { content: [{ type: "text", text: `오류: ${templateConflictMessage(clash)}` }], isError: true }
          const out = safeOutputPath(output_path, new Set([".hwpx", ".hwp"]))
          if (gate) {
            const g = gongmunGate(markdown, {})
            if (!g.pass) {
              return {
                content: [{ type: "text", text: `게이트 미통과 — ${g.blocking.length}건을 고쳐 쓰고 다시 호출하세요 (파일 미생성)\n${g.blocking.map((f) => `- ${formatGateFinding(f)}`).join("\n")}` }],
                isError: true,
              }
            }
          }
          const { buffer: src, resolved: tplPath } = await readValidatedFile((template_path ?? pack_path)!, undefined, new Set([pack_path ? ".kpack" : ".hwpx"]))
          const pack = pack_path ? await loadAgencyPack(src) : null
          const kind = pack ? resolvePackKind(pack, pack_kind) : null
          const tpl = pack ? packTemplate(pack, kind!) : src
          if (await isSameFile(out, tplPath)) {
            return { content: [{ type: "text", text: "output_path가 견본(template_path)과 같습니다. 견본을 덮어쓰지 않습니다. 다른 경로를 지정하세요." }], isError: true }
          }
          const warnings: string[] = pack ? packRoleWarnings(pack.manifest.kinds[kind!], markdown) : []
          const buf = await markdownToHwpx(markdown, { template: tpl, warnings, ...(total_row ? { totalRow: total_row } : {}) })
          const asHwp = /\.hwp$/i.test(out)
          // HWP 변환(동기 wasm)은 worker 스레드에서: 서버 이벤트 루프를 막지 않고 도구 시간 상한·취소에 스레드를 끝낸다
          const bytes = asHwp ? await hwpxToHwp(buf, { warnings, worker: true, signal }) : new Uint8Array(buf)
          await mkdir(dirname(out), { recursive: true })
          await writeOutputFile(out, Buffer.from(bytes))
          const warns = [...gongmunLintWarnings(markdown, 5), ...muncheLintWarnings(markdown, 5), ...slopLintWarnings(markdown, 5), ...warnings]
          return {
            content: [{ type: "text", text: `✓ ${asHwp ? "HWP" : "HWPX"} 생성 (${pack_path ? "기관팩" : "견본"} 서식) → ${out}\n크기: ${(bytes.byteLength / 1024).toFixed(1)}KB${warns.length ? `\n⚠ ${warns.join("\n⚠ ")}` : ""}` }],
          }
        }

        if (layout_path !== undefined && !preset) {
          return { content: [{ type: "text", text: "오류: layout_path 는 preset 과 함께 지정해야 합니다" }], isError: true }
        }
        // 공문서 옵션은 preset 이 있을 때만 쓰인다. 종전엔 preset 없이 준 값을 말없이 버리고 범용으로 성공했다(layout_path·template_path 처럼 오류)
        if (!preset) {
          const gongmunOnly: Record<string, unknown> = { font, body_pt, line_spacing, org, date, toc, cover, approval, page_numbers, end_mark, body_title_box, chapter_fit, h2_marker, band_color, band_text_color, summary, summary_fill, doc_info, checklist, dept, cover_label, fonts, sizes, levels, bullet2, agency, suppress_single, total_row, doc_head, doc_foot, report_info, notice_head, press }
          const ignored = Object.keys(gongmunOnly).filter((k) => gongmunOnly[k] !== undefined)
          if (ignored.length) {
            return { content: [{ type: "text", text: `오류: ${ignored.join(", ")} 은(는) 공문서 서식 옵션이라 preset 과 함께 써야 합니다. preset 을 주거나(예: "보고서"·"기안문") 이 옵션을 빼고 범용으로 생성하세요` }], isError: true }
          }
        }

        // 조립은 gongmun-surface SSOT(buildGongmunOptions) — CLI와 의미론 공유 (v4.0.4)
        let gongmun: GongmunOptions | undefined
        if (preset) {
          gongmun = buildGongmunOptions({
            preset: PRESET_ALIAS[preset], font, bodyPt: body_pt, lineSpacing: line_spacing,
            org, date, cover, toc, approval,
            pageNumbers: page_numbers, endMark: end_mark, bodyTitleBox: body_title_box, chapterFit: chapter_fit,
            h2Marker: h2_marker, bandColor: band_color, bandTextColor: band_text_color, fonts, sizes, levels, bullet2, suppressSingle: suppress_single, totalRow: total_row,
            docHead: doc_head, docFoot: doc_foot, reportInfo: report_info,
            noticeHead: notice_head, press, summary, summaryFill: summary_fill, docInfo: doc_info, dept, coverLabel: cover_label, agency,
            checklist: checklist && typeof checklist === "object" ? { na: checklist.na, notes: checklist.notes && Object.fromEntries(Object.entries(checklist.notes).map(([k, v]) => [Number(k), v])) } : checklist,
          })
        }
        // 읽은 입력 파일(모양 PDF·서식 프로필·그림): 출력이 그 하드 링크면 덮지 않는다
        const inputs: string[] = []
        // 보고서 PDF 에서 잰 모양 — 직접 준 옵션이 비운 자리만 채운다 (CLI --layout 과 같은 측정)
        const layoutNotes: string[] = []
        if (layout_path && gongmun) {
          // 크기를 재고 읽는다(520MB PDF 를 그대로 읽어 메모리가 1GB 올랐다)
          const layout = await readValidatedFile(layout_path, MAX_FILE_SIZE, new Set([".pdf"]))
          inputs.push(layout.resolved)
          const measured = applyMeasuredLayout(gongmun, await measurePdfLayout(Buffer.from(layout.buffer)))
          gongmun = measured.gongmun
          layoutNotes.push(`PDF 모양 적용: ${measured.applied.join(" · ") || "없음"}`, ...measured.warnings)
        }
        // 서식 프로필 (이슈 #41) — 경로 검증(realpath + .json) 후 경계 zod 검증 (CLI --profile과 공유 스키마)
        let profile: import("../hwpx/gen-profile.js").FormatProfile | undefined
        if (profile_path) {
          const { parseFormatProfileJson } = await import("../hwpx/profile-io.js")
          // 서식 프로필은 작은 JSON 이다: fields_file 과 같은 10MB 상한
          const file = await readValidatedFile(profile_path, 10 * 1024 * 1024, PROFILE_EXTENSIONS)
          inputs.push(file.resolved)
          profile = parseFormatProfileJson(Buffer.from(file.buffer).toString("utf-8"))
        }
        const out = safeOutputPath(output_path, new Set([".hwpx", ".hwp"]))
        if (gate) {
          const g = gongmunGate(markdown, { preset: gongmun?.preset })
          if (!g.pass) {
            return {
              content: [{ type: "text", text: `게이트 미통과 — ${g.blocking.length}건을 고쳐 쓰고 다시 호출하세요 (파일 미생성)\n${g.blocking.map((f) => `- ${formatGateFinding(f)}`).join("\n")}` }],
              isError: true,
            }
          }
        }
        // 페이지 옵션 (v4.5.0)
        const page = paper || landscape || columns || column_gap_mm !== undefined || column_line || header || footer
          ? {
            ...(paper ? { size: paper } : {}),
            ...(landscape ? { orientation: "landscape" as const } : {}),
            ...(columns ? { columns } : {}),
            ...(column_gap_mm !== undefined ? { columnGapMm: column_gap_mm } : {}),
            ...(column_line ? { columnLine: true } : {}),
            ...(header ? { header } : {}),
            ...(footer ? { footer } : {}),
          }
          : undefined
        const genWarnings: string[] = [...layoutNotes]
        let images: Record<string, Uint8Array> | undefined
        if (image_dir) {
          const loaded = await loadGenerationImages(markdown, image_dir, (p) => { assertWithinRoot(p); inputs.push(p) })
          images = loaded.images
          genWarnings.push(...loaded.warnings)
        }
        const buf = await markdownToHwpx(markdown, gongmun || profile || page || images || inline_math
          ? {
            ...(gongmun ? { gongmun } : {}), ...(profile ? { profile } : {}),
            ...(page ? { page } : {}), ...(images ? { images } : {}),
            ...(inline_math ? { inlineMath: true } : {}),
            warnings: genWarnings,
          }
          : undefined)
        const asHwp = /\.hwp$/i.test(out)
        const bytes = asHwp ? await hwpxToHwp(buf, { warnings: genWarnings, worker: true, signal }) : new Uint8Array(buf)
        await assertNotInput([out], inputs)
        await mkdir(dirname(out), { recursive: true })
        await writeOutputFile(out, Buffer.from(bytes))

        const mode = gongmun ? `공문서:${gongmun.preset}` : "범용"
        const tableCount = (markdown.match(/^\s*\|.*\|\s*$/gm) || []).length > 0
          ? `, 표 포함` : ""
        // 폰트 오버라이드 오타·미설치 경고 (A2) — 생성은 진행, 경고만 병기.
        // 프리셋 비호환 옵션(조용한 폐기)·편람 표기법 검수도 같은 채널로 병기
        const fontWarns = gongmun?.fonts ? unknownFontWarnings(gongmun.fonts) : []
        if (gongmun) fontWarns.push(...incompatibleGongmunWarnings(gongmun))
        if (gongmun) fontWarns.push(...gongmunLintWarnings(markdown, 5, { refEnDash: gongmun.preset === "gwangjin" }))
        // 개조식 문체 검수 — 보고서·계획서·개조식 프리셋만 (기안문 경어체 등에는 미적용)
        if (gongmun && usesGaejosikMunche(gongmun.preset)) fontWarns.push(...muncheLintWarnings(markdown, 5))
        // 윤문(AI 문체)·구성(논리 구조) — 구성은 보고서·계획서 계열만
        if (gongmun) fontWarns.push(...slopLintWarnings(markdown, 5))
        if (gongmun && usesLogicStructure(gongmun.preset)) fontWarns.push(...logicLintWarnings(markdown, 5))
        fontWarns.push(...genWarnings)
        const warnText = fontWarns.length ? `\n⚠ ${fontWarns.join("\n⚠ ")}` : ""
        return {
          content: [{ type: "text", text: `✓ ${asHwp ? "HWP" : "HWPX"} 생성 (${mode}${tableCount}) → ${out}\n크기: ${(bytes.byteLength / 1024).toFixed(1)}KB${warnText}` }],
        }
      } catch (err) {
        return {
          content: [{ type: "text", text: `오류: ${describeError(err)}` }],
          isError: true,
        }
      }
    })
  )

  // ─── 도구: build_agency_pack · agency_pack_info ───────────

  server.tool(
    "build_agency_pack",
    "기관팩 만들기 — 사용자의 기관 문서(HWPX) 몇 건으로 그 기관 서식 묶음(.kpack)을 만든다. kordoc 에 없는 기관(지자체·공공기관) 서식으로 계속 문서를 써야 할 때 쓴다. 같은 종류 문서(보고서끼리, 보도자료끼리)를 kind 하나로 묶어 2건 이상 주면 역할(□·ㅇ·-·제목표·요약 상자 …)별 다수결 서식에 가장 맞는 견본을 대표로 고른다. 원문 글·작성자 정보·결재선 이름·전화는 비우고 서식·틀·로고만 담는다. 결과로 요약과 작성 요령(guide)을 돌려준다 — 이후 generate_document(pack_path) 원고는 그 요령대로 쓴다. 결과에 '다른 서식으로 보이는 견본'·'남은 글' 경고가 있으면 사용자에게 알릴 것",
    {
      sample_paths: z.array(z.string()).min(1).max(50).describe("견본 HWPX 절대 경로 목록 — 같은 종류 문서. HWP 는 한글에서 .hwpx 로 저장해 달라고 할 것"),
      name: z.string().min(1).max(60).describe("기관 이름 (예: 광양시)"),
      kind: z.string().optional().describe("문서 종류 이름 (기본 report — 보도자료는 press 처럼 종류마다 따로 호출하고 into_path 로 더한다)"),
      output_path: z.string().min(1).describe("출력 .kpack 절대 경로"),
      into_path: z.string().optional().describe("이미 있는 .kpack 에 이 종류를 더할 때 그 경로 (같은 종류면 바꾼다)"),
    },
    async ({ sample_paths, name, kind, output_path, into_path }, extra) => heavyTool(extra, async () => {
      try {
        const out = safeOutputPath(output_path, new Set([".kpack"]))
        // 견본은 파일 정체(dev·ino)로 한 번씩만 읽고, 읽기 전에 크기 합을 본다. 같은 22.7MB 견본 경로 50개를 모두 메모리에 올려
        // RSS 1.47GB·22초였다(55차 리뷰)
        const seen = new Set<string>()
        const paths: string[] = []
        let total = 0
        for (const p of sample_paths) {
          const resolved = safePath(p, new Set([".hwpx"]))
          const st = await stat(resolved, { bigint: true })
          if (seen.has(`${st.dev}:${st.ino}`)) continue
          seen.add(`${st.dev}:${st.ino}`)
          if (await isSameFile(out, resolved)) return { content: [{ type: "text", text: "output_path 가 견본과 같습니다" }], isError: true }
          total += Number(st.size)
          if (total > MAX_PACK_SAMPLE_BYTES) {
            return { content: [{ type: "text", text: `견본 크기 합이 ${MAX_PACK_SAMPLE_BYTES / 1024 / 1024}MB 를 넘습니다. 견본 수를 줄이거나 그림이 적은 견본을 주세요` }], isError: true }
          }
          paths.push(resolved)
        }
        const samples = []
        for (const p of paths) samples.push({ data: new Uint8Array((await readValidatedFile(p, undefined, new Set([".hwpx"]))).buffer), kind: kind ?? "report" })
        // into_path 는 출력과 같아도 된다: 팩을 다 읽은 뒤 종류를 더해 그 자리에 다시 쓰는 쓰임(CLI pack build --into 의 기본 출력과 같다)
        const into = into_path ? await loadAgencyPack((await readValidatedFile(into_path, undefined, new Set([".kpack"]))).buffer) : undefined
        const { pack, manifest, guide } = await buildAgencyPack(name, samples, into)
        await mkdir(dirname(out), { recursive: true })
        await writeOutputFile(out, pack)
        const dup = sample_paths.length - paths.length
        return { content: [{ type: "text", text: `✓ 기관팩 → ${out}${dup ? ` (같은 견본 파일 ${dup}건은 한 번만 썼습니다)` : ""}\n${packSummary(manifest)}\n\n${guide}` }] }
      } catch (err) {
        return { content: [{ type: "text", text: `오류: ${describeError(err)}` }], isError: true }
      }
    }),
  )

  server.tool(
    "writing_guide",
    "글쓰기 요령 보기: 기관 보고서의 구성 순서(첫·끝 □), 분량(□·ㅇ·- 개수), 끝맺음 비율, 'ㅇ 항목: 값' 머리, 표기 버릇, 자주 쓰는 말, 쓰지 않는 말을 돌려준다. " +
    "기관팩(pack_path, build_agency_pack 으로 만든 것) 견본에서 잰 프로필이나 내장 프로필(agency, 예: 광진구) 중 하나. " +
    "그 기관 서식으로 보고서 원고를 쓰기 전에 이 도구를 먼저 부르고, 다 쓴 원고는 lint_document(같은 pack_path 또는 writing)로 견본과 견준다",
    {
      pack_path: z.string().min(1).optional().describe("기관팩(.kpack) 절대 경로"),
      pack_kind: z.string().optional().describe("pack_path 의 문서 종류(종류가 하나면 생략)"),
      agency: z.string().optional().describe(`내장 글쓰기 프로필 이름: ${builtinWritingNames().join("·")} (별칭 광진구)`),
      doc_type: z.enum(DOC_TYPES).optional().describe("문서 종류: 그 종류 견본이 2건 이상이면 종류별 구성을 보여 준다"),
    },
    async ({ pack_path, pack_kind, agency, doc_type }) => {
      try {
        if (!!pack_path === !!agency) throw new KordocError("pack_path 와 agency 중 하나만 주세요")
        if (agency) {
          const g = builtinWritingGuide(agency, doc_type)
          if (!g) throw new KordocError(`내장 글쓰기 프로필이 없습니다: ${agency} (있는 것: ${builtinWritingNames().join("·")})`)
          return { content: [{ type: "text", text: g }] }
        }
        const p = await loadAgencyPack((await readValidatedFile(pack_path!, undefined, new Set([".kpack"]))).buffer)
        return { content: [{ type: "text", text: writingGuide(packWriting(p, pack_kind), doc_type) }] }
      } catch (err) {
        return { content: [{ type: "text", text: `오류: ${describeError(err)}` }], isError: true }
      }
    },
  )

  server.tool(
    "agency_pack_info",
    "기관팩(.kpack) 요약과 작성 요령 보기 — 사용자가 기관팩을 주며 그 서식으로 문서를 써 달라고 하면 먼저 이 도구로 작성 요령을 읽고, 그 규칙대로 원고를 써서 generate_document(pack_path) 로 만든다",
    { pack_path: z.string().min(1).describe(".kpack 절대 경로") },
    async ({ pack_path }) => {
      try {
        const p = await loadAgencyPack((await readValidatedFile(pack_path, undefined, new Set([".kpack"]))).buffer)
        return { content: [{ type: "text", text: `${packSummary(p.manifest)}\n\n${p.guide}` }] }
      } catch (err) {
        return { content: [{ type: "text", text: `오류: ${describeError(err)}` }], isError: true }
      }
    },
  )
}
