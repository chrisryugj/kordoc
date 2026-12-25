// 묶을 dist 의 버전(CLI --version·라이브러리 VERSION)이 package.json 과 같은지 확인한다 (npm pack·publish 직전, prepack).
// 4.25.33 은 버전을 올린 뒤 다시 빌드하지 않은 dist 를 묶어 --version 이 4.25.32 로 나갔다(#267). tarball 을 따로 만들어
// 게시하면 prepublishOnly(빌드 포함)를 거치지 않으므로, 묶는 순간마다 확인한다.
import { cellAssets } from "./cell-assets.mjs"
import { execFileSync } from "node:child_process"
import { readFileSync, existsSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = new URL("../", import.meta.url)
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"))
for (const file of cellAssets) {
  if (!existsSync(new URL(`dist/${file}`, root))) {
    console.error(`dist/${file} 가 없습니다. npm run build 를 먼저 하세요.`)
    process.exit(1)
  }
}
const cli = fileURLToPath(new URL("dist/cli.js", root)), index = fileURLToPath(new URL("dist/index.js", root))
if (!existsSync(cli) || !existsSync(index)) {
  console.error("dist/ 가 없습니다. npm run build 를 먼저 하세요.")
  process.exit(1)
}
const cliVersion = execFileSync(process.execPath, [cli, "--version"], { encoding: "utf8" }).trim()
const libVersion = (await import(pathToFileURL(index).href)).VERSION
if (cliVersion !== pkg.version || libVersion !== pkg.version) {
  console.error(`dist 버전이 package.json(${pkg.version})과 다릅니다: CLI ${cliVersion}, VERSION ${libVersion}. npm run build 를 다시 하세요.`)
  process.exit(1)
}
// 표준출력은 비워 둔다 — npm 이 이 출력을 `npm pack --json` 결과 앞에 섞어 pack-offline.mjs 의 JSON.parse 가 깨진다
console.error(`dist version ${pkg.version} ✓`)
