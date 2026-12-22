/**
 * reflowPages(줄 캐시 없는 HWP·HWPX 구역의 줄을 다시 짜서 쪽을 셈)의 경고와 기본 경로 크기 상한. parse.ts·hwp5/parser.ts·hwpx/parser.ts 가 함께 쓴다.
 */

import { MAX_PROBE_MS, MAX_PROBE_PAGES, type ProbeSize } from "./render/page-probe.js"
import type { ParseWarning } from "./types.js"

/** reflowPageWarning·reflowBudgetWarning 이 만든 안내. reflowPages 를 주지 않은(기본) parse 는 이 안내를 빼고 pageMode 로만 알린다(parse.ts) */
export const REFLOW_NOTICES = new WeakSet<ParseWarning>()

/** reflowPages: 조판 캐시로 쪽을 세지 못해 줄을 다시 짜서 센 첫 구역의 첫 쪽. 그 쪽부터는 한컴이 아닌 kordoc 조판으로 센 쪽이다 */
export function reflowPageWarning(page: number): ParseWarning {
  const w: ParseWarning = {
    code: "PAGE_BOUNDARY_APPROXIMATE",
    page,
    message: `${page}쪽부터는 문서에 조판 정보가 없어 줄을 다시 짜서 쪽을 셌습니다. 이 쪽부터의 쪽 번호와 전체 쪽수, pages 필터 결과가 한글에서 연 쪽과 다를 수 있습니다.`,
  }
  REFLOW_NOTICES.add(w)
  return w
}

/** reflowPages: 다시 짜 그린 쪽이 상한(pages)을 넘어 그만두고 섹션 근사로 둔 문서 */
function reflowLimitWarning(pages: number): ParseWarning {
  return {
    code: "PAGE_BOUNDARY_APPROXIMATE",
    message: `줄을 다시 짜 그린 쪽이 ${pages}쪽을 넘어 reflowPages 를 그만두고 조판 정보가 없는 구역의 쪽을 섹션 단위로 근사했습니다.`,
  }
}

/**
 * reflowPages 를 주지 않은(기본) parse 가 다시 짜는 문서의 크기 상한(PageProbe maxSize). 다시 짜면 렌더러가 문서 전체를 조판해 메모리가 는다.
 * 줄 캐시 없는 코퍼스 문서 950건은 큰 것이 글 19만 5천 자·문단과 칸 1만 7백 개(최대 RSS +129MB), 10만 2천 자·3만 9천 4백 개(+217MB)라 모두 든다.
 * 넘는 것은 rhwp issue8481 mode4 431쪽(41만 3천 자·4만 9천 4백 개, +623MB). 글이 짧아도 칸이나 빈 문단이 많으면 는다(한 글자 칸 2만 4천 개
 * HWPX +307MB·HWP +442MB). pages 를 준 parse 도 문서 전체를 그리니 파서가 읽은 쪽이 아니라 문서 전체로
 * 잰다: HWPX 는 렌더러가 읽은 구역, HWP 는 HWPX 로 옮기기 전 레코드(hwp5ProbeSize). reflowPages: true 는 이 상한을 보지 않는다
 */
export const MAX_AUTO_REFLOW: ProbeSize = { chars: 400_000, units: 50_000 }

/** reflowPages 기본 경로: 너무 커서(MAX_AUTO_REFLOW) 다시 짜지 않고 섹션 근사로 둔 문서 */
function reflowSizeWarning(): ParseWarning {
  return {
    code: "PAGE_BOUNDARY_APPROXIMATE",
    message: `글 ${MAX_AUTO_REFLOW.chars / 10_000}만 자나 문단·표 칸 ${MAX_AUTO_REFLOW.units.toLocaleString("en-US")}개를 넘는 문서라 기본 경로에서는 줄을 다시 짜지 않고 조판 정보가 없는 구역의 쪽을 섹션 단위로 근사했습니다. reflowPages: true 를 주면 다시 짭니다.`,
  }
}

/** reflowPages: 다시 짜 그리기가 시간 상한(ms)을 넘어 그만두고 섹션 근사로 둔 문서 */
function reflowTimeWarning(ms: number): ParseWarning {
  return {
    code: "PAGE_BOUNDARY_APPROXIMATE",
    message: `줄을 다시 짜 그리기가 ${Math.round(ms / 1000)}초를 넘어 reflowPages 를 그만두고 조판 정보가 없는 구역의 쪽을 섹션 단위로 근사했습니다.`,
  }
}

/** 상한에 닿아 멈춘 다시 짜 그리기(PageProbe.stopped)의 경고 */
export function reflowStopWarning(why: "pages" | "time" | "size"): ParseWarning {
  return why === "time" ? reflowTimeWarning(MAX_PROBE_MS) : why === "size" ? reflowSizeWarning() : reflowLimitWarning(MAX_PROBE_PAGES)
}

/** reflowPages: 표 칸 예산을 넘은 문서(렌더러로 다시 짜도 그만큼 무겁다)라 다시 짜지 않고 섹션 근사로 둔 문서 */
export function reflowBudgetWarning(): ParseWarning {
  const w: ParseWarning = {
    code: "PAGE_BOUNDARY_APPROXIMATE",
    message: "표 칸 예산을 넘은 문서라 reflowPages 로 줄을 다시 짜지 않고 조판 정보가 없는 구역의 쪽을 섹션 단위로 근사했습니다.",
  }
  REFLOW_NOTICES.add(w)
  return w
}

/** reflowPages: 줄을 다시 짜 그리지 못했거나 그린 쪽을 문단 자리에 되돌리지 못해 섹션 근사로 둔 문서 */
export function reflowFailWarning(): ParseWarning {
  return {
    code: "PAGE_BOUNDARY_APPROXIMATE",
    message: "줄을 다시 짜 그린 쪽을 문단에 맞추지 못해 reflowPages 를 그만두고 조판 정보가 없는 구역의 쪽을 섹션 단위로 근사했습니다.",
  }
}
