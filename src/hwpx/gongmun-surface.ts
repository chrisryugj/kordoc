/**
 * 공문서 옵션 표면 SSOT (v4.0.4, 인벤토리 영역1-1) — CLI(commander)와 MCP(zod)가
 * 각자 손배선하던 GongmunOptions 조립을 한 곳으로 모은다.
 *
 * 실측 드리프트의 뿌리는 두 가지였다:
 *   1. 값 집합(열거·중첩 키 목록·범위)이 세 곳(gongmun.ts 타입 / commander 검증 /
 *      zod shape)에 각자 사경 — line_spacing이 MCP에 빠지고 sizes.bodyTitle이
 *      zod에 누락되는 식. → 여기의 상수에서 양쪽이 파생한다.
 *   2. 조립 의미론(cover 우선순위, 조건부 대입)이 두 벌 복붙. → buildGongmunOptions
 *      하나로 통일 — 옵션 신설 시 이 파일과 표면별 플래그/파라미터 선언만 만지면 된다.
 *
 * 표면 문법(플래그 이름·설명문·kv 파싱)은 각 표면의 것 — 여기는 값과 의미만 담는다.
 */

import type { GongmunOptions, GongmunPreset } from "./gongmun.js"

// ─── 값 집합 (CLI 검증·MCP zod 공통 파생원) ──────────────

export const BODY_FONTS = ["myeongjo", "gothic"] as const
export const H2_MARKERS = ["band", "roman", "box", "number", "none"] as const
export const BULLET2_CHARS = ["ㅇ", "○", "◦", "❍"] as const
export const TOTAL_ROWS = ["top", "bottom", "keep"] as const

/** 요소별 글꼴 오버라이드 역할 키 (GongmunOptions.fonts) */
export const FONT_ROLE_KEYS = ["body", "heading", "ref", "table"] as const
/** 개조식 요소별 크기 키 (gaejosik.ts GaejosikSizeOverrides와 정합 — 드리프트 시 컴파일 에러) */
export const SIZE_KEYS = [
  "dae", "cham", "chapter", "coverTitle", "coverSub",
  "tocLabel", "tocRoman", "tocItem", "table", "bodyTitle",
] as const
/** 단계별 위계 타이포 키 (GongmunOptions.levels[depth]) */
export const LEVEL_STYLE_KEYS = ["font", "pt", "bold"] as const
/** 기안문 두문 키 (별지 제1호서식) */
export const DOC_HEAD_KEYS = ["org", "slogan", "to", "via", "title"] as const
/** 기안문 결문 키 */
export const DOC_FOOT_KEYS = [
  "sender", "drafter", "reviewer", "approver", "cooperator", "recipients", "docNum", "receive",
  "zip", "address", "site", "phone", "fax", "email", "disclosure",
] as const
/** 보고서 표지 문서정보표 키 */
export const DOC_INFO_KEYS = ["docNum", "date", "disclosure", "policyNo"] as const
/** 공고문 두문·결문 키 */
export const NOTICE_HEAD_KEYS = ["no", "date", "sender"] as const
/** 보도자료 담당 표 키 */
export const PRESS_CONTACT_KEYS = ["dept", "manager", "phone"] as const

/** 수치 범위 — MCP zod와 문서화가 공유 (라이브러리 검증은 gongmun.ts 방어선) */
export const BODY_PT_RANGE = { min: 6, max: 40 } as const
export const LINE_SPACING_RANGE = { min: 50, max: 300 } as const
export const SIZE_PT_RANGE = { min: 6, max: 60 } as const
export const APPROVAL_MAX = 6

// SIZE_KEYS ⊆ GaejosikSizeOverrides 컴파일 타임 잠금 — gaejosik.ts에 키가 늘면
// 여기(와 이를 파생하는 MCP zod·CLI 안내문)도 갱신을 강제한다
type SizeKey = (typeof SIZE_KEYS)[number]
type _SizeKeysMatch = SizeKey extends keyof NonNullable<GongmunOptions["sizes"]>
  ? (keyof NonNullable<GongmunOptions["sizes"]> extends SizeKey ? true : never)
  : never
const _sizeKeysLock: _SizeKeysMatch = true
void _sizeKeysLock

// ─── 조립 (두 표면 공통 의미론) ──────────────────────────

/**
 * 표면 중립 입력 — CLI는 플래그·kv 파싱 결과를, MCP는 zod 통과 파라미터를 이 모양으로
 * 넘긴다. 모든 필드가 "명시된 것만 정의"(미지정 undefined) 규약 — --no-x 기본값 같은
 * 표면 고유 사정은 어댑터가 undefined로 정돈해서 넘겨야 한다.
 */
export interface GongmunSurfaceInput {
  preset: GongmunPreset
  font?: (typeof BODY_FONTS)[number]
  bodyPt?: number
  lineSpacing?: number
  org?: string
  date?: string
  cover?: boolean
  toc?: boolean
  approval?: string[]
  pageNumbers?: boolean
  endMark?: boolean
  bodyTitleBox?: boolean
  chapterFit?: boolean
  h2Marker?: (typeof H2_MARKERS)[number]
  /** 띠 제목 번호칸 채움색·글자색 (#RRGGBB) */
  bandColor?: string
  bandTextColor?: string
  fonts?: NonNullable<GongmunOptions["fonts"]>
  sizes?: NonNullable<GongmunOptions["sizes"]>
  levels?: NonNullable<GongmunOptions["levels"]>
  bullet2?: (typeof BULLET2_CHARS)[number]
  suppressSingle?: boolean
  totalRow?: (typeof TOTAL_ROWS)[number]
  docHead?: NonNullable<GongmunOptions["docHead"]>
  docFoot?: NonNullable<GongmunOptions["docFoot"]>
  reportInfo?: string
  noticeHead?: NonNullable<GongmunOptions["noticeHead"]>
  press?: NonNullable<GongmunOptions["press"]>
  /** 보고서 요약 박스 (v5) */
  summary?: string
  /** 요약 박스 바탕: "#RRGGBB" 또는 "none" */
  summaryFill?: string
  /** 보고서 표지 문서정보표 (v5) */
  docInfo?: NonNullable<GongmunOptions["docInfo"]>
  /** 서울 사전 검토항목 점검표 */
  checklist?: NonNullable<GongmunOptions["checklist"]>
  /** 표지 부서명 (v5 — cover와 함께) */
  dept?: string
  /** 표지 우상단 취급 표시 — "대외주의" 등 (업무보고 프리셋, cover와 함께) */
  coverLabel?: string
  /** 기관 서식 — 중앙행정기관 이름 또는 "공통" (agency.ts) */
  agency?: string
}

/**
 * 중립 입력 → GongmunOptions. 종전 CLI(cli.ts:535~612)·MCP(mcp.ts:792~814) 복붙
 * 두 벌의 의미론을 그대로 보존한 단일 조립:
 * - cover: false(끄기)가 최우선 → org/date 지정 시 객체(=켜짐) → true(강제 켜기)
 *   → 미지정이면 프리셋 기본(resolveGongmun)
 * - 나머지는 "명시된 것만 대입" — 프리셋 기본값을 undefined로 덮지 않는다
 */
export function buildGongmunOptions(input: GongmunSurfaceInput): GongmunOptions {
  const g: GongmunOptions = { preset: input.preset }
  if (input.font) g.bodyFont = input.font
  // NaN도 대입 — CLI의 비숫자 플래그(--pt abc)가 라이브러리 방어선(assertFiniteRange)
  // 에서 명시적 에러로 죽는 기존 경로 보존 (truthiness로 거르면 무증상 폐기가 된다)
  if (input.bodyPt !== undefined) g.bodyPt = input.bodyPt
  if (input.lineSpacing !== undefined) g.lineSpacing = input.lineSpacing
  if (input.cover === false) {
    g.cover = false
  } else if (input.org || input.date || input.dept || input.coverLabel) {
    g.cover = {
      ...(input.org ? { org: input.org } : {}), ...(input.date ? { date: input.date } : {}),
      ...(input.dept ? { dept: input.dept } : {}), ...(input.coverLabel ? { label: input.coverLabel } : {}),
    }
  } else if (input.cover === true) {
    g.cover = true
  }
  if (input.toc !== undefined) g.toc = input.toc
  if (input.approval && input.approval.length > 0) g.approval = input.approval
  if (input.pageNumbers !== undefined) g.pageNumbers = input.pageNumbers
  if (input.endMark !== undefined) g.endMark = input.endMark
  if (input.bodyTitleBox !== undefined) g.bodyTitleBox = input.bodyTitleBox
  if (input.chapterFit !== undefined) g.chapterFit = input.chapterFit
  if (input.h2Marker) g.h2Marker = input.h2Marker
  if (input.bandColor) g.bandColor = input.bandColor
  if (input.bandTextColor) g.bandTextColor = input.bandTextColor
  if (input.fonts) g.fonts = input.fonts
  if (input.sizes) g.sizes = input.sizes
  if (input.levels && Object.keys(input.levels).length > 0) g.levels = input.levels
  if (input.bullet2) g.bullet2 = input.bullet2
  if (input.suppressSingle !== undefined) g.suppressSingle = input.suppressSingle
  if (input.totalRow) g.totalRow = input.totalRow
  if (input.docHead) g.docHead = input.docHead
  if (input.docFoot) g.docFoot = input.docFoot
  if (input.reportInfo) g.reportInfo = input.reportInfo
  if (input.noticeHead) g.noticeHead = input.noticeHead
  if (input.press) g.press = input.press
  if (input.summary) g.summary = input.summary
  if (input.summaryFill) g.summaryFill = input.summaryFill
  if (input.docInfo) g.docInfo = input.docInfo
  if (input.checklist !== undefined) g.checklist = input.checklist
  if (input.agency?.trim()) g.agency = input.agency.trim()
  return g
}

/**
 * 공문서 서식 옵션 — 중립 입력에서 preset 밖 모든 키. preset 이 있을 때만 쓰이므로 범용 생성(MCP preset 없음·CLI --plain)에
 * 주면 말없이 버리지 않고 거절한다. 두 표면이 이 목록에서 자기 이름(MCP snake_case·CLI 플래그)을 만든다
 */
export const GONGMUN_ONLY_KEYS = [
  "font", "bodyPt", "lineSpacing", "org", "date", "toc", "cover", "approval", "pageNumbers", "endMark", "bodyTitleBox",
  "chapterFit", "h2Marker", "bandColor", "bandTextColor", "summary", "summaryFill", "docInfo", "checklist", "dept", "coverLabel",
  "fonts", "sizes", "levels", "bullet2", "agency", "suppressSingle", "totalRow", "docHead", "docFoot", "reportInfo", "noticeHead", "press",
] as const satisfies readonly Exclude<keyof GongmunSurfaceInput, "preset">[]
// 중립 입력에 키가 늘면 이 목록도 갱신을 강제한다(빠진 키가 있으면 컴파일 에러)
const _gongmunOnlyLock: Exclude<keyof GongmunSurfaceInput, "preset" | (typeof GONGMUN_ONLY_KEYS)[number]> extends never ? true : never = true
void _gongmunOnlyLock

/**
 * 범용 생성에 준 공문서 서식 옵션 오류 문구 — 준 이름(표면 표기)을 그대로 받는다. MCP 는 preset 을 주라고, CLI 는 --plain 을 빼고
 * --preset 을 주라고 안내한다
 */
export function gongmunOnlyMessage(names: string[], surface: "mcp" | "cli"): string {
  return surface === "mcp"
    ? `${names.join(", ")} 은(는) 공문서 서식 옵션이라 preset 과 함께 써야 합니다. preset 을 주거나(예: "보고서"·"기안문") 이 옵션을 빼고 범용으로 생성하세요`
    : `${names.join(", ")} 은(는) 공문서 서식 옵션이라 --plain 과 함께 쓸 수 없습니다. --plain 을 빼고 --preset 을 주거나(예: 보고서·기안문) 이 옵션을 빼고 범용으로 생성하세요`
}

/**
 * 부서 서식 견본(template) 과 함께 준 서식 옵션 오류 문구 — CLI 플래그(--preset)·MCP 파라미터(preset) 이름을 그대로 받는다.
 * 견본이 쪽 설정·글꼴·문단 모양·표 서식을 정하므로 두 표면 모두 조용히 버리지 않고 멈춘다.
 */
export function templateConflictMessage(names: string[]): string {
  return `부서 서식 견본(template)은 ${names.join(", ")} 와 함께 쓸 수 없습니다 — 쪽·글꼴·문단·표 서식은 견본이 정합니다. 견본만 주거나 견본 없이 프리셋으로 생성하세요`
}

/**
 * `--levels` 문법 파싱 — `0=HY견고딕/17/bold,1=한컴돋움/15/bold,2=휴먼명조/14`.
 * 항목은 쉼표, depth 뒤 `=`, 속성은 `/` 구분: 숫자=pt, bold·b=굵게, plain=굵게 해제, 그 외=글꼴명.
 * 값 범위·depth 검증은 라이브러리 방어선(validateGongmunOptions)이 맡는다.
 */
export function parseLevelsSpec(spec: string): NonNullable<GongmunOptions["levels"]> {
  const out: NonNullable<GongmunOptions["levels"]> = {}
  for (const item of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
    const eq = item.indexOf("=")
    if (eq <= 0) throw new Error(`--levels: '${item}' — 'depth=글꼴/pt/bold' 꼴이어야 함`)
    const depth = item.slice(0, eq).trim()
    const st: NonNullable<GongmunOptions["levels"]>[string] = {}
    for (const part of item.slice(eq + 1).split("/").map((s) => s.trim()).filter(Boolean)) {
      if (/^\d+(\.\d+)?$/.test(part)) st.pt = Number(part)
      else if (/^(bold|b)$/i.test(part)) st.bold = true
      else if (/^plain$/i.test(part)) st.bold = false
      else st.font = part
    }
    out[depth] = st
  }
  return out
}

/** levels 의 글꼴명을 unknownFontWarnings 입력(역할 → 글꼴명)으로 — 역할 이름은 `levels.<depth>` */
export function levelFontRecord(levels: NonNullable<GongmunOptions["levels"]>): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(levels).map(([d, st]) => [`levels.${d}`, st.font]))
}
