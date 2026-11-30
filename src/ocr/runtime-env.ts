/** ORT 1.29 POSIX telemetry must be disabled before native environment creation. */
export function disableOrtTelemetry(): void {
  if (typeof process !== "undefined" && process.env) process.env.ORT_DISABLE_TELEMETRY = "1"
}

/**
 * `KORDOC_ORT_PROVIDERS=auto` 일 때 플랫폼별로 시도할 GPU EP — 앞에서부터 세션을 만들어 보고, 안 되면 다음, 마지막은 CPU.
 * 공식 onnxruntime-node 바이너리 기준: Windows 는 DirectML·WebGPU, macOS 는 WebGPU, Linux x64 는 CUDA(설치 때 cuda12)·WebGPU.
 * Linux arm64 바이너리에는 GPU EP 가 없어 CUDA 로 직접 빌드한 바인딩이 있을 때만 붙는다.
 */
const AUTO_GPU_EPS: Record<string, readonly string[]> = {
  win32: ["dml", "webgpu"],
  darwin: ["webgpu"], // CoreML 은 입력 크기가 매번 달라 OCR 모델에서 CPU 보다 느리다
  "linux-x64": ["cuda", "webgpu"],
  "linux-arm64": ["cuda"],
}

/**
 * onnxruntime EP(execution provider) 후보 — 세션을 만들 때 앞에서부터 시도할 EP 목록들. 기본은 `[["cpu"]]`.
 * `KORDOC_ORT_PROVIDERS="cuda,cpu"` 처럼 쉼표로 직접 주거나 `auto` 로 플랫폼에 맞는 GPU EP 를 고른다.
 */
export function ortProviderCandidates(
  raw: string | undefined = typeof process !== "undefined" ? process.env?.KORDOC_ORT_PROVIDERS : undefined,
  platform: string = typeof process !== "undefined" ? process.platform : "",
  arch: string = typeof process !== "undefined" ? process.arch : "",
): string[][] {
  const list = (raw ?? "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean)
  if (list.length === 1 && list[0] === "auto") {
    const gpus = AUTO_GPU_EPS[platform] ?? AUTO_GPU_EPS[`${platform}-${arch}`] ?? []
    return [...gpus.map(ep => [ep, "cpu"]), ["cpu"]]
  }
  return [list.length > 0 ? list : ["cpu"]]
}

/** 지정한 EP 설정 — 오류 메시지용. 지정하지 않았으면 null */
export function ortProvidersSetting(): string | null {
  const raw = typeof process !== "undefined" ? process.env?.KORDOC_ORT_PROVIDERS?.trim() : undefined
  return raw ? raw : null
}

/**
 * EP 후보를 차례로 시도해 세션을 만든다 — 앞 후보가 실패하면 다음으로, 마지막 후보의 에러는 그대로 던진다.
 * DirectML 은 메모리 패턴 최적화를 켜 두면 세션 생성이 실패해 끈다.
 */
export async function createOrtSession<O extends object, S>(create: (opts: O) => Promise<S>, opts: O): Promise<S> {
  const candidates = ortProviderCandidates()
  for (let i = 0; ; i++) {
    const eps = candidates[i]
    const dml = eps.includes("dml") ? { enableMemPattern: false, executionMode: "sequential" } : {}
    try {
      return await create({ ...opts, ...dml, executionProviders: eps })
    } catch (e) {
      if (i >= candidates.length - 1) throw e
    }
  }
}
