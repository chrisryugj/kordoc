import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"

let loading: Promise<typeof import("@rhwp/core") | null> | undefined

export function loadRhwp(): Promise<typeof import("@rhwp/core") | null> {
  return loading ??= (async () => {
    const rhwp = await import("@rhwp/core").catch(() => null)
    if (!rhwp) {
      loading = undefined
      return null
    }
    // 패키지의 WASM 을 직접 넘겨 기본 fetch 경로에 들어가지 않는다.
    await rhwp.default({ module_or_path: await readFile(createRequire(import.meta.url).resolve("@rhwp/core/rhwp_bg.wasm")) })
    return rhwp
  })().catch(err => {
    loading = undefined
    throw err
  })
}

/** worker 스레드에 넘길 rhwp 모듈 주소와 한 번 컴파일한 wasm(스레드마다 다시 컴파일하지 않는다). @rhwp/core 가 없으면 null */
export interface RhwpWorkerAssets { url: string; module?: WebAssembly.Module }

let workerAssets: Promise<RhwpWorkerAssets | null> | undefined

export function loadRhwpWorkerAssets(): Promise<RhwpWorkerAssets | null> {
  return workerAssets ??= (async () => {
    const req = createRequire(import.meta.url)
    let entry: string, wasmPath: string
    try {
      entry = req.resolve("@rhwp/core")
      wasmPath = req.resolve("@rhwp/core/rhwp_bg.wasm")
    } catch {
      workerAssets = undefined
      return null
    }
    return { url: pathToFileURL(entry).href, module: await WebAssembly.compile(new Uint8Array(await readFile(wasmPath))) }
  })().catch(err => {
    workerAssets = undefined
    throw err
  })
}
