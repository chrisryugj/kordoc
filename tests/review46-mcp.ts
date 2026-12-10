/** MCP 도구 콜백을 가짜 서버로 잡아 부르는 도우미: 46차 리뷰 시험 전용 */
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { registerParseTools } from "../src/mcp/tools-parse.js"
import { registerFormTools } from "../src/mcp/tools-form.js"
import { registerRenderTools } from "../src/mcp/tools-render.js"
import { registerGenerateTools } from "../src/mcp/tools-generate.js"
import { registerLintTools } from "../src/mcp/tools-lint.js"
import { registerConvertTools } from "../src/mcp/tools-convert.js"
import { z } from "zod"

export type ToolResult = { isError?: boolean; text: string; content: any[] }
const tools = new Map<string, { schema: Record<string, z.ZodTypeAny>; cb: (args: any) => Promise<any> }>()
const fake = { tool(name: string, ...args: any[]) { tools.set(name, { schema: args.find(a => a && typeof a === "object" && !Array.isArray(a) && Object.values(a).every((v: any) => v instanceof z.ZodType)) ?? {}, cb: args.at(-1) }) } } as any
registerParseTools(fake); registerFormTools(fake); registerRenderTools(fake); registerGenerateTools(fake); registerLintTools(fake); registerConvertTools(fake)

export const toolNames = () => [...tools.keys()]

/** 스키마(zod 기본값 포함)를 거쳐 콜백 호출. extra 는 SDK 가 넘기는 요청 정보(취소 signal) */
export async function call(name: string, args: Record<string, unknown>, extra?: { signal: AbortSignal }): Promise<ToolResult> {
  const t = tools.get(name)
  if (!t) throw new Error(`no tool ${name}`)
  const parsed = z.object(t.schema).parse(args)
  const res = await (t.cb as (a: unknown, e?: unknown) => Promise<any>)(parsed, extra)
  return { isError: res.isError, content: res.content, text: res.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n") }
}

const SCRATCH = join(tmpdir(), "kordoc-review46")

/** KORDOC_ROOT 를 scratch 아래 임시 폴더로 두고 실행 */
export async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const { mkdirSync } = await import("node:fs")
  mkdirSync(SCRATCH, { recursive: true })
  const root = await mkdtemp(join(SCRATCH, "root-"))
  const prev = process.env.KORDOC_ROOT
  process.env.KORDOC_ROOT = root
  try { await run(root) } finally {
    if (prev === undefined) delete process.env.KORDOC_ROOT; else process.env.KORDOC_ROOT = prev
    await rm(root, { recursive: true, force: true })
  }
}
