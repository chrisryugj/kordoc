import type { ParseWarning } from "./types.js"

/** #369: 방향·여백을 추정하지 않고 용지 긴 변보다 큰 절대 높이만 고려한다. */
export function exceedsPaper(height: number, width: number, length: number): boolean {
  return width > 0 && length > 0 && height > Math.max(width, length)
}

export function tablePageWarning(page: number): ParseWarning {
  return {
    code: "PAGE_BOUNDARY_APPROXIMATE",
    page,
    message: `${page}쪽에서 시작하는 표가 용지보다 높지만 표 내부의 쪽 경계를 확인하지 못했습니다. 이 표부터의 쪽 번호와 전체 쪽수, pages 필터 결과가 실제와 다를 수 있습니다.`,
  }
}
