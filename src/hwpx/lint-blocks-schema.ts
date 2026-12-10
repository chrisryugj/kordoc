/**
 * 블록 검수 입력의 범위: MCP `lint_document` blocks·워커 `lint_blocks`·CLI `lint-blocks`·라이브러리 `lintBlocks` 가 이 한 곳을 쓴다.
 * 열린 문서 한 건의 문단·칸 수와 한글 표 크기를 넉넉히 덮는 값이다. 범위 밖 칸(음수 행 등)은 표로 펼칠 때 조용히 빠지므로 받지 않는다
 */

import { z } from "zod"

/** 블록 수·블록 글 길이·id 길이·행·열 번호 상한 */
export const LINT_BLOCK_LIMITS = { blocks: 20_000, text: 100_000, id: 200, row: 10_000, col: 1_000 } as const

const L = LINT_BLOCK_LIMITS
const tableShape = {
  id: z.string().min(1).max(L.id),
  row: z.number().int().min(0).max(L.row),
  col: z.number().int().min(0).max(L.col),
}
const blockShape = { id: z.string().min(1).max(L.id), text: z.string().max(L.text) }

/** 표 칸 자리 {id, row, col} (0부터) */
export const lintBlockTableSchema = z.object(tableShape)
/** 블록 목록. 모르는 키는 버린다(MCP·CLI) */
export const lintBlockListSchema = z.array(z.object({ ...blockShape, table: lintBlockTableSchema.optional() })).max(L.blocks)
/** 블록 목록. 모르는 키는 거절한다(워커 프로토콜) */
export const strictLintBlockListSchema = z.array(z.object({ ...blockShape, table: z.object(tableShape).strict().optional() }).strict()).max(L.blocks)

/** zod 검사 실패를 "blocks.0.table.row: …" 꼴 문구로(앞 5건) */
export function lintBlockIssues(error: z.ZodError, prefix: string): string {
  return error.issues.slice(0, 5).map((e) => `${[prefix, ...e.path.map(String)].join(".")}: ${e.message}`).join("; ")
}
