import { after, before, describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createOrtSession, ocrPageTimeoutMs, ortProviderCandidates, ortThreads } from "../src/ocr/runtime-env.js"

let fixture: string
const engineUrl = new URL("../src/ocr/engine.ts", import.meta.url).href
const formulaUrl = new URL("../src/pdf/formula/pipeline.ts", import.meta.url).href
const cwd = fileURLToPath(new URL("..", import.meta.url))

before(async () => {
  fixture = await mkdtemp(join(tmpdir(), "kordoc-ort-providers-"))
  await mkdir(join(fixture, "ppocr"))
  await mkdir(join(fixture, "pix2text"))
  await writeFile(join(fixture, "ppocr", "rec_korean.yml"), "character_dict:\n- A\n")
  await writeFile(join(fixture, "pix2text", "tokenizer.json"), "{}")
  const modules = {
    "onnxruntime-node": `
      export const InferenceSession = { async create(_model, opts) {
        (globalThis.providers ??= []).push(opts.executionProviders);
        (globalThis.memPattern ??= []).push(opts.enableMemPattern);
        if (opts.executionProviders.includes("bogus")) throw new Error("unsupported EP: bogus");
        if (globalThis.gpuMissing && opts.executionProviders[0] !== "cpu") throw new Error("backend not found");
        return { async release() {} };
      } };
    `,
    "@huggingface/tokenizers": "export class Tokenizer {}",
    "sharp": "export default function sharp() { throw new Error('unexpected image inference'); }",
  }
  await writeFile(join(fixture, "loader.mjs"), `
    const modules = ${JSON.stringify(modules)};
    export async function resolve(specifier, context, nextResolve) {
      if (Object.hasOwn(modules, specifier)) return { url: "data:text/javascript," + encodeURIComponent(modules[specifier]), shortCircuit: true };
      return nextResolve(specifier, context);
    }
  `)
  await writeFile(join(fixture, "register.mjs"), "import {register} from 'node:module'; register(new URL('./loader.mjs', import.meta.url));")
})
after(async () => { if (fixture) await rm(fixture, { recursive: true, force: true }) })

function child(script: string, providers: string | undefined): ReturnType<typeof spawnSync> {
  const env: NodeJS.ProcessEnv = { ...process.env, KORDOC_MODEL_CACHE: fixture }
  if (providers === undefined) delete env.KORDOC_ORT_PROVIDERS
  else env.KORDOC_ORT_PROVIDERS = providers
  return spawnSync(process.execPath, ["--import", "tsx", "--import", pathToFileURL(join(fixture, "register.mjs")).href, "--input-type=module", "--eval", script], {
    cwd, env, encoding: "utf8", timeout: 15_000,
  })
}

describe("KORDOC_ORT_PROVIDERS", () => {
  it("parses the setting into EP lists to try in order", () => {
    assert.deepEqual(ortProviderCandidates(undefined), [["cpu"]])
    assert.deepEqual(ortProviderCandidates(" , "), [["cpu"]])
    assert.deepEqual(ortProviderCandidates(" CUDA, cpu "), [["cuda", "cpu"]])
    assert.deepEqual(ortProviderCandidates("auto", "win32", "x64"), [["dml", "cpu"], ["webgpu", "cpu"], ["cpu"]])
    assert.deepEqual(ortProviderCandidates("auto", "win32", "arm64"), [["dml", "cpu"], ["webgpu", "cpu"], ["cpu"]])
    assert.deepEqual(ortProviderCandidates("auto", "darwin", "arm64"), [["webgpu", "cpu"], ["cpu"]])
    assert.deepEqual(ortProviderCandidates("AUTO", "linux", "x64"), [["cuda", "cpu"], ["webgpu", "cpu"], ["cpu"]])
    assert.deepEqual(ortProviderCandidates("auto", "linux", "arm64"), [["cuda", "cpu"], ["cpu"]])
    assert.deepEqual(ortProviderCandidates("auto", "freebsd", "x64"), [["cpu"]])
  })

  // EP 를 지정하면 OCR 은 줄 인식까지 이 스레드의 세션 둘로 돌고, 지정하지 않으면 검출만 여기서 돌고 줄 인식은 워커가 맡는다
  for (const [kind, className, unset] of [["ocr", "OcrEngine", 1], ["formula", "FormulaPipeline", 3]] as const) {
    for (const [env, expected] of [[undefined, ["cpu"]], ["cuda,cpu", ["cuda", "cpu"]]] as const) {
      const sessions = env ? (kind === "ocr" ? 2 : 3) : unset
      it(`${kind} sessions use ${expected.join(",")} when KORDOC_ORT_PROVIDERS=${env ?? "unset"}`, () => {
        const url = kind === "ocr" ? engineUrl : formulaUrl
        const result = child(`
          import assert from "node:assert/strict";
          const {${className}} = await import(${JSON.stringify(url)});
          const engine = await ${className}.create();
          assert.deepEqual(globalThis.providers, Array(${sessions}).fill(${JSON.stringify(expected)}));
          await engine.destroy();
        `, env)
        assert.equal(result.status, 0, String(result.stderr))
      })
    }
  }

  it("names the EP when a built-in OCR model session cannot be created with it", () => {
    const result = child(`
      import assert from "node:assert/strict";
      const {OcrEngine} = await import(${JSON.stringify(engineUrl)});
      await assert.rejects(OcrEngine.create(), (e) => e.name === "KordocError" && e.message.includes("bogus"));
    `, "bogus")
    assert.equal(result.status, 0, String(result.stderr))
  })

  it("falls back to CPU under auto when no GPU EP can be created", () => {
    const result = child(`
      import assert from "node:assert/strict";
      globalThis.gpuMissing = true;
      const {OcrEngine} = await import(${JSON.stringify(engineUrl)});
      const engine = await OcrEngine.create();
      assert.deepEqual(globalThis.providers.at(-1), ["cpu"]);
      assert.ok(globalThis.providers.length > 2);
      await engine.destroy();
    `, "auto")
    assert.equal(result.status, 0, String(result.stderr))
  })

  it("turns off the memory pattern for DirectML", () => {
    const result = child(`
      import assert from "node:assert/strict";
      const {OcrEngine} = await import(${JSON.stringify(engineUrl)});
      const engine = await OcrEngine.create();
      assert.deepEqual(globalThis.memPattern, [false, false]);
      await engine.destroy();
    `, "dml,cpu")
    assert.equal(result.status, 0, String(result.stderr))
  })
})

describe("idle inference threads", () => {
  it("sleep instead of spinning, in every session", async () => {
    const opts = await createOrtSession(async (o: { extra?: unknown }) => o, {})
    assert.deepEqual(opts.extra, { session: { intra_op: { allow_spinning: "0" } } })
  })
})

describe("KORDOC_OCR_PAGE_TIMEOUT_SEC", () => {
  it("replaces the default page limit with a positive number of seconds", () => {
    assert.equal(ocrPageTimeoutMs(60_000, "300"), 300_000)
    for (const v of [undefined, "", "0", "-5", "90s"]) assert.equal(ocrPageTimeoutMs(60_000, v), 60_000)
  })
})

describe("KORDOC_ORT_THREADS", () => {
  it("accepts a positive integer only", () => {
    assert.deepEqual(["1", " 2 ", "16"].map(v => ortThreads(v)), [1, 2, 16])
    assert.deepEqual(["", "0", "-1", "1.5", "2x", "auto", "1e3"].map(v => ortThreads(v)), Array(7).fill(undefined))
  })

  it("limits sessions, and an explicit thread count wins", async () => {
    const before = process.env.KORDOC_ORT_THREADS
    const options = (opts: { intraOpNumThreads?: number }) => createOrtSession(async o => o, opts)
    try {
      delete process.env.KORDOC_ORT_THREADS
      assert.ok(!("intraOpNumThreads" in await options({})))
      process.env.KORDOC_ORT_THREADS = "2"
      assert.equal((await options({})).intraOpNumThreads, 2)
      assert.equal((await options({ intraOpNumThreads: 3 })).intraOpNumThreads, 3)
    } finally {
      if (before === undefined) delete process.env.KORDOC_ORT_THREADS
      else process.env.KORDOC_ORT_THREADS = before
    }
  })
})
