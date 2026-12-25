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
 * 모델 계산에 쓸 CPU 스레드 수(`KORDOC_ORT_THREADS`, 1 이상의 정수). 안 주거나 다른 값이면 onnxruntime 기본값(물리 코어 수)이다.
 * 문서를 여러 프로세스로 나눠 읽거나 뒤에서 돌릴 때 CPU 를 덜 쓰게 한다.
 */
export function ortThreads(
  raw: string | undefined = typeof process !== "undefined" ? process.env?.KORDOC_ORT_THREADS : undefined,
): number | undefined {
  return positiveInt(raw)
}

/** MLX 가 깔린 파이썬의 경로(`KORDOC_MLX_PYTHON`). 주면 맥(arm64) GPU 를 MLX 로 쓴다 (mlx-worker.ts) */
export function mlxPython(raw: string | undefined = typeof process !== "undefined" ? process.env?.KORDOC_MLX_PYTHON : undefined): string | undefined {
  return raw?.trim() || undefined
}

/**
 * OCR 이 쪽 하나에 쓰는 제한 시간(ms). `KORDOC_OCR_PAGE_TIMEOUT_SEC`(초)를 주면 기본값 대신 쓴다. 우선순위를 낮춰 뒤에서
 * 돌리면 같은 쪽도 몇 배가 걸려, 기본값으로는 멀쩡한 쪽을 건너뛴다.
 */
export function ocrPageTimeoutMs(
  defaultMs: number,
  raw: string | undefined = typeof process !== "undefined" ? process.env?.KORDOC_OCR_PAGE_TIMEOUT_SEC : undefined,
): number {
  const sec = positiveInt(raw)
  return sec ? sec * 1000 : defaultMs
}

const positiveInt = (raw: string | undefined): number | undefined => /^\s*[1-9]\d{0,4}\s*$/.test(raw ?? "") ? Number(raw) : undefined

/**
 * 할 일이 없는 계산 스레드를 재운다. onnxruntime 기본값은 일감이 올 때까지 CPU 를 돌리며 기다려(spinning), 수식 OCR 이 걸린
 * 시간의 다섯 배 넘는 CPU 를 썼다. 끄면 결과와 걸린 시간은 거의 같고 CPU 는 절반이다. onnxruntime 설정 설명
 * (onnxruntime_session_options_config_keys.h)도 사용자 기기에서 도는 작업은 꺼 두는 쪽을 기본으로 삼는다
 */
export const NO_SPINNING = { session: { intra_op: { allow_spinning: "0" } } }

/**
 * EP 후보를 차례로 시도해 세션을 만든다 — 앞 후보가 실패하면 다음으로, 마지막 후보의 에러는 그대로 던진다.
 * DirectML 은 메모리 패턴 최적화를 켜 두면 세션 생성이 실패해 끈다. 부르는 쪽이 스레드 수를 주면 그 값이 환경 변수보다 앞선다.
 */
export async function createOrtSession<O extends object, S>(create: (opts: O) => Promise<S>, opts: O): Promise<S> {
  const threads = ortThreads()
  opts = { extra: NO_SPINNING, ...(threads ? { intraOpNumThreads: threads } : {}), ...opts }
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
