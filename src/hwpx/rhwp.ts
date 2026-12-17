import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"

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
