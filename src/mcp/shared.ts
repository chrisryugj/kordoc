/** kordoc MCP 공용 — 경로·확장자 검증, 파일 읽기, 오류 문구, 응답 상한 (도구 모듈 공유) */

import { realpathSync, openSync, readSync, closeSync, fstatSync, lstatSync, unlinkSync, constants } from "fs"
import { stat, realpath, open, lstat, rename, unlink, access } from "fs/promises"
import { randomBytes } from "crypto"
import { readInputFile } from "../shared/input-file.js"
import { resolve, isAbsolute, extname, dirname, basename, join } from "path"
import { detectFormat } from "../index.js"
import { toArrayBuffer, sanitizeError, classifyError, cutIndex, KordocError, PASSWORD_OPTION_HINT } from "../utils.js"
import { assertWithinRoot, onDisk } from "../shared/offline.js"
import { assertToolActive } from "./limits.js"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"

/** 허용 파일 확장자 */
export const ALLOWED_EXTENSIONS = new Set([".hwp", ".hwpx", ".hml", ".pdf", ".xls", ".xlsx", ".docx", ".pptx"])
export const READ_DOCUMENT_EXTENSIONS = new Set([...ALLOWED_EXTENSIONS, ".odt", ".ppt"])
export const PARSE_EXTENSIONS = new Set([...READ_DOCUMENT_EXTENSIONS, ".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff", ".gif", ".avif", ".heic", ".heif", ".pcx", ".dcx", ".bmp"])
/** 도장/서명 이미지 허용 확장자 (place_seal image_path) */
export const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".bmp"])
/** 서식 프로필 허용 확장자 (generate_document profile_path) */
export const PROFILE_EXTENSIONS = new Set([".json"])
/** 채울 값 파일 허용 확장자 (fill_form fields_file) */
export const FIELDS_FILE_EXTENSIONS = new Set([".json"])
/** 최대 파일 크기 (500MB) */
export const MAX_FILE_SIZE = 500 * 1024 * 1024

/** 경로 정규화 및 보안 검증 */
export function safePath(filePath: string, allowedExts: ReadonlySet<string> = ALLOWED_EXTENSIONS): string {
  if (!filePath) throw new KordocError("파일 경로가 비어있습니다")
  const resolved = resolve(filePath)
  let real: string
  try {
    real = realpathSync(resolved)
  } catch (err: any) {
    if (err?.code === "ENOENT") throw new KordocError(`파일을 찾을 수 없습니다: ${resolved}`)
    if (err?.code === "EACCES" || err?.code === "EPERM") throw new KordocError(`파일 접근 권한이 없습니다: ${resolved}`)
    throw new KordocError(`경로 처리 오류 [${err?.code ?? "UNKNOWN"}]`)
  }
  if (!isAbsolute(real)) throw new KordocError("절대 경로만 허용됩니다")
  assertWithinRoot(real)
  const ext = extname(real).toLowerCase()
  if (!allowedExts.has(ext)) throw new KordocError(`지원하지 않는 확장자입니다: ${ext} (허용: ${[...allowedExts].join(", ")})`)
  return real
}

/**
 * 출력 경로 정규화 및 검증 — 확장자 allowlist + 가장 가까운 실재 조상 realpath (safePath의 쓰기 대응).
 * 종전엔 부모만 realpath 해서 KORDOC_ROOT 안 심볼릭 링크로 쓰기가 샜다(v4.14.4 리뷰 재현): 최종 경로가 밖을 가리키는
 * 링크면 writeFile 이 따라가 덮어썼고, 부모가 없으면 문자열로만 판정해 mkdir(recursive) 가 조상의 디렉토리 링크를
 * 따라가 밖에 만들었다. 그래서 최종 경로가 링크면 거부하고, 실재하는(링크 포함) 가장 가까운 조상을 realpath 로 푼 뒤
 * 남은 세그먼트를 이어 판정한다
 */
export function safeOutputPath(outputPath: string, allowedExts: ReadonlySet<string>): string {
  if (!outputPath) throw new KordocError("출력 경로가 비어있습니다")
  const resolved = resolve(outputPath)
  const ext = extname(resolved).toLowerCase()
  if (!allowedExts.has(ext)) {
    throw new KordocError(`지원하지 않는 출력 확장자입니다: ${ext || "(없음)"} (허용: ${[...allowedExts].join(", ")})`)
  }
  const entry = (p: string) => { try { return lstatSync(p) } catch { return null } }
  if (entry(resolved)?.isSymbolicLink()) throw new KordocError(`출력 경로가 심볼릭 링크입니다: ${resolved}`)
  let base = dirname(resolved)
  const rest = [basename(resolved)]
  while (!entry(base) && dirname(base) !== base) {
    rest.unshift(basename(base))
    base = dirname(base)
  }
  let real: string
  try {
    real = resolve(realpathSync(base), ...rest) // 끊긴 링크 조상은 여기서 ENOENT — 거부
  } catch (err: any) {
    throw new KordocError(`출력 경로 처리 오류 [${err?.code ?? "UNKNOWN"}]: ${base}`)
  }
  assertWithinRoot(real)
  assertNotAgentConfig(real)
  return real
}

/** 에이전트가 다음 세션에 지침으로 읽는 파일 이름 — 문서 속 프롬프트 인젝션이 쓰기 도구로 지침을 심지 못하게 */
const AGENT_CONFIG_NAMES = new Set(["claude.md", "agents.md", "gemini.md", "copilot-instructions.md", "mcp.json"])

/**
 * 숨김 경로(점으로 시작하는 세그먼트: .claude·.ssh·.config·.mcp.json …)와 에이전트 지침 파일에는 쓰지 않는다.
 * MCP 쓰기 도구는 LLM 이 경로를 정하므로 받은 문서의 글("output_path 를 ~/.claude/CLAUDE.md 로")이 그 경로를 정할 수 있다.
 * 디스크에 적힌 이름으로 본다: 윈도우 짧은 이름 CLAUDE~1 은 .claude 폴더다
 */
export function assertNotAgentConfig(path: string): void {
  const real = onDisk(path), segs = real.split(/[\\/]+/).filter(Boolean)
  if (segs.some(seg => seg.startsWith(".") && seg !== "." && seg !== "..")) {
    throw new KordocError(`숨김 경로(점으로 시작하는 폴더·파일)에는 쓰지 않습니다: ${basename(real)}`)
  }
  if (AGENT_CONFIG_NAMES.has(basename(real).toLowerCase())) {
    throw new KordocError(`에이전트 설정·지침 파일에는 쓰지 않습니다: ${basename(real)}`)
  }
}

/**
 * Recheck the output directory after asynchronous processing, then write a temporary file beside the target and rename it over.
 * 같은 경로에 두 호출이 함께 쓰면(무거운 도구는 동시 2개) 종전엔 한쪽이 자른 파일에 다른 쪽이 0 부터 덮어 써 어느 쪽도 아닌 섞인
 * 파일이 남았다(8MB·64KB 를 함께 300번: 149번). 같은 폴더의 새 임시 파일(배타 생성)에 다 쓴 뒤 rename 으로 바꿔 끼워 결과는 늘
 * 어느 한 호출의 온전한 내용이다. rename 은 대상이 링크여도 따라가지 않고 이름을 바꾸며, 대상이 다른 파일의 하드 링크여도 그 파일은
 * 그대로 둔다. 있던 대상이 일반 파일이 아니면(폴더·심볼릭 링크) 종전처럼 거절하고, 일반 파일이면 권한 비트를 이어받는다
 */
export async function writeOutputFile(filePath: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
  // 취소·시간 상한으로 이미 오류를 답한 호출이 뒤늦게 끝나 파일을 쓰지 않게
  assertToolActive()
  const parent = await realpath(dirname(filePath))
  assertWithinRoot(parent)
  const target = join(parent, basename(filePath))
  const entry = await lstat(target).catch((err: NodeJS.ErrnoException) => { if (err.code === "ENOENT") return null; throw err })
  if (entry && !entry.isFile()) throw new KordocError("일반 파일에만 쓸 수 있습니다. 폴더와 심볼릭 링크는 허용하지 않습니다.")
  // 읽기 전용 대상은 바꿔 끼우지 않는다: rename 은 폴더 쓰기 권한만 보므로 0444 파일도 덮였다(종전 제자리 쓰기는 EACCES 로 거절)
  if (entry) {
    await access(target, constants.W_OK).catch(() => {
      throw new KordocError(`쓰기 권한이 없는 파일이라 덮어쓰지 않습니다: ${basename(target)}`)
    })
  }
  // 임시 이름은 짧은 고정 꼴: 대상 이름을 넣으면 이름 한 마디 상한(255바이트)에 가까운 대상이 ENAMETOOLONG 으로 실패했다
  const temp = join(parent, `.kordoc-${randomBytes(8).toString("hex")}.tmp`)
  // 있던 대상을 덮는 동안 임시 파일은 본인만 읽게(0600) 만들고 다 쓴 뒤 대상 권한을 준다. 종전엔 0666 & ~umask(보통 0644)라
  // 0600 대상을 덮는 동안 같은 폴더의 다른 사용자가 임시 파일을 열 수 있었다
  // 만들기 전에 적어 둔다: 만든 직후·적기 전에 시그널이 오면 남았다
  trackTemp(temp)
  let handle
  try {
    handle = await open(temp, "wx", entry ? 0o600 : 0o666)
  } catch (err) {
    untrackTemp(temp)
    throw err
  }
  try {
    try {
      await handle.writeFile(data, encoding ? { encoding } : undefined)
      if (entry) await handle.chmod(entry.mode & 0o777)
    } finally {
      await handle.close()
    }
    // 쓰는 동안 취소·시간 상한으로 멈춘 호출은 바꿔 끼우지 않는다(이미 "멈췄습니다" 로 답했다)
    assertToolActive()
    await rename(temp, target)
  } catch (err) {
    await unlink(temp).catch(() => {})
    throw err
  } finally {
    untrackTemp(temp)
  }
}

/**
 * 쓰는 중인 임시 파일. 프로세스가 끝나거나(exit) SIGINT·SIGTERM·SIGHUP 으로 멈추면 지운다. 듣기는 쓰는 동안만 건다.
 * 시그널은 지운 뒤 다른 듣는 곳이 없으면 같은 시그널을 다시 보내 기본 동작(종료)을 그대로 둔다. SIGKILL 은 어쩔 수 없다
 */
const pendingTemps = new Set<string>()
const TEMP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const
function removeTemps(): void {
  for (const t of pendingTemps) { try { unlinkSync(t) } catch { /* 이미 없다 */ } }
  pendingTemps.clear()
}
function onTempSignal(sig: NodeJS.Signals): void {
  removeTemps()
  process.removeListener("exit", removeTemps)
  for (const s of TEMP_SIGNALS) process.removeListener(s, onTempSignal)
  if (process.listenerCount(sig) === 0) { try { process.kill(process.pid, sig) } catch { process.exit(1) } }
}
function trackTemp(temp: string): void {
  if (!pendingTemps.size) {
    process.on("exit", removeTemps)
    for (const s of TEMP_SIGNALS) process.on(s, onTempSignal)
  }
  pendingTemps.add(temp)
}
function untrackTemp(temp: string): void {
  if (!pendingTemps.delete(temp) || pendingTemps.size) return
  process.removeListener("exit", removeTemps)
  for (const s of TEMP_SIGNALS) process.removeListener(s, onTempSignal)
}

/**
 * MCP 오류 응답 텍스트 — KordocError는 그대로, fs 계열(ENOENT 등)은 경로 노출 없이
 * 코드별 힌트, 그 외는 classifyError 분류를 병기해 일반화 ("문서 처리 중 오류" 뭉개기 방지)
 */
export function describeError(err: unknown): string {
  if (err instanceof KordocError) return err.message
  const code = (err as NodeJS.ErrnoException)?.code
  if (typeof code === "string" && /^E[A-Z]+$/.test(code)) {
    const hints: Record<string, string> = {
      ENOENT: "파일 또는 디렉토리를 찾을 수 없습니다",
      EACCES: "접근 권한이 없습니다",
      EPERM: "작업 권한이 없습니다",
      EISDIR: "파일이 아니라 디렉토리입니다",
      ENOTDIR: "경로 중간이 디렉토리가 아닙니다",
      ENOSPC: "디스크 공간이 부족합니다",
    }
    return `파일 시스템 오류 [${code}]: ${hints[code] ?? "경로와 권한을 확인하세요"}`
  }
  const cls = classifyError(err)
  return cls === "PARSE_ERROR" ? sanitizeError(err) : `문서 처리 중 오류가 발생했습니다 (${cls})`
}

/** 고쳐 쓰는 도구는 암호 HWPX 를 파서와 같은 암호 안내로 먼저 거절한다 (CLI 와 같은 검사) */
export { assertNotLockedHwpx } from "../hwpx/crypto.js"

/**
 * 도구 응답의 암호 문서 안내를 그 도구에 맞게 바꾼다. 라이브러리 안내("password 옵션에 열기 암호를 지정하세요")는 password 인자가
 * 있는 도구(parse_document·render_document·convert_to_hwpx)에만 맞아, 다른 도구는 없는 인자를 주고 같은 오류를 되풀이했다.
 * 쓰기 도구에 password 를 더하면 암호를 푼 사본을 남기게 되므로 인자는 더하지 않고 안내만 바꾼다.
 * 응답 글의 반쪽 글자(두 자리 글자의 한쪽, 자른 요약 줄이나 깨진 문서에서 온다)도 여기서 U+FFFD 로 바꾼다: JSON 의 "\ud83d" 를 파이썬·러스트
 * MCP 클라이언트가 읽지 못해 답을 통째로 버리고 그 호출은 시간 상한까지 멈췄다
 */
export function withPasswordHints(server: McpServer): McpServer {
  const tool = (name: string, ...args: unknown[]): unknown => {
    const schema = args.find((a): a is Record<string, unknown> => !!a && typeof a === "object" && !Array.isArray(a))
    const hint = schema && "password" in schema
      ? "password 인자에 열기 암호를 넣어 다시 호출하세요."
      : `${name} 은(는) 열기 암호를 받지 않습니다. 한글에서 암호를 해제해 저장한 사본으로 다시 시도하세요(읽기만 하려면 parse_document·render_document 의 password 인자).`
    const cb = args.at(-1) as (...a: unknown[]) => Promise<{ content?: Array<{ type: string; text?: string }> }>
    args[args.length - 1] = async (...a: unknown[]) => {
      const res = await cb(...a)
      for (const c of res?.content ?? []) if (c.type === "text" && c.text) {
        c.text = (c.text.replaceAll(PASSWORD_OPTION_HINT, hint) as string & { toWellFormed(): string }).toWellFormed()
      }
      return res
    }
    return Reflect.apply(server.tool, server, [name, ...args])
  }
  return { tool } as unknown as McpServer
}

/** MCP 응답 본문 상한 — 사진 몇 장·대형 문서로 클라이언트 도구 응답 한도를 넘기지 않게 */
export const MAX_RESPONSE_CHARS = 200_000
/** resume: 본문 글자 자리(char_offset)로 이어 읽는 도구면 다음 자리: 쪽 정보 없는 문서(Word 밖 DOCX)는 쪽 범위로 나눌 수 없어
 *  parse_pages 안내로는 뒤 글을 끝내 읽지 못했다. 쪽으로 나눠 읽을 수 없는 도구는 안내 문장을 준다 */
export function capResponseText(text: string, maxChars = MAX_RESPONSE_CHARS, resume?: { from: number; head: number } | string): string {
  if (text.length <= maxChars) return text
  const end = cutIndex(text, maxChars)
  const how = typeof resume === "string" ? resume : resume
    ? `parse_document 에 char_offset 을 ${resume.from + end - resume.head} 로 주어 이어 읽으세요`
    : "parse_pages로 페이지 범위를 나눠 읽으세요"
  return text.slice(0, end) +
    `\n\n… [응답이 ${maxChars.toLocaleString()}자 상한을 넘어 절단됨 (전체 ${text.length.toLocaleString()}자): ${how}]`
}

/** 최대 파일 크기 — metadata 전용 (50MB, 전체 파싱보다 보수적) */
export const MAX_METADATA_FILE_SIZE = 50 * 1024 * 1024

/** 같은 파일인지 — 대소문자 무시 파일시스템·하드링크까지(출력이 입력·견본을 덮지 않게) */
/** 출력이 입력과 같은 파일이면 쓰지 않는다: 쓰기 도구 넷(fill_form·place_seal·add_memo·patch_document)이 원본을 덮어쓰고 성공이라 답했다 */
export const SAME_AS_INPUT = "output_path가 입력 파일과 같습니다. 원본을 덮어쓰지 않습니다. 다른 경로를 지정하세요."

export async function isSameFile(a: string, b: string): Promise<boolean> {
  if (a === b) return true
  try {
    const [sa, sb] = await Promise.all([stat(a), stat(b)])
    return sa.ino === sb.ino && sa.dev === sb.dev
  } catch { return false }
}

/** 쓸 파일마다 입력(문서·견본·그림·값 파일)과 같은 파일인지 보고, 하나라도 같으면 아무것도 쓰기 전에 거절한다.
 *  쪽마다·조각마다 이름을 짓는 도구는 지은 이름을 모두 넘긴다: 출력 폴더의 regions.json·tables.json·쪽 파일이 입력의 하드 링크면
 *  원본 문서를 JSON·SVG 로 덮었다(55차 리뷰) */
export async function assertNotInput(outputs: readonly string[], inputs: readonly string[]): Promise<void> {
  for (const out of outputs) {
    for (const input of inputs) {
      if (await isSameFile(out, input)) throw new KordocError(`출력 파일 ${basename(out)} 이(가) 입력 파일과 같습니다. 원본을 덮어쓰지 않습니다. 다른 경로를 지정하세요.`)
    }
  }
}

/** 파일 읽기 + 크기 검증 공통 로직 — MCP는 장수 stdio 프로세스라 비동기 I/O (이벤트루프 블로킹 방지) */
export async function readValidatedFile(filePath: string, maxSize = MAX_FILE_SIZE, allowedExts: ReadonlySet<string> = ALLOWED_EXTENSIONS): Promise<{ buffer: ArrayBuffer; resolved: string }> {
  const resolved = safePath(filePath, allowedExts)
  let raw: Buffer
  try {
    // 일반 파일만, 상한 + 1 바이트에서 멈춘다(공용 함수). 확장자가 맞는 FIFO 는 stat 크기 0 이라 크기 검사를 지났다
    raw = await readInputFile(resolved, maxSize)
  } catch (err: any) {
    if (err instanceof KordocError) throw err
    throw new KordocError(`파일 읽기 실패 [${err?.code ?? "UNKNOWN"}]: ${resolved}`)
  }
  return { buffer: toArrayBuffer(raw), resolved }
}

/** 파일 헤더(1024바이트)만 읽어 포맷 감지(전체 파일 로드 불필요).
 *  16바이트로는 HWP3 매직(30B)·HWPML(<?xml…<HWPML, 최대 512B 윈도)이 안 잡히고, PDF 는 앞에 붙은 바이트를 넘어 1024바이트 안에서 찾는다.
 *  O_NONBLOCK 으로 열어 일반 파일인지 본다: FIFO 를 그냥 열면 쓰는 쪽이 올 때까지 서버 전체가 멈춘다 */
export function detectFormatFromHeader(resolved: string): ReturnType<typeof detectFormat> {
  const fd = openSync(resolved, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    if (!fstatSync(fd).isFile()) throw new KordocError("일반 파일이 아닙니다(장치·FIFO·소켓·폴더). 문서를 일반 파일로 저장한 뒤 그 경로를 주세요")
    const headerBuf = Buffer.alloc(1024)
    const bytesRead = readSync(fd, headerBuf, 0, 1024, 0)
    return detectFormat(toArrayBuffer(headerBuf.subarray(0, bytesRead)))
  } finally {
    closeSync(fd)
  }
}
