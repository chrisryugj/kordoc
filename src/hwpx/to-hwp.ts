/**
 * HWPX → HWP 5.0 (바이너리). kordoc 이 만든 HWPX 를 rhwp(@rhwp/core WASM)로 옮긴다.
 * @rhwp/core 는 optional peer dep(풀면 32MB) — 없으면 KordocError(조치 안내).
 *
 * rhwp 변환은 동기 wasm 이라 도는 동안 이벤트 루프를 막는다. 큰 문서에서 초선형이라(원고 6만 자 17.8초, 12만 자 200초 넘음)
 * 서버(MCP)가 통째로 멈추고 시간 상한 타이머도 못 돌았다. `worker: true` 면 worker 스레드에서 돌리고, 시간 상한·취소 신호에
 * 스레드를 끝낸다(MCP·CLI 경로). 라이브러리 기본은 종전처럼 같은 스레드다
 */

import { Worker } from "node:worker_threads"
import JSZip from "jszip"
import { KordocError, PASSWORD_OPTION_HINT } from "../utils.js"
import { assertNotLockedHwpx } from "./crypto.js"
import { readZipEntry } from "./parser-shared.js"
import { resolveSectionPaths } from "./zip-sections.js"
import { loadRhwp, loadRhwpWorkerAssets, type RhwpWorkerAssets } from "./rhwp.js"

export interface HwpxToHwpOptions {
  /** HWP 로 옮기며 빠진 내용(rhwp 손실 보고)을 여기에 더한다 */
  warnings?: string[]
  /** worker 스레드에서 옮긴다(이벤트 루프를 막지 않는다). 기본 false: 같은 스레드 */
  worker?: boolean
  /** worker 시간 상한(밀리초). 넘으면 스레드를 끝내고 KordocError */
  timeoutMs?: number
  /** worker 를 끝낼 취소 신호(MCP 요청 취소·도구 시간 상한) */
  signal?: AbortSignal
}

const LOSS_LABEL: Record<string, string> = {
  binaryContentEmptied: "첨부 내용 비움",
  controlOmitted: "개체 빠짐",
  metadataReduced: "속성 줄어듦",
}

const MISSING = "HWP 저장에는 @rhwp/core 가 필요합니다 (npm install @rhwp/core). HWPX 는 없이 됩니다"

/** worker 에 넘길 rhwp 모듈 주소와 컴파일한 wasm (rhwp.ts, 차트 그림 조판과 함께 쓴다) */
async function loadWorkerAssets(): Promise<RhwpWorkerAssets> {
  const assets = await loadRhwpWorkerAssets()
  if (!assets) throw new KordocError(MISSING)
  return assets
}

/** worker 스레드 본문(eval, CommonJS): rhwp 를 열어 한 문서를 옮기고 바이트와 손실 보고를 돌려준다 */
const WORKER_SRC = `
const { parentPort, workerData } = require("node:worker_threads")
;(async () => {
  try {
    const rhwp = await import(workerData.url)
    await rhwp.default({ module_or_path: workerData.module })
    const doc = new rhwp.HwpDocument(workerData.hwpx)
    try {
      const out = doc.exportHwpWithReport()
      try {
        const loss = out.contentLoss()
        parentPort.postMessage({ loss, bytes: out.takeBytes() })
      } finally { out.free() }
    } finally { doc.free() }
  } catch (e) {
    parentPort.postMessage({ error: String((e && e.message) || e) })
  }
})()
`

async function convertInWorker(hwpx: Uint8Array, options: HwpxToHwpOptions): Promise<{ loss: string; bytes: Uint8Array }> {
  const { url, module } = await loadWorkerAssets()
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) return reject(new KordocError("HWP 변환을 멈췄습니다 (요청 취소)"))
    const worker = new Worker(WORKER_SRC, { eval: true, workerData: { url, module, hwpx } })
    let done = false
    let timer: NodeJS.Timeout | undefined
    const finish = (settle: () => void): void => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      options.signal?.removeEventListener("abort", onAbort)
      void worker.terminate()
      settle()
    }
    const onAbort = (): void => finish(() => reject(new KordocError("HWP 변환을 멈췄습니다 (요청 취소)")))
    if (options.timeoutMs) {
      const s = Math.round(options.timeoutMs / 1000)
      timer = setTimeout(() => finish(() => reject(new KordocError(`HWP 변환이 시간 상한(${s}초)을 넘어 멈췄습니다. 문서를 나눠 저장하거나 HWPX 로 저장하세요`))), options.timeoutMs)
    }
    options.signal?.addEventListener("abort", onAbort, { once: true })
    worker.once("message", (m: { error?: string; loss?: string; bytes?: Uint8Array }) =>
      finish(() => (m.error !== undefined ? reject(new Error(m.error)) : resolve({ loss: m.loss!, bytes: m.bytes! }))))
    worker.once("error", (e) => finish(() => reject(e)))
    worker.once("exit", (code) => finish(() => reject(new KordocError(`HWP 변환 스레드가 결과 없이 끝났습니다 (코드 ${code})`))))
  })
}

function pushLosses(lossJson: string, options?: HwpxToHwpOptions): void {
  const losses = (JSON.parse(lossJson) as { losses?: { code?: string; subject?: string }[] }).losses ?? []
  if (losses.length && options?.warnings) {
    const kinds = [...new Set(losses.map((l) => `${LOSS_LABEL[l.code ?? ""] ?? l.code}${l.subject ? `(${l.subject})` : ""}`))]
    options.warnings.push(`HWP 로 옮기며 빠진 내용 ${losses.length}건: ${kinds.join(", ")}`)
  }
}

const ONE_COLUMN = '<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>'

/**
 * rhwp 가 경고 없이 빠뜨리는 세 경우를 옮기기 전에 고친다. 머리(header.xml)의 구역 수 secCnt 가 실제보다 적으면 뒤 구역이 통째로 빠지고(한글도
 * 적힌 수만큼만 읽는다. 옛 rhwp 가 저장한 여러 구역 문서가 이렇다), 단 정의 colPr 가 하나도 없는 구역은 용지·여백이 기본값이 된다. 배분·평행 다단은
 * 한컴 공개 OWPML 정의의 이름(BALANCED_NEWSPAPER·PARALLEL)을 rhwp 0.9.0 이 모르고 일반 다단으로 옮긴다: rhwp 가 읽는 이름으로 바꿔 넘긴다.
 * 고칠 것이 없거나 읽지 못하는 ZIP 이면 받은 바이트 그대로 넘긴다(오류는 rhwp 가 낸다)
 */
async function repairForRhwp(data: Uint8Array): Promise<Uint8Array> {
  try {
    const zip = await JSZip.loadAsync(data)
    const paths = await resolveSectionPaths(zip)
    let changed = false
    const edit = async (file: JSZip.JSZipObject | null, fix: (xml: string) => string): Promise<void> => {
      if (!file) return
      const xml = await readZipEntry(file, "text"), fixed = fix(xml)
      if (fixed === xml) return
      zip.file(file.name, Buffer.from(fixed, "utf8"))
      changed = true
    }
    await edit(zip.file("Contents/header.xml"), xml => xml.replace(/(<hh:head\b[^>]*\bsecCnt=")(\d+)/, (all, lead: string, n: string) => Number(n) < paths.length ? lead + paths.length : all))
    for (const path of paths) await edit(zip.file(path), xml => xml.includes("<hp:colPr")
      ? xml.replace(/(<hp:colPr\b[^>]*\btype=")(BALANCED_NEWSPAPER|PARALLEL)(?=")/g, (_, lead: string, type: string) => lead + (type === "PARALLEL" ? "Parallel" : "BalancedNewspaper"))
      : xml.replace("</hp:secPr>", `</hp:secPr>${ONE_COLUMN}`))
    return changed ? await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }) : data
  } catch {
    return data
  }
}

export async function hwpxToHwp(hwpx: Uint8Array | ArrayBuffer, options?: HwpxToHwpOptions): Promise<Uint8Array> {
  const src = hwpx instanceof Uint8Array ? hwpx : new Uint8Array(hwpx)
  // 이 함수는 열기 암호를 받지 않는다. rhwp 에 넘기면 rhwp 함수 이름을 안내하는 오류로 끝난다
  await assertNotLockedHwpx(src).catch((e: Error) => { throw new KordocError(e.message.replace(PASSWORD_OPTION_HINT, "한글에서 암호를 해제해 저장한 사본으로 다시 시도하세요.")) })
  const data = await repairForRhwp(src)
  if (options?.worker) {
    const { loss, bytes } = await convertInWorker(data, options)
    pushLosses(loss, options)
    return bytes
  }
  const rhwp = await loadRhwp()
  if (!rhwp) throw new KordocError(MISSING)
  let doc: InstanceType<typeof rhwp.HwpDocument> | undefined
  try {
    doc = new rhwp.HwpDocument(data)
    const out = doc.exportHwpWithReport()
    try {
      pushLosses(out.contentLoss(), options)
      return out.takeBytes()
    } finally {
      out.free()
    }
  } catch (e) {
    // wasm 은 Error 가 아니라 문자열을 던져 받는 쪽의 message 가 비었다. worker 경로처럼 Error 로 바꾼다
    throw e instanceof Error ? e : new Error(String(e))
  } finally {
    doc?.free()
  }
}
