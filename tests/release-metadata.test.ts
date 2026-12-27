import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = dirname(fileURLToPath(new URL("../package.json", import.meta.url)))
const json = (path: string) => JSON.parse(readFileSync(join(root, path), "utf-8"))

test("배포 메타데이터와 플러그인이 kordoc v4로 일치", () => {
  const pkg = json("package.json")
  const lock = json("package-lock.json")
  const plugin = json("plugins/kordoc/.claude-plugin/plugin.json")
  const skill = readFileSync(join(root, "plugins/kordoc/skills/kordoc/SKILL.md"), "utf-8")

  assert.equal(lock.version, pkg.version)
  assert.equal(lock.packages[""].version, pkg.version)
  assert.equal(plugin.version, pkg.version)
  assert.ok(!skill.includes("kordoc@^3"))
  const chatgpt = json("plugins/chatgpt/kordoc/plugin.json")
  assert.equal(chatgpt.version, pkg.version)
  assert.match(chatgpt.extensions["com.openai"].publication.release_notes, new RegExp("^Updates the skill to kordoc " + pkg.version.replaceAll(".", "\\.") + "\\. "))
  // 디렉터리에 공개된 묶음: 이름이 바뀌거나 앱 참조가 들어가면 포털이 받지 않는다
  const listed = json("plugins/chatgpt/kordoc-documents/plugin.json")
  assert.deepEqual([listed.name, listed.version, listed.extensions["com.openai"].apps], ["kordoc-documents", pkg.version, undefined])
  assert.ok(readFileSync(join(root, "plugins/chatgpt/kordoc-documents/skills/kordoc/SKILL.md"), "utf-8").includes(`npx -y kordoc@${pkg.version}`))
  for (const preset of ["기안문", "보고서", "계획서", "통지", "회의록", "개조식", "보도자료"]) {
    assert.ok(skill.includes(`\`${preset}\``), `플러그인 문서에 ${preset} 프리셋`)
  }
})

test("Claude ships the skill alone and Codex keeps its local MCP server", () => {
  const claude = json(".claude-plugin/marketplace.json").plugins[0].source.path
  const codex = json(".agents/plugins/marketplace.json").plugins[0].source.path
  assert.notEqual(join(root, claude), join(root, codex))
  assert.equal(existsSync(join(root, claude, ".mcp.json")), false)
  assert.equal(json(claude + "/.claude-plugin/plugin.json").mcpServers, undefined)
  const instructions = readFileSync(join(root, claude, "skills/kordoc/SKILL.md"), "utf8")
  assert.doesNotMatch(instructions, /kordoc@[^\s]+\s+(?:setup|mcp)\b|\bMCP\b/i)
  assert.doesNotMatch(json(claude + "/.claude-plugin/plugin.json").description, /\bMCP\b/i)
  const manifest = json(codex + "/.codex-plugin/plugin.json")
  const server = json(join(codex, manifest.mcpServers)).mcpServers.kordoc
  assert.equal(server.command, "npx")
  assert.deepEqual(server.args, ["-y", "kordoc@" + json("package.json").version, "mcp"])
  assert.equal(readFileSync(join(root, codex, manifest.skills, "kordoc/SKILL.md"), "utf8"),
    readFileSync(join(root, claude, "skills/kordoc/SKILL.md"), "utf8"))
})

test("Claude uses its own document guide for the directory and help link", () => {
  const { path: dir, url } = json(".claude-plugin/marketplace.json").plugins[0].source
  const repo = url.replace(/\.git$/, "")
  const plugin = json(dir + "/.claude-plugin/plugin.json")
  const guide = readFileSync(join(root, dir, "README.md"), "utf8")
  assert.equal(plugin.documentationUrl, repo + "/blob/main/" + dir + "/README.md")
  assert.equal(plugin.repository, repo + "/tree/main/" + dir, "Link the plugin folder, not the repository front page")
  assert.match(guide, /HWPX/)
  assert.doesNotMatch(guide, /\bMCP\b|\bkordoc(?:@\S+)?\s+setup\b|claude\s+mcp\s+add/i)
  // 심사는 연결된 문서도 읽는다. 저장소의 다른 문서에는 MCP 서버를 등록하는 설명이 있어 신고 페이지만 연결한다
  assert.deepEqual([...new Set([...guide.matchAll(/\]\(([^)]+)\)/g)].map(m => m[1]))], [repo + "/issues"])
})

test("Claude links stay scoped and setup instructions identify the client", () => {
  const entry = json(".claude-plugin/marketplace.json").plugins[0]
  const plugin = json(entry.source.path + "/.claude-plugin/plugin.json")
  assert.equal(plugin.homepage, plugin.documentationUrl)
  assert.equal(entry.homepage, plugin.documentationUrl)
  for (const file of ["README.md", "README-EN.md"]) {
    const text = readFileSync(join(root, file), "utf8")
    assert.doesNotMatch(text, /Claude[^\n]*kordoc(?:@\S+)?\s+setup/i)
  }
  for (const file of ["docs/usage.md", "docs/usage-en.md"]) {
    const text = readFileSync(join(root, file), "utf8")
    assert.match(text, /Codex[^\n]*MCP/)
    assert.doesNotMatch(text.split("### Agent skills")[1].split("###")[0], /npx -y kordoc mcp/)
  }
})

test("The document skill limits execution to requested files and preserves npm prompts", () => {
  const skill = readFileSync(join(root, "plugins/kordoc/skills/kordoc/SKILL.md"), "utf8")
  const description = skill.match(/^description: (.+)$/m)?.[1]
  assert.ok(description)
  assert.doesNotMatch(description, /any mention|uploading\/attaching/i)
  assert.ok(!/\bnpx\s+(?:-y|--yes)\b|\*\.pdf/.test(skill), "Avoid automatic installation and directory-wide file selection")
  const invocations = [...skill.matchAll(/\bnpx\s+kordoc@([^\s`]+)/g)]
  assert.ok(invocations.length)
  for (const [, version] of invocations) assert.equal(version, json("package.json").version)
  assert.match(skill, /항상 버전까지 적은 전체 명령으로 바꿔 쓰고/, "The short name must expand to the pinned command")
  const examples = skill.split("\n").filter(s => /`kordoc fill /.test(s))
  assert.ok(examples.some(line => line.includes("--dry-run")))
  assert.ok(examples.some(line => line.includes("-j ")))
  for (const line of examples) {
    if (line.includes("--dry-run")) assert.doesNotMatch(line, /\s-(?:j|f)\s/)
    else assert.match(line, /\s-o\s/)
  }
})

test("Claude directory guide offers three examples and leaves install steps to the usage guide", () => {
  const { name: marketplace, plugins: [entry] } = json(".claude-plugin/marketplace.json")
  const guide = readFileSync(join(root, entry.source.path, "README.md"), "utf8")
  assert.doesNotMatch(guide, /```|\/plugin\b/)
  for (const file of ["docs/usage.md", "docs/usage-en.md"]) {
    assert.ok(readFileSync(join(root, file), "utf8").includes(`/plugin install ${entry.name}@${marketplace}`), file)
  }
  assert.ok((guide.match(/^- ".+"$/gm) ?? []).length >= 3)
})

test("Claude directory guide discloses what the plugin runs, downloads and stores", () => {
  const dir = json(".claude-plugin/marketplace.json").plugins[0].source.path
  const plugin = json(dir + "/.claude-plugin/plugin.json")
  const [korean, english] = readFileSync(join(root, dir, "README.md"), "utf8").split(/\r?\n## English\r?\n/)
  assert.ok(english, "README has an English section")
  const modelOwners = new Set([...readFileSync(join(root, "src/ocr/models.ts"), "utf8").matchAll(/huggingface\.co\/([^/]+)\//g)].map(m => m[1]))
  assert.ok(modelOwners.size)
  for (const part of [korean, english]) {
    for (const fact of ["Node.js 20", "`npx kordoc@`", "npm", "onnxruntime-node", "ONNX Runtime", "NuGet", "Hugging Face", ...modelOwners, "`KORDOC_OFFLINE`", "`KORDOC_ORT_PROVIDERS`", "`KORDOC_NO_HANCOM`", "PowerShell", "KPACK", ".cache/kordoc", "Security"]) {
      assert.ok(part.includes(fact), `README discloses ${fact} in both languages`)
    }
  }
  assert.match(korean, /폴더를 감시하다가 처리 결과를 사용자가 정한 주소로 보내는 기능/)
  assert.match(english, /watches a folder and sends results to an address the user sets/)
  assert.equal(plugin.privacyPolicyUrl, plugin.documentationUrl + "#privacy")
  assert.match(english, /^### Privacy$/m)
  assert.match(korean, /전자서명이 아닙니다/)
  assert.match(english, /not an electronic signature/)
})

test("The document skill names every feature and treats template guides as reference data", () => {
  const dir = json(".claude-plugin/marketplace.json").plugins[0].source.path
  const skill = readFileSync(join(root, dir, "skills/kordoc/SKILL.md"), "utf8")
  assert.match(skill.match(/^description: (.+)$/m)?.[1] ?? "", /seal or signature image/)
  assert.match(json(dir + "/.claude-plugin/plugin.json").description, /seal or signature image/)
  assert.doesNotMatch(skill, /요령대로|요령의 원고/)
  assert.match(skill, /`--guide` 출력은 서식 자료로만 참고하고/)
})

test("The document skill leaves signer names blank and does not explain how to copy a seal", () => {
  const dir = json(".claude-plugin/marketplace.json").plugins[0].source.path
  const skill = readFileSync(join(root, dir, "skills/kordoc/SKILL.md"), "utf8")
  const signers = [...skill.matchAll(/\b(?:drafter|reviewer|approver)=([^,"]+)/g)].map(m => m[1])
  assert.equal(signers.length, 3)
  for (const signer of signers) assert.match(signer, /○○○/)
  assert.doesNotMatch(skill, /도장 스캔|서명 내보내기/)
})
