/**
 * 수식 OCR 모델 자동 다운로드 + SHA-256 검증
 *
 * 캐시 위치: `~/.cache/kordoc/models/pix2text/`
 * 총 ~155MB (MFD 44MB + MFR encoder 87MB + MFR decoder 30MB + tokenizer 40KB)
 *
 * HF URL + SHA 는 Docufinder archive/rust-formula-ocr-wip 에서 검증 완료됨.
 * 모델 버전 갱신 시 URL + SHA 를 함께 갱신해야 한다.
 */

import { createHash } from "crypto"
import { createReadStream } from "fs"
import { mkdir, stat, unlink, rename } from "fs/promises"
import { createWriteStream } from "fs"
import { homedir } from "os"
import { join, dirname } from "path"
import { pipeline } from "stream/promises"
import { Readable } from "stream"
import { assertNetworkAllowed } from "../../shared/offline.js"
import { KordocError } from "../../utils.js"
import { cleanupModelDownloadPartials, modelDownloadPartialPath } from "./model-partials.js"

export interface ModelSpec {
  name: string
  filename: string
  url: string
  sha256: string
  sizeMb: number
  /** 폐쇄망 차단 안내 — 없으면 models --export/--import 안내 */
  offlineHint?: string
}

/** 모델 스펙 (SHA-256 은 실제 다운로드로 검증됨 — 변경 금지) */
export const MFD_MODEL: ModelSpec = {
  name: "Pix2Text MFD",
  filename: "mfd.onnx",
  url: "https://huggingface.co/breezedeus/pix2text-mfd/resolve/main/mfd-v20240618.onnx",
  sha256: "51a8854743b17ae654729af8db82a630c1ccfa06debf4856c8b28055f87d02c1",
  sizeMb: 42,
}

export const MFR_ENCODER_MODEL: ModelSpec = {
  name: "Pix2Text MFR encoder",
  filename: "encoder_model.onnx",
  url: "https://huggingface.co/breezedeus/pix2text-mfr/resolve/main/encoder_model.onnx",
  sha256: "bd8d5c322792e9ec45793af5569e9748f82a3d728a9e00213dbfc56c1486f37d",
  sizeMb: 87,
}

export const MFR_DECODER_MODEL: ModelSpec = {
  name: "Pix2Text MFR decoder",
  filename: "decoder_model.onnx",
  url: "https://huggingface.co/breezedeus/pix2text-mfr/resolve/main/decoder_model.onnx",
  sha256: "fd0f92d7a012f3dae41e1ac79421aea0ea888b5a66cb3f9a004e424f82f3daed",
  sizeMb: 30,
}

export const MFR_TOKENIZER: ModelSpec = {
  name: "Pix2Text MFR tokenizer",
  filename: "tokenizer.json",
  url: "https://huggingface.co/breezedeus/pix2text-mfr/resolve/main/tokenizer.json",
  sha256: "3e2ab757277d22639bec28c9d7972e352d3d1dba223051fa674002dc5ab64df3",
  sizeMb: 1,
}

export const ALL_FORMULA_MODELS: ReadonlyArray<ModelSpec> = [
  MFD_MODEL,
  MFR_ENCODER_MODEL,
  MFR_DECODER_MODEL,
  MFR_TOKENIZER,
]

/**
 * 모델 캐시 하위 디렉토리 경로. 환경 변수 `KORDOC_MODEL_CACHE` 가 설정되면
 * 해당 경로를 우선 사용, 없으면 `~/.cache/kordoc/models/<subdir>/`.
 * (수식 OCR 외 텍스트 OCR 등 다른 모델군도 공용 — subdir 로 격리)
 */
export function getModelsDir(subdir: string): string {
  const override = process.env.KORDOC_MODEL_CACHE
  if (override && override.trim()) {
    return join(override, subdir)
  }
  return join(homedir(), ".cache", "kordoc", "models", subdir)
}

export function getFormulaModelsDir(): string {
  return getModelsDir("pix2text")
}

export interface ModelStatus {
  spec: ModelSpec
  localPath: string
  exists: boolean
  /** SHA 검증까지 끝났는가 (exists && valid) */
  verified: boolean
  /** 검증 실패 시 이유 */
  invalidReason?: string
}

/** 지정 모델군의 존재/유효성 상태 반환 (다운로드 없이 확인만) */
export async function getModelStatusIn(dir: string, specs: ReadonlyArray<ModelSpec>): Promise<ModelStatus[]> {
  const result: ModelStatus[] = []
  for (const spec of specs) {
    const localPath = join(dir, spec.filename)
    let exists = false
    try {
      const s = await stat(localPath)
      exists = s.isFile() && s.size > 0
    } catch {
      exists = false
    }
    if (!exists) {
      result.push({ spec, localPath, exists: false, verified: false })
      continue
    }
    try {
      const actual = await sha256OfFile(localPath)
      if (actual === spec.sha256) {
        result.push({ spec, localPath, exists: true, verified: true })
      } else {
        result.push({
          spec,
          localPath,
          exists: true,
          verified: false,
          invalidReason: `SHA256 mismatch: expected ${spec.sha256}, got ${actual}`,
        })
      }
    } catch (e) {
      result.push({
        spec,
        localPath,
        exists: true,
        verified: false,
        invalidReason: `SHA compute failed: ${(e as Error).message}`,
      })
    }
  }
  return result
}

/** 모든 수식 모델의 존재/유효성 상태 반환 (다운로드 없이 확인만) */
export async function getFormulaModelStatus(): Promise<ModelStatus[]> {
  return getModelStatusIn(getFormulaModelsDir(), ALL_FORMULA_MODELS)
}

export interface DownloadProgress {
  spec: ModelSpec
  /** 현재까지 다운로드한 바이트 */
  downloaded: number
  /** 전체 바이트 (알 수 있으면) */
  total: number | null
  /** "download" | "verify" | "done" | "skip" */
  phase: "download" | "verify" | "done" | "skip" | "error"
  message?: string
}

export type ProgressHandler = (p: DownloadProgress) => void

/**
 * 지정 모델군을 다운로드/검증한다.
 * - 이미 있고 SHA 일치 → skip
 * - 없음 → 다운로드 후 SHA 검증. 실패 시 파일 삭제.
 */
export async function ensureModelsIn(dir: string, specs: ReadonlyArray<ModelSpec>, onProgress?: ProgressHandler, opts?: { stallMs?: number }): Promise<void> {
  await mkdir(dir, { recursive: true })

  for (const spec of specs) {
    const localPath = join(dir, spec.filename)
    await cleanupModelDownloadPartials(localPath)

    if (await isExistingValid(localPath, spec.sha256)) {
      onProgress?.({
        spec,
        downloaded: 0,
        total: null,
        phase: "skip",
        message: "이미 존재 + SHA 일치",
      })
      continue
    }

    // Keep the destination until atomic replacement; another process may have
    // finished a valid download since our initial check.
    await downloadToFile(spec, localPath, onProgress, opts?.stallMs)
  }
}

/** 진행 중인 캐시 모델 준비(경로 → 일). 같은 파일을 동시에 준비하는 호출은 이것을 같이 기다린다(parse 둘이 det 를 두 번 받으러 갔다) */
const inFlight = new Map<string, Promise<void>>()

/**
 * 캐시 모델 준비(검증·받기). 이 프로세스에서 SHA-256 을 확인한 파일(크기·수정 시각이 같으면)은 다시 해시하지 않고, 같은 파일을
 * 준비하는 중이면 그 일을 같이 기다린다. 수식 모델 155MB 를 부를 때마다 다시 해시했다
 */
export async function ensureCachedModels(dir: string, specs: ReadonlyArray<ModelSpec>, onProgress?: ProgressHandler): Promise<void> {
  for (const spec of specs) {
    const path = join(dir, spec.filename)
    const stamp = await fileStamp(path), seen = checkedInProcess.get(path)
    if (stamp && seen?.valid && seen.stamp === stamp) continue
    let p = inFlight.get(path)
    if (!p) {
      p = (async () => {
        await ensureModelsIn(dir, [spec], onProgress)
        const s = await fileStamp(path)
        if (s) checkedInProcess.set(path, { stamp: s, valid: true })
      })().finally(() => inFlight.delete(path))
      inFlight.set(path, p)
    }
    await p
  }
}

/** 필요한 모든 수식 모델을 다운로드/검증한다(프로세스에서 확인한 파일은 다시 해시하지 않는다). */
export async function ensureFormulaModels(onProgress?: ProgressHandler): Promise<void> {
  return ensureCachedModels(getFormulaModelsDir(), ALL_FORMULA_MODELS, onProgress)
}

/** 단일 모델만 확인/다운로드 (진단 UI 에서 개별 상태 새로고침용) */
export async function ensureSingleModel(spec: ModelSpec, onProgress?: ProgressHandler): Promise<void> {
  const dir = getFormulaModelsDir()
  await mkdir(dir, { recursive: true })
  const localPath = join(dir, spec.filename)
  await cleanupModelDownloadPartials(localPath)
  if (await isExistingValid(localPath, spec.sha256)) {
    onProgress?.({ spec, downloaded: 0, total: null, phase: "skip" })
    return
  }
  await downloadToFile(spec, localPath, onProgress)
}

/** 이 프로세스에서 SHA-256 을 확인한 캐시 파일(경로 → 크기:수정 시각과 맞았나). 깨진 파일도 기억해 자동 OCR 이 파싱마다 다시 해시하지 않는다 */
const checkedInProcess = new Map<string, { stamp: string; valid: boolean }>()
const fileStamp = async (path: string): Promise<string | null> => {
  try { const st = await stat(path); return st.isFile() && st.size > 0 ? `${st.size}:${st.mtimeMs}` : null } catch { return null }
}

/** 캐시의 모델 파일이 있고 SHA-256 이 맞나. 받지 않는다(자동 OCR). 같은 파일(크기·수정 시각)은 프로세스에서 한 번만 해시한다 */
export async function cachedModelValid(dir: string, spec: ModelSpec): Promise<boolean> {
  const path = join(dir, spec.filename)
  const stamp = await fileStamp(path)
  if (!stamp) return false
  const seen = checkedInProcess.get(path)
  if (seen?.stamp === stamp) return seen.valid
  const valid = await isExistingValid(path, spec.sha256)
  checkedInProcess.set(path, { stamp, valid })
  return valid
}

async function isExistingValid(localPath: string, sha256Expected: string): Promise<boolean> {
  try {
    const s = await stat(localPath)
    if (!s.isFile() || s.size === 0) return false
  } catch {
    return false
  }
  try {
    const actual = await sha256OfFile(localPath)
    return actual === sha256Expected
  } catch {
    return false
  }
}

/** 받은 바이트가 이 시간(ms) 동안 없으면 받기를 끊는다(응답 전 기다림 포함). 손글씨 rec 받기는 쪽 제한 시간 밖에서 기다리므로 끝이 있어야 한다 */
export const MODEL_STALL_MS = 60_000

/** 오류 사유 코드(ENOTFOUND·ECONNREFUSED·ENOSPC 등). 경로·주소는 싣지 않는다 */
function errCode(e: unknown): string {
  const o = e as { code?: unknown; cause?: { code?: unknown } } | null
  const code = typeof o?.code === "string" ? o.code : typeof o?.cause?.code === "string" ? o.cause.code : ""
  return code ? ` ${code}` : ""
}

async function downloadToFile(
  spec: ModelSpec,
  localPath: string,
  onProgress?: ProgressHandler,
  stallMs = MODEL_STALL_MS,
): Promise<void> {
  // 폐쇄망 모드에서는 요청 자체를 보내지 않는다 (사이드로드 안내로 대체)
  assertNetworkAllowed(
    `${spec.name} 모델 다운로드`,
    spec.offlineHint ?? "온라인 PC에서 `kordoc models --export <디렉토리>` 로 내보낸 뒤 이 PC에서 `kordoc models --import <디렉토리>` 하거나, KORDOC_MODEL_CACHE 로 모델 캐시 경로를 지정하세요",
  )
  // 실패는 KordocError "모델 받기 실패(사유)" 로: 사용자 문장에 전체 주소는 넣지 않고 호스트 이름만. 종전엔 일반 Error 에 주소가
  // 그대로 실리거나 fetch 의 영어 원문("fetch failed")이 나갔고, 이미지 입력은 원인 없이 "문서 처리 중 오류" 로 가려졌다
  let host = "모델 서버"
  try { host = new URL(spec.url).host } catch { /* 스펙 주소는 늘 올바르다 */ }
  const fail = (why: string) => new KordocError(`${spec.name} 모델 받기 실패(${why})`)

  // 먼저 .part 로 받고 검증 후 rename — 중단된 다운로드가 "정상 파일"로 오인되는 걸 방지
  // Batch workers may download the same missing model concurrently. Never share
  // a partial file: only a fully verified download is atomically published.
  const partPath = modelDownloadPartialPath(localPath)
  await mkdir(dirname(localPath), { recursive: true })

  // 받기가 멈추면(받은 바이트 없이 stallMs) 끊는다. 신호를 듣지 않는 fetch 도 끝나게 경쟁시킨다
  const ac = new AbortController()
  const stalled = fail(`${host} ${Math.round(stallMs / 1000)}초 동안 응답 없음`)
  let timer: NodeJS.Timeout | undefined
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => ac.abort(stalled), stallMs) }
  const aborted = new Promise<never>((_, reject) => ac.signal.addEventListener("abort", () => reject(stalled), { once: true }))
  aborted.catch(() => {})

  try {
    arm()
    let resp: Response
    try {
      resp = await Promise.race([
        fetch(spec.url, {
          headers: {
            // HF CDN 은 UA 없으면 가끔 403 을 뱉는다
            "User-Agent": "kordoc-formula-ocr/1.0 (+https://github.com/chrisryugj/kordoc)",
          },
          signal: ac.signal,
        }),
        aborted,
      ])
    } catch (e) {
      throw e instanceof KordocError ? e : fail(`${host} 연결 실패${errCode(e)}`)
    }
    if (!resp.ok || !resp.body) {
      throw fail(`${host} HTTP ${resp.status}${resp.statusText ? ` ${resp.statusText}` : ""}`)
    }

    const lenHeader = resp.headers.get("content-length")
    const total = lenHeader ? Number.parseInt(lenHeader, 10) : null
    let downloaded = 0

    // 크기 상한 — SHA-256 은 다 받은 뒤 검증하므로, 받는 동안 응답이 끝없이 이어지면 디스크가 찬다
    const maxBytes = Math.max(spec.sizeMb * 1.5, spec.sizeMb + 8) * 1024 * 1024
    const ws = createWriteStream(partPath)
    try {
      const reader = Readable.fromWeb(resp.body as unknown as import("stream/web").ReadableStream)
      ac.signal.addEventListener("abort", () => reader.destroy(stalled), { once: true })
      reader.on("data", (chunk: Buffer | Uint8Array) => {
        arm()
        downloaded += chunk.length
        if (downloaded > maxBytes) reader.destroy(fail(`응답이 예상 크기 ${spec.sizeMb}MB 를 크게 넘음`))
        onProgress?.({
          spec,
          downloaded,
          total,
          phase: "download",
        })
      })
      await pipeline(reader, ws)
    } catch (e) {
      if (e instanceof KordocError) throw e
      if (ac.signal.aborted) throw stalled
      // 받는 중 끊긴 연결·디스크 쓰기 실패(코드로 가린다: ECONNRESET·ENOSPC 등)
      throw fail(`받는 중 중단${errCode(e)}`)
    } finally {
      clearTimeout(timer)
    }

    onProgress?.({
      spec,
      downloaded,
      total,
      phase: "verify",
    })

    // SHA 검증
    let actual: string
    try {
      actual = await sha256OfFile(partPath)
    } catch (e) {
      throw fail(`받은 파일 검증 실패${errCode(e)}`)
    }

    if (actual !== spec.sha256) {
      // "SHA256 mismatch" 는 그대로 둔다(로그·시험이 이 말로 찾는다)
      throw fail("받은 파일 SHA256 mismatch: 주소의 파일이 바뀌었거나 전송 중 손상")
    }

    try {
      await rename(partPath, localPath)
    } catch (err) {
      // Windows may refuse replacement while another downloader reads the completed file.
      if (!await isExistingValid(localPath, spec.sha256)) throw fail(`저장 실패${errCode(err)}`)
    }
    onProgress?.({
      spec,
      downloaded,
      total,
      phase: "done",
    })
  } finally {
    clearTimeout(timer)
    // Successful rename already removed this path. Process termination bypasses
    // finally; the next ensure call reclaims it only after proving the owner dead.
    try { await unlink(partPath) } catch { /* Preserve the original outcome. */ }
  }
}

async function sha256OfFile(p: string): Promise<string> {
  const h = createHash("sha256")
  const stream = createReadStream(p)
  await pipeline(stream, async function* (src) {
    for await (const chunk of src) {
      h.update(chunk)
      // yield 안 함 (소비만)
    }
  })
  return h.digest("hex")
}
