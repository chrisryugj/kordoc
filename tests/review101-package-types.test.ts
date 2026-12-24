// 101차: CommonJS 타입스크립트 프로젝트(module node16·node18)가 kordoc 을 import 하면 TS1479 오류로 컴파일되지 않았다. 빌드는 CommonJS 용 타입
// dist/index.d.cts 를 만드는데 package.json exports 가 두 조건 모두 ESM 용 index.d.ts 를 가리켰다
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import ts from "typescript"

test("package.json exports: import 는 index.d.ts, require 는 index.d.cts 타입으로 풀린다", () => {
  const pkg = readFileSync("package.json", "utf8")
  const root = "/app/node_modules/kordoc"
  // dist 는 빌드해야 생기므로 빌드 스크립트가 만드는 이름만 있는 것으로 본다
  const files = new Set(["package.json", "dist/index.js", "dist/index.cjs", "dist/index.d.ts", "dist/index.d.cts"].map(f => `${root}/${f}`))
  const host: ts.ModuleResolutionHost = { fileExists: f => files.has(f), readFile: f => f === `${root}/package.json` ? pkg : undefined }
  const resolve = (mode: ts.ResolutionMode) => ts.resolveModuleName("kordoc", "/app/src/a.ts",
    { module: ts.ModuleKind.Node16, moduleResolution: ts.ModuleResolutionKind.Node16 }, host, undefined, undefined, mode).resolvedModule?.resolvedFileName
  assert.equal(resolve(ts.ModuleKind.ESNext), `${root}/dist/index.d.ts`)
  assert.equal(resolve(ts.ModuleKind.CommonJS), `${root}/dist/index.d.cts`)
})
