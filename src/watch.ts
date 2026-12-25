/** 디렉토리 감시 모드 — 새 문서 자동 변환 + Webhook 알림 */

import { watch, openSync, fstatSync, closeSync, readFileSync, readdirSync, mkdirSync, statSync, existsSync, realpathSync, constants as fsConstants } from "fs"
import { lookup } from "dns/promises"
import { request as httpRequest } from "node:http"
import { request as httpsRequest } from "node:https"
import { basename, dirname, resolve, extname, sep } from "path"
import { parse, detectFormat, detectOle2Format } from "./index.js"
import { writeParseWarnings } from "./cli/parse-warnings.js"
import { blocksToChunks } from "./chunks.js"
import { KordocError, cutIndex, toArrayBuffer } from "./utils.js"
import { assertNetworkAllowed } from "./shared/offline.js"
import { stringifyWithBase64 } from "./shared/bytes-json.js"
import { linkSavedImages, saveImageFiles, writeResult } from "./shared/write-result.js"
import type { WatchOptions, ParseOptions } from "./types.js"

export const SUPPORTED_EXTENSIONS = new Set([".hwp", ".hwpx", ".hml", ".pdf", ".xls", ".nxl", ".xlsx", ".docx", ".pptx", ".ppt", ".cell", ".odt"])
const DEBOUNCE_MS = 1000
/** 파일 쓰기 완료 판정: 연속 2회 동일 크기 확인 간격 */
const STABLE_CHECK_MS = 300
const MAX_FILE_SIZE = 500 * 1024 * 1024
/** 웹훅 한 번의 전체 기한: 연결부터 응답 상태 줄까지(유휴 시간만 재면 바이트를 조금씩 흘리는 수신측에 끝없이 묶인다) */
const WEBHOOK_TIMEOUT_MS = 10_000
/** 웹훅 재시도 간격: 5xx·연결 오류만, 처음 보낸 것까지 3번 */
const WEBHOOK_RETRY_DELAYS_MS = [1_000, 3_000]
/** 동시에 보내는 웹훅 수. 변환 칸 밖이라 따로 묶는다(느린 수신측에 파일마다 연결이 쌓이지 않게) */
const WEBHOOK_CONCURRENCY = 4

/**
 * Linux fs.watch recursive는 Node 19.1+ 전용 — 미지원 조합이면 크립틱
 * ERR_FEATURE_UNAVAILABLE 대신 명확한 안내로 즉시 실패시킨다.
 */
export function assertRecursiveWatchSupport(
  platform: NodeJS.Platform = process.platform,
  nodeVersion: string = process.versions.node,
): void {
  if (platform !== "linux") return
  const [major = 0, minor = 0] = nodeVersion.split(".").map(Number)
  if (major >= 20 || (major === 19 && minor >= 1)) return
  throw new KordocError(
    `Linux에서 디렉토리 감시(fs.watch recursive)는 Node 19.1 이상이 필요합니다 (현재 ${nodeVersion}) — Node 20+ 업그레이드를 권장합니다`,
  )
}

/**
 * 동시 처리 상한 게이트 — 상한 초과분은 버리지 않고 대기 큐에 넣어 처리 완료 시
 * 순서대로 drain (기존: 상한 초과 return으로 새 파일이 무음 유실되던 것 방지).
 * 처리 중인 키가 다시 들어오면 겹쳐 돌리지 않고, 끝난 뒤 대기 큐 맨 뒤에서 한 번만 다시 처리한다.
 * run 이 releaseSlot 을 부르면 그때 칸을 비워 다음 키를 시작하고, 키 자체는 run 이 끝날 때까지 처리 중으로 둔다
 * (변환을 마친 파일의 웹훅이 칸을 잡지 않게). 대기 큐는 Set(종전 배열 includes 는 8만 개에 30초였다)
 */
export function createTaskQueue(maxConcurrent: number, run: (key: string, releaseSlot: () => void) => Promise<void>): (key: string) => void {
  let active = 0
  const inProgress = new Set<string>()
  const waiting = new Set<string>()
  const rerun = new Set<string>()
  const drain = (): void => {
    while (active < maxConcurrent && waiting.size > 0) {
      const next = waiting.values().next().value as string
      waiting.delete(next)
      enqueue(next)
    }
  }
  const enqueue = (key: string): void => {
    if (inProgress.has(key)) {
      rerun.add(key) // 동일 파일 동시 처리 방지 — 변경은 기억했다가 완료 후 반영
      return
    }
    if (active >= maxConcurrent) {
      waiting.add(key)
      return
    }
    inProgress.add(key)
    active++
    let holding = true
    const releaseSlot = (): void => {
      if (!holding) return
      holding = false
      active--
      drain()
    }
    void run(key, releaseSlot).finally(() => {
      inProgress.delete(key)
      if (rerun.delete(key)) waiting.add(key)
      if (holding) releaseSlot()
      else drain()
    })
  }
  return enqueue
}

/** 동시 실행 상한. 넘는 작업은 들어온 순서대로 기다린다 */
function createLimiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0
  const waiting = new Set<() => void>()
  return async (task) => {
    if (active >= max) await new Promise<void>(resolve => waiting.add(resolve))
    else active++
    try {
      return await task()
    } finally {
      const next = waiting.values().next().value as (() => void) | undefined
      if (next) { waiting.delete(next); next() } // 칸을 그대로 넘긴다
      else active--
    }
  }
}

/**
 * @internal 감시 폴더 안 일반 파일을 열어 fd 를 돌려준다. 경로를 먼저 열고(마지막 이름이 링크면 O_NOFOLLOW 로 실패),
 * 연 파일의 dev·ino 가 실경로(realpath)로 찾은 폴더 안 파일과 같은지 본다. 크기 대기·읽기는 이 fd 로만 해서, 확인 뒤
 * 상위 폴더를 폴더 밖 링크로 바꿔도 다른 파일을 읽지 않는다(종전엔 확인, 300ms 대기, 경로로 다시 읽기 순서라 바깥 문서를 변환했다).
 * 하드링크(nlink > 1)는 폴더 밖 파일과 같은 내용일 수 있어 거절한다. 건너뛴 이유는 글로, 없거나 열 수 없는 파일은 undefined
 */
export function openWatchedFile(dir: string, filePath: string): { fd: number; real: string } | string | undefined {
  const rawPath = resolve(dir, filePath)
  let fd: number
  try {
    fd = openSync(rawPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK)
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ELOOP" ? "심볼릭 링크 파일" : undefined
  }
  let reason: string | undefined
  try {
    const opened = fstatSync(fd, { bigint: true })
    const real = realpathSync(rawPath)
    const named = statSync(real, { bigint: true })
    if (!opened.isFile()) reason = "일반 파일 아님"
    else if (!real.startsWith(realpathSync(resolve(dir)) + sep)) reason = "감시 폴더 밖 파일"
    else if (named.dev !== opened.dev || named.ino !== opened.ino) reason = "확인하는 사이 경로가 다른 파일로 바뀜"
    else if (opened.nlink > 1n) reason = `하드링크 파일(링크 ${opened.nlink}개), 감시 폴더 밖 파일일 수 있음`
    else return { fd, real }
  } catch {
    reason = undefined
  }
  closeSync(fd)
  return reason
}

/** 이름 비교 꼴: 일괄 변환(cli/batch.ts assertDistinctStems)과 같이 NFC·소문자 */
const foldName = (name: string): string => name.normalize("NFC").toLowerCase()

/** 두 경로가 지금 같은 파일인가(정규화·대소문자를 가리지 않는 파일 시스템의 두 표기) */
const sameFile = (a: string, b: string): boolean => {
  try {
    const x = statSync(a, { bigint: true }), y = statSync(b, { bigint: true })
    return x.dev === y.dev && x.ino === y.ino
  } catch { return false }
}

/**
 * @internal 입력 경로(감시 폴더 기준) → 결과 파일 경로. 보통 "보고서.md", 다른 문서가 이미 그 이름을 쓰면 확장자를 넣은 "보고서.pdf.md".
 * 종전엔 늘 "보고서.md" 라 보고서.hwpx·보고서.pdf 를 함께 넣으면 나중에 끝난 쪽만 남고 로그는 둘 다 완료였다.
 * 한 번 정한 이름은 그 입력이 계속 쓴다. NFD 로 온 문서를 지우고 NFC 이름으로 다시 저장하면(macOS, 대소문자만 바꾼 저장도) 같은 문서라
 * 앞 이름을 그대로 쓴다: 새 문서로 보면 고친 글이 "보고서.hwpx.md" 로 가고 "보고서.md" 에는 옛 글이 남는다.
 * 감시를 다시 시작하면 있던 "보고서.md" 가 누구 결과인지 모르므로, 이름이 같은 다른 문서가 감시 폴더에 있고 그 문서의 확장자 넣은
 * 결과가 아직 없으면(또는 폴더가 그사이 치워져 볼 수 없으면) 덮지 않는다
 */
export function createOutputNamer(dir: string, outDir: string, outExt: string): (filePath: string) => string {
  const assigned = new Map<string, string>()
  const spelled = new Map<string, string>() // 비교 꼴 → 마지막으로 온 표기
  const taken = new Set<string>()
  return (filePath) => {
    const last = spelled.get(foldName(filePath))
    const known = assigned.get(filePath) ?? (last !== undefined && sameFile(resolve(dir, last), resolve(dir, filePath)) ? assigned.get(last) : undefined)
    spelled.set(foldName(filePath), filePath)
    if (known) {
      assigned.set(filePath, known)
      return known
    }
    const folder = resolve(outDir, dirname(filePath))
    const name = basename(filePath)
    const stemOf = (f: string) => f.replace(/\.[^.]+$/, "")
    const plain = resolve(folder, stemOf(name) + outExt)
    const full = resolve(folder, name + outExt)
    const ownedByOther = (): boolean => {
      if (existsSync(full)) return true
      let files: string[]
      try { files = readdirSync(resolve(dir, dirname(filePath))) } catch { return true }
      return files.some(f => SUPPORTED_EXTENSIONS.has(extname(f).toLowerCase()) && foldName(f) !== foldName(name) &&
        foldName(stemOf(f)) === foldName(stemOf(name)) && !existsSync(resolve(folder, f + outExt)))
    }
    let out = taken.has(foldName(plain)) || (existsSync(plain) && ownedByOther()) ? full : plain
    for (let n = 2; taken.has(foldName(out)); n++) out = resolve(folder, `${name}_${n}${outExt}`)
    taken.add(foldName(out))
    assigned.set(filePath, out)
    return out
  }
}

/**
 * 디렉토리를 감시하여 새 문서 파일을 자동 변환.
 *
 * @example
 * ```bash
 * kordoc watch ./incoming -d ./output --webhook https://api.example.com/docs
 * ```
 */
export async function watchDirectory(options: WatchOptions): Promise<void> {
  const { dir, outDir, webhook, format = "markdown", pages, silent } = options

  if (!existsSync(dir)) throw new KordocError(`디렉토리를 찾을 수 없습니다: ${dir}`)
  // 파일을 주면 바뀌어도 아무것도 변환하지 않은 채 "감시 시작" 만 찍고 계속 돌았다
  if (!statSync(dir).isDirectory()) throw new KordocError(`감시할 폴더를 주세요. 파일입니다: ${dir}`)
  if (webhook) validateWebhookUrl(webhook)
  if (outDir) mkdirSync(outDir, { recursive: true })

  const log = silent ? () => {} : (msg: string) => process.stderr.write(msg + "\n")
  log(`[kordoc watch] 감시 시작: ${resolve(dir)}`)
  if (outDir) log(`[kordoc watch] 출력: ${resolve(outDir)}`)
  if (webhook) log(`[kordoc watch] 웹훅: ${maskWebhookUrl(webhook)}`)

  // 설정 로그 뒤·감시 시작 전에 검사 — 무엇을 하려다 막혔는지 보이고,
  // 옵션 파싱 계약 테스트(plugin-5)도 Linux+Node<19.1 에서 로그를 관측할 수 있다
  assertRecursiveWatchSupport()

  // 디바운스 맵
  const pending = new Map<string, ReturnType<typeof setTimeout>>()
  const outExt = format === "json" ? ".json" : format === "chunks" ? ".chunks.json" : ".md"
  const outputPath = outDir ? createOutputNamer(dir, outDir, outExt) : undefined
  // 동시 처리 제한 — 메모리 폭주 방지 (초과분은 대기 큐로, createTaskQueue)
  const MAX_CONCURRENT = 3

  /** 파일 크기가 안정화될 때까지 대기 (쓰기 완료 감지). 연 fd 로 잰다. 그사이 지워진 파일은 0 */
  const waitForStableSize = async (fd: number): Promise<number> => {
    const prevSize = fstatSync(fd).size
    await new Promise(r => setTimeout(r, STABLE_CHECK_MS))
    let st = fstatSync(fd)
    if (st.size !== prevSize) {
      // 크기가 변했으면 한 번 더 대기
      await new Promise(r => setTimeout(r, STABLE_CHECK_MS))
      st = fstatSync(fd)
    }
    return st.nlink === 0 ? 0 : st.size
  }

  /** 파일 하나 변환: 웹훅에 보낼 JSON 몸통을 돌려준다(웹훅이 없거나 건너뛴 파일은 undefined) */
  const convertFile = async (filePath: string): Promise<string | undefined> => {
    const ext = extname(filePath).toLowerCase()
    if (!SUPPORTED_EXTENSIONS.has(ext)) return

    const fileName = basename(filePath)
    const body = (payload: Record<string, unknown>) => webhook ? JSON.stringify({ ...payload, timestamp: new Date().toISOString() }) : undefined
    const opened = openWatchedFile(dir, filePath)
    if (typeof opened === "string") log(`[kordoc watch] 건너뜀: ${fileName} (${opened})`)
    if (typeof opened !== "object") return
    try {
      const fileSize = await waitForStableSize(opened.fd)
      if (fileSize > MAX_FILE_SIZE || fileSize === 0) return

      log(`[kordoc watch] 변환 중: ${fileName}`)

      const buffer = readFileSync(opened.fd)
      const arrayBuffer = toArrayBuffer(buffer)
      // filePath 전달 — 배포용 HWP의 COM fallback에 필요 (CLI와 동일)
      const parseOptions: ParseOptions = { filePath: opened.real }
      // 빈 범위를 명시한 경우에만 Cell8·BIFF8 여부를 확인한다. 확장자가 .cell인 XLSX도 있다.
      const ole = pages === "" ? detectOle2Format(arrayBuffer) : undefined
      if (pages || ole === "cell" || ole === "xls") parseOptions.pages = pages
      const result = await parse(arrayBuffer, parseOptions)

      if (!result.success) {
        log(`[kordoc watch] 실패: ${fileName} — ${result.error}`)
        return body({ file: fileName, format: result.fileType === "cell" ? "cell" : detectFormat(arrayBuffer), success: false, error: result.error })
      }

      if (!silent && format !== "json" && result.fileType === "cell" && result.warnings?.length) {
        writeParseWarnings(fileName, result.warnings, "[kordoc watch]")
      }

      // 그림 바이트는 base64 로 (CLI --format json 과 같은 직렬화) — 그대로 두면 Uint8Array 가 {"0":137,…} 색인 객체가 된다
      const output = (link = (md: string): string => md): string => format === "json" ? stringifyWithBase64(result, { space: 2 })
        : format === "chunks" ? JSON.stringify(blocksToChunks(result.blocks).map(c => ({ ...c, text: link(c.text) })), null, 2) : link(result.markdown)

      if (outputPath) {
        const outPath = outputPath(filePath)
        mkdirSync(dirname(outPath), { recursive: true })
        // 마크다운이 가리키는 그림도 kordoc -d 와 같은 자리에 저장한다. 종전엔 그림 없이 링크만 남아 모두 깨졌다 (JSON 은 그림을 base64 로 담는다)
        const images = format !== "json" && result.images?.length ? result.images : undefined
        const stem = basename(outPath, outExt)
        if (images) saveImageFiles(dirname(outPath), stem, images)
        writeResult(outPath, output(images && (md => linkSavedImages(md, stem))))
        log(`[kordoc watch] 완료: ${fileName} → ${basename(outPath)}${foldName(basename(outPath)) === foldName(fileName.replace(/\.[^.]+$/, outExt)) ? "" : " (이름이 같은 다른 문서의 결과를 덮지 않게 확장자를 넣음)"}`)
      } else {
        process.stdout.write(output() + "\n")
      }

      return body({
        file: fileName,
        format: result.fileType,
        success: true,
        markdown: format === "markdown" ? result.markdown.slice(0, cutIndex(result.markdown, 1000)) : undefined,
      })
    } catch (err) {
      log(`[kordoc watch] 에러: ${fileName} — ${err instanceof Error ? err.message : err}`)
    } finally {
      closeSync(opened.fd)
    }
  }

  const webhookSlots = createLimiter(WEBHOOK_CONCURRENCY)
  const enqueue = createTaskQueue(MAX_CONCURRENT, async (filePath, releaseSlot) => {
    // 디바운스가 남아 있으면 아직 저장이 이어지는 중 — 건너뛰고 타이머가 다시 넣게 한다
    if (pending.has(filePath)) return
    const payload = await convertFile(filePath).catch((err) => {
      process.stderr.write(`[kordoc watch] 처리 실패: ${filePath} — ${err instanceof Error ? err.message : String(err)}\n`)
      return undefined
    })
    // 변환 칸은 여기서 비운다. 웹훅 수신측이 느려도 다음 파일 변환이 멈추지 않는다. 같은 파일은 웹훅이 끝난 뒤 다시 처리
    releaseSlot()
    if (webhook && payload) await webhookSlots(() => sendWebhook(webhook, payload, basename(filePath)))
  })

  // fs.watch recursive (Node 18+ Windows/macOS, Node 19.1+ Linux — 위에서 사전 검증)
  const watcher = watch(dir, { recursive: true }, (event, filename) => {
    if (!filename) return
    const filePath = filename.toString()

    // 디바운스
    const existing = pending.get(filePath)
    if (existing) clearTimeout(existing)
    pending.set(filePath, setTimeout(() => {
      pending.delete(filePath)
      enqueue(filePath)
    }, DEBOUNCE_MS))
  })
  // 감시 자체의 런타임 에러(EMFILE 등)로 데몬이 죽지 않게 — 로그만 남기고 유지
  watcher.on("error", (err) => {
    process.stderr.write(`[kordoc watch] 감시 오류: ${err instanceof Error ? err.message : String(err)}\n`)
  })

  // 프로세스 종료 방지 (Ctrl+C로 종료)
  return new Promise(() => {})
}

/**
 * 로그·오류용 webhook URL — Slack·Discord 웹훅은 경로·쿼리가 곧 비밀이라 그대로 찍으면 CI·로그 수집기에 남는다.
 * 프로토콜·호스트(포트 포함)만 남기고 userinfo·경로·쿼리·해시는 가린다. URL 로 읽히지 않는 입력은 원문을 되돌려 주지 않는다.
 */
export function maskWebhookUrl(url: string): string {
  try {
    const { protocol, host } = new URL(url)
    return `${protocol}//${host}/***`
  } catch {
    return "<invalid URL>"
  }
}

/** Webhook URL 검증 — SSRF 방지: http/https만 허용, localhost/private IP 차단 */
function validateWebhookUrl(url: string): void {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new KordocError("유효하지 않은 webhook URL 형식입니다 (비밀 보호를 위해 입력값은 출력하지 않습니다)")
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new KordocError(`허용되지 않는 webhook 프로토콜: ${parsed.protocol}`)
  }
  const hostname = parsed.hostname.toLowerCase()
  if (
    hostname === "localhost" ||
    hostname === "[::1]" ||
    hostname.startsWith("127.") ||
    hostname.startsWith("10.") ||
    hostname.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(hostname) ||
    hostname === "0.0.0.0" ||
    hostname.startsWith("169.254.") ||
    hostname.endsWith(".local") ||
    // IPv6 사설 대역
    hostname.startsWith("[fc") ||
    hostname.startsWith("[fd") ||
    hostname.startsWith("[fe80:") ||
    hostname === "[::0]" ||
    hostname === "[::]" ||
    // 클라우드 메타데이터 엔드포인트
    hostname === "metadata.google.internal" ||
    hostname === "metadata.google" ||
    // 16진수/8진수/10진수 정수 IP 인코딩 우회 방지
    /^0x[0-9a-f]+$/i.test(hostname) ||
    /^0[0-7]+$/.test(hostname) ||
    /^\d+$/.test(hostname) ||
    // IPv6 리터럴은 묶음으로 풀어 판정 — URL 이 [::ffff:127.0.0.1] 을 [::ffff:7f00:1] 로 바꿔 위 문자열 검사를 비켜 갔다
    (hostname.startsWith("[") && isPrivateIp(hostname.slice(1, -1)))
  ) {
    throw new KordocError(`내부 네트워크 대상 webhook은 허용되지 않습니다: ${hostname}`)
  }
}

/**
 * IP 리터럴의 사설/내부 대역 여부 — DNS 해석 결과 재검증용. IPv6 는 16비트 8묶음으로 풀어 IPv4 를 품은 형태
 * (mapped ::ffff:a.b.c.d, 변환형 ::ffff:0:a.b.c.d, 호환형 ::a.b.c.d, NAT64 64:ff9b::a.b.c.d)의 IPv4 를 다시 본다.
 * 종전엔 점표기 mapped 만 봐서, Node URL 이 [::ffff:127.0.0.1] 을 16진 [::ffff:7f00:1] 로 정규화하면 루프백·
 * 메타데이터(::ffff:a9fe:a9fe)로 POST 가 나갔다 (v4.14.4 리뷰 재현)
 */
export function isPrivateIp(ip: string): boolean {
  const addr = ip.toLowerCase().replace(/%.*$/, "") // link-local 영역 표기(fe80::1%lo0) 제거
  if (/^\d+\.\d+\.\d+\.\d+$/.test(addr)) return isPrivateV4(addr.split(".").map(Number))
  const g = ipv6Groups(addr)
  if (!g) return false
  const zero = (from: number, to: number) => g.slice(from, to).every(x => x === 0)
  const embedsV4 =
    (zero(0, 5) && g[5] === 0xffff) ||
    (zero(0, 4) && g[4] === 0xffff && g[5] === 0) ||
    (zero(0, 6) && (g[6] !== 0 || g[7] > 1)) || // :: 과 ::1 은 IPv6 그대로
    (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6))
  if (embedsV4) return isPrivateV4([g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff])
  // IPv6 — loopback/미지정, ULA fc00::/7, link-local fe80::/10
  return (zero(0, 7) && g[7] <= 1) || (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xff00) === 0xff00 // ff00::/8 멀티캐스트
}

function isPrivateV4([a, b]: number[]): boolean {
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64/10
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||               // 192.0.0/24 IETF·192.0.2/24 문서용 (b === 0 이 둘을 덮는다)
    (a === 198 && (b === 18 || b === 19)) || // 198.18/15 벤치마크
    a >= 224                                 // 224/4 멀티캐스트·240/4 예약·브로드캐스트
  )
}

/** IPv6 리터럴 → 16비트 8묶음 (:: 전개, 끝 점표기 IPv4 포함). 형식이 아니면 null */
function ipv6Groups(addr: string): number[] | null {
  let s = addr
  const v4 = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s)
  if (v4) {
    const o = v4.slice(2).map(Number)
    if (o.some(n => n > 255)) return null
    s = v4[1] + ((o[0] << 8) | o[1]).toString(16) + ":" + ((o[2] << 8) | o[3]).toString(16)
  }
  const halves = s.split("::")
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(":") : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : []
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0
  if (fill < 0 || head.length + fill + tail.length !== 8) return null
  const parts = [...head, ...Array<string>(fill).fill("0"), ...tail]
  return parts.every(p => /^[0-9a-f]{1,4}$/.test(p)) ? parts.map(p => parseInt(p, 16)) : null
}

async function sendWebhook(url: string, body: string, fileName: string): Promise<void> {
  try {
    assertNetworkAllowed("webhook 전송", "폐쇄망에서 알림이 필요하면 -d/--out-dir 결과 폴더를 감시하는 내부 작업으로 대체하세요")
    validateWebhookUrl(url)
    // DNS 해석 후 사설 IP 재검증 — 문자열 검사만으로는 내부망 도메인을 못 거른다
    const parsed = new URL(url)
    const hostname = parsed.hostname.replace(/^\[|\]$/g, "")
    const addrs = await lookup(hostname, { all: true, verbatim: true })
    const bad = addrs.find((a) => isPrivateIp(a.address))
    if (bad) throw new Error(`webhook 대상이 내부 네트워크로 해석됩니다: ${hostname} → ${bad.address}`)
    // 검증한 주소로 바로 연결한다. 호스트 이름으로 다시 요청하면 DNS 를 한 번 더 풀어 다른 주소로 갈 수 있다
    const address = addrs[0]
    if (!address) throw new Error(`webhook DNS 결과가 없습니다: ${hostname}`)
    await postWebhookWithRetry(parsed, address, body)
  } catch (err) {
    process.stderr.write(`[kordoc watch] webhook 전송 실패(${fileName}): ${err instanceof Error ? err.message : String(err)}\n`)
  }
}

/** 다시 보낼 만한 연결 오류: 거부·끊김·기한 초과·경로 없음 */
const RETRYABLE_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ECONNABORTED", "EPIPE", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN"])

/**
 * @internal 웹훅 보내기. 응답이 2xx 가 아니면 실패다. 5xx 와 연결 오류는 delaysMs 간격으로 다시 보내고(처음 것 포함
 * delaysMs.length + 1 번), 4xx·TLS 오류 등은 바로 실패. 마지막 오류에 보낸 횟수를 붙여 던진다
 */
export async function postWebhookWithRetry(
  parsed: URL,
  address: { address: string; family: number },
  body: string,
  delaysMs: readonly number[] = WEBHOOK_RETRY_DELAYS_MS,
  timeoutMs: number = WEBHOOK_TIMEOUT_MS,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await postWebhookToAddress(parsed, address, body, timeoutMs)
      return
    } catch (err) {
      const { status, code } = err as { status?: number; code?: string }
      const retryable = status !== undefined ? status >= 500 : code !== undefined && RETRYABLE_CODES.has(code)
      if (!retryable || attempt >= delaysMs.length) {
        throw new Error(`${err instanceof Error ? err.message : String(err)} (${attempt + 1}번 보냄)`)
      }
      await new Promise(r => setTimeout(r, delaysMs[attempt]))
    }
  }
}

/**
 * @internal 검증한 DNS 주소로 연결하되 URL 의 Host 머리·TLS 이름은 그대로 둔다. 응답 상태 줄을 받으면 끝낸다. 2xx 가 아니면
 * status 를 단 오류로 실패, 몸통은 읽지 않고 닫는다. 연결부터 응답 머리까지 timeoutMs 전체 기한
 * (종전 req.setTimeout 은 유휴 시간만 재서 몸통을 3초마다 1바이트씩 흘리는 수신측에 끝없이 묶였다)
 */
export async function postWebhookToAddress(
  parsed: URL,
  address: { address: string; family: number },
  body: string,
  timeoutMs: number = WEBHOOK_TIMEOUT_MS,
): Promise<void> {
  const request = parsed.protocol === "https:" ? httpsRequest : httpRequest
  await new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const req = request(parsed, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
      lookup: (_host, options, callback) => {
        if (options.all) callback(null, [address])
        else callback(null, address.address, address.family)
      },
    }, (res) => {
      clearTimeout(timer)
      const status = res.statusCode ?? 0
      res.on("error", () => {}) // 닫으며 나는 끊김은 결과와 무관
      res.destroy()
      if (status >= 200 && status < 300) resolve()
      else reject(Object.assign(new Error(`webhook 응답 HTTP ${status}`), { status }))
    })
    timer = setTimeout(() => {
      req.destroy(Object.assign(new Error(`webhook 응답 시간 초과(${timeoutMs / 1000}초)`), { code: "ETIMEDOUT" }))
    }, timeoutMs)
    req.on("error", (err) => { clearTimeout(timer); reject(err) })
    req.end(body)
  })
}
