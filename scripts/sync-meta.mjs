// 메타 동기화 — 수동 3점 정렬 커밋(483b8b5, b0b11fc 등)이 반복되던 드리프트 자동화.
//
//  1. plugins/kordoc/.claude-plugin/plugin.json 의 version ← package.json version
//  2. .claude/skills/gongmunseo/references/engine-spec.md·logic.md ← docs/gongmunseo-engine-spec.md·gongmun-logic.md (정본)
//  3. server.json 의 version·packages[0].version ← package.json version (MCP 레지스트리)
//  4. plugins/kordoc/skills/kordoc/SKILL.md 의 npx 고정 버전(kordoc@X.Y.Z) ← package.json version
//  5. ChatGPT 제출본 plugins/chatgpt/kordoc/: plugin.json version ← package.json, skills/kordoc/SKILL.md ← 4의 SKILL.md 사본
//     공개된 판 plugins/chatgpt/kordoc-documents/: plugin.json version, SKILL.md 의 npx 고정 버전 ← package.json
//
// 사용: node scripts/sync-meta.mjs          → 드리프트를 실제로 고침
//       node scripts/sync-meta.mjs --check  → 드리프트 있으면 exit 1 (prepublishOnly 게이트용)

import { readFileSync, writeFileSync, existsSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const checkOnly = process.argv.includes("--check")
let drift = 0

// 1. plugin.json version
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
const pluginPath = join(root, "plugins/kordoc/.claude-plugin/plugin.json")
const pluginRaw = readFileSync(pluginPath, "utf8")
const plugin = JSON.parse(pluginRaw)
if (plugin.version !== pkg.version) {
  drift++
  if (checkOnly) {
    console.error(`✗ plugin.json version ${plugin.version} ≠ package.json ${pkg.version}`)
  } else {
    writeFileSync(pluginPath, pluginRaw.replace(`"version": "${plugin.version}"`, `"version": "${pkg.version}"`))
    console.log(`✓ plugin.json version ${plugin.version} → ${pkg.version}`)
  }
}

// 2. 스킬 참고 문서 SSOT (정본: docs/) — 엔진 스펙, 구성·윤문 기준
for (const [doc, ref] of [["gongmunseo-engine-spec.md", "engine-spec.md"], ["gongmun-logic.md", "logic.md"]]) {
  const canonical = join(root, "docs", doc)
  const copy = join(root, ".claude/skills/gongmunseo/references", ref)
  if (!existsSync(canonical)) continue
  const src = readFileSync(canonical, "utf8")
  if (!existsSync(copy) || readFileSync(copy, "utf8") !== src) {
    drift++
    if (checkOnly) {
      console.error(`✗ ${ref} 드리프트: docs/${doc}(정본) ≠ .claude/skills/gongmunseo/references/${ref}`)
    } else {
      writeFileSync(copy, src)
      console.log(`✓ ${ref} 동기화 (docs/${doc} → skills/references/)`)
    }
  }
}

// 3. server.json version (MCP 레지스트리: 게시된 npm 버전과 같아야 등록된다)
const serverPath = join(root, "server.json")
const serverRaw = readFileSync(serverPath, "utf8")
const server = JSON.parse(serverRaw)
if (server.version !== pkg.version || server.packages[0].version !== pkg.version) {
  drift++
  if (checkOnly) {
    console.error(`✗ server.json version ${server.version} / packages[0] ${server.packages[0].version} ≠ package.json ${pkg.version}`)
  } else {
    server.version = pkg.version
    server.packages[0].version = pkg.version
    writeFileSync(serverPath, JSON.stringify(server, null, 2) + "\n")
    console.log(`✓ server.json version → ${pkg.version}`)
  }
}

// 4. 플러그인 스킬의 npx 고정 버전(kordoc@X.Y.Z) ← package.json version (디렉터리 심사가 범위 버전을 막는다)
const skillPath = join(root, "plugins/kordoc/skills/kordoc/SKILL.md")
const skillRaw = readFileSync(skillPath, "utf8")
const pinned = skillRaw.replace(/kordoc@(?:\^?\d+(?:\.\d+){0,2})(?=[\s`])/g, `kordoc@${pkg.version}`)
if (pinned !== skillRaw) {
  drift++
  if (checkOnly) {
    console.error(`✗ SKILL.md npx 고정 버전 ≠ package.json ${pkg.version}`)
  } else {
    writeFileSync(skillPath, pinned)
    console.log(`✓ SKILL.md npx 고정 버전 → ${pkg.version}`)
  }
}

// 5. ChatGPT 플러그인 디렉터리 제출본 (platform.openai.com/plugins 에 ZIP 업로드). 스킬은 Claude 판과 같은 파일
const gptPluginPath = join(root, "plugins/chatgpt/kordoc/plugin.json")
const gptPluginRaw = readFileSync(gptPluginPath, "utf8")
const gptPlugin = JSON.parse(gptPluginRaw)
if (gptPlugin.version !== pkg.version) {
  drift++
  if (checkOnly) {
    console.error(`✗ plugins/chatgpt/kordoc/plugin.json version ${gptPlugin.version} ≠ package.json ${pkg.version}`)
  } else {
    writeFileSync(gptPluginPath, gptPluginRaw.replace(`"version": "${gptPlugin.version}"`, `"version": "${pkg.version}"`))
    console.log(`✓ ChatGPT plugin.json version ${gptPlugin.version} → ${pkg.version}`)
  }
}
// 디렉터리에 공개된 판(원격 검사 도구 + 짧은 스킬). 위의 kordoc 은 공개한 적 없는 스킬 전용 초안이다
for (const [file, from, to] of [
  ["plugin.json", /"version": "[^"]+"/, `"version": "${pkg.version}"`],
  ["skills/kordoc/SKILL.md", /kordoc@\d+\.\d+\.\d+/, `kordoc@${pkg.version}`],
]) {
  const path = join(root, "plugins/chatgpt/kordoc-documents", file), raw = readFileSync(path, "utf8"), next = raw.replace(from, to)
  if (next === raw) continue
  drift++
  if (checkOnly) console.error(`✗ plugins/chatgpt/kordoc-documents/${file} 버전 ≠ package.json ${pkg.version}`)
  else writeFileSync(path, next)
}
// Claude ships only the skill. Keep the local MCP launcher in the Codex bundle.
for (const target of ["chatgpt", "codex"]) {
  const copy = join(root, "plugins", target, "kordoc/skills/kordoc/SKILL.md")
  if (existsSync(copy) && readFileSync(copy, "utf8") === pinned) continue
  drift++
  if (checkOnly) console.error(`✗ ${target} SKILL.md ≠ Claude SKILL.md`)
  else writeFileSync(copy, pinned)
}

const mcpPath = join(root, "plugins/codex/kordoc/.mcp.json")
const mcpRaw = readFileSync(mcpPath, "utf8")
const launcher = JSON.parse(mcpRaw).mcpServers.kordoc
const expected = `kordoc@${pkg.version}`
if (launcher.args[1] !== expected) {
  drift++
  if (checkOnly) console.error(`✗ Codex MCP version ≠ ${expected}`)
  else writeFileSync(mcpPath, mcpRaw.replace(JSON.stringify(launcher.args[1]), JSON.stringify(expected)))
}

if (drift === 0) console.log("✓ 메타 동기화 상태 양호 (드리프트 없음)")
else if (checkOnly) {
  console.error(`\n${drift}건 드리프트 — \`node scripts/sync-meta.mjs\` 로 정렬 후 커밋하세요.`)
  process.exit(1)
}
