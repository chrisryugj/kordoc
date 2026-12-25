/** kordoc MCP 공용: 항목 목록 JSON 응답을 상한 안에서 항목 경계로 끊기 (parse_form 필드·extract_tables 표) */

/**
 * 상한 안이면 종전 응답(whole) 그대로, 넘거나 offset 을 주면 항목 경계에서 끊은 { total, offset, next_offset, …rest, [key]: 항목들 }(key 가 함수면 그 함수가 나눠 담은 목록들).
 * 종전엔 JSON 글을 상한에서 그냥 잘라 읽을 수 없는 JSON 을 냈고(89쪽 보도자료 표 206개: 568,547자 → 200,073자), 나머지를 받을 길이 없었다.
 * 항목 하나가 상한을 넘으면 shrink(항목, 남길 비율 0~1)로 줄여 싣는다. 청크는 tools-parse.ts chunkPage
 */
export function jsonPage<T>(
  whole: string, key: string | ((list: unknown[]) => Record<string, unknown>), items: T[], rest: Record<string, unknown>, offset: number | undefined,
  shrink: (item: T, keep: number) => unknown, maxChars: number,
): string {
  if (offset === undefined && whole.length <= maxChars) return whole
  const from = Math.min(offset ?? 0, items.length)
  const page = (list: unknown[], end: number) =>
    JSON.stringify({ total: items.length, offset: from, ...(end < items.length ? { next_offset: end } : {}), ...rest, ...(typeof key === "string" ? { [key]: list } : key(list)) }, null, 2)
  // 빈 목록 글 + 항목마다 (글 + 줄마다 들여쓰기 4칸 + 쉼표·줄바꿈). 16: next_offset 줄과 목록 괄호 몫
  let room = maxChars - page([], from).length - String(items.length).length - 16
  let end = from
  for (; end < items.length; end++) {
    const s = JSON.stringify(items[end], null, 2)
    room -= s.length + 4 * s.split("\n").length + 2
    if (room < 0) break
  }
  if (end > from || from === items.length) return page(items.slice(from, end), end)
  for (let keep = 1; ; keep = keep < 0.01 ? 0 : keep * 0.8) {
    const one = page([shrink(items[from], keep)], from + 1)
    if (one.length <= maxChars || keep === 0) return one
  }
}
