import { afterEach, describe, expect, it } from "bun:test"
import * as fsp from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { parse, snapshot } from "../../src/agent-manager/local-skill-evaluation"
import { installSkillVersion } from "../../src/agent-manager/SkillArtifactMaterializer"

const roots: string[] = []

async function directory() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "testagent-local-skill-"))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fsp.rm(root, { recursive: true, force: true })))
})

function request(first: string, second = first) {
  return {
    apiVersion: 1,
    skillId: "review",
    skillName: "review",
    versions: [
      { versionId: "one", version: "1", skillDirectory: first },
      { versionId: "two", version: "2", skillDirectory: second },
    ],
    model: { providerID: "provider", modelID: "model" },
    prompt: "review this",
  }
}

describe("local Skill evaluation", () => {
  it("validates the public contract", () => {
    const root = path.resolve("skill")
    expect(parse(request(root)).ok).toBe(true)
    expect(parse({ ...request(root), prompt: undefined }).ok).toBe(false)
    expect(parse({ ...request(root), model: { providerID: "", modelID: "model" } }).ok).toBe(false)
    expect(parse(request("relative")).ok).toBe(false)
    expect(parse({ ...request(root), versions: [request(root).versions[0], request(root).versions[0]] }).ok).toBe(false)
    expect(parse({ ...request(root), versions: [] }).ok).toBe(false)
  })

  it("snapshots and installs each actual directory independently", async () => {
    const root = await directory()
    const first = path.join(root, "first")
    const second = path.join(root, "second")
    const trees = [path.join(root, "tree1"), path.join(root, "tree2")]
    await Promise.all([first, second, ...trees].map((dir) => fsp.mkdir(dir)))
    await fsp.writeFile(path.join(first, "SKILL.md"), "---\nname: review\n---\nfirst version")
    await fsp.mkdir(path.join(first, "skills"))
    await fsp.writeFile(path.join(first, "skills", "reference.txt"), "reference")
    await fsp.mkdir(path.join(first, "payload"))
    await fsp.writeFile(path.join(first, "payload", "example.txt"), "payload")
    await fsp.writeFile(path.join(second, "SKILL.md"), "second version")
    const prepared = await snapshot(request(first, second), path.join(root, "storage"))
    await fsp.writeFile(path.join(first, "SKILL.md"), "changed after snapshot")
    const installed = await Promise.all(
      prepared.versions.map((item, index) =>
        installSkillVersion({
          ...item,
          skillId: prepared.skillId,
          name: prepared.skillName,
          kind: "skill",
          worktree: trees[index]!,
          runId: "run",
          variantId: String(index),
        }),
      ),
    )
    expect(installed.map((item) => item.content.trim())).toEqual(["first version", "second version"])
    expect(await fsp.readFile(path.join(installed[0]!.skill, "skills", "reference.txt"), "utf8")).toBe("reference")
    expect(await fsp.readFile(path.join(installed[0]!.skill, "payload", "example.txt"), "utf8")).toBe("payload")
    expect(prepared.prompt).toBe("review this")
    expect(prepared.model).toEqual({ providerID: "provider", modelID: "model" })
    await prepared.cleanup?.()
    expect(await fsp.stat(prepared.versions[0]!.artifactPath).catch(() => undefined)).toBeUndefined()
  })

  it("rejects missing Skill files without leaving snapshots", async () => {
    const root = await directory()
    const first = path.join(root, "skill")
    const second = path.join(root, "missing")
    const storage = path.join(root, "storage")
    await fsp.mkdir(first)
    await fsp.writeFile(path.join(first, "SKILL.md"), "valid version")
    await fsp.mkdir(second)
    await expect(snapshot(request(first, second), storage)).rejects.toMatchObject({ code: "skill_directory_invalid" })
    expect(await fsp.readdir(storage)).toEqual([])
  })

  it("rejects modified snapshots before installation", async () => {
    const root = await directory()
    const source = path.join(root, "skill")
    const tree = path.join(root, "tree")
    await fsp.mkdir(source)
    await fsp.mkdir(tree)
    await fsp.writeFile(path.join(source, "SKILL.md"), "original")
    const prepared = await snapshot(request(source), path.join(root, "storage"))
    const item = prepared.versions[0]!
    await fsp.writeFile(path.join(item.artifactPath, "payload", "skills", "item", "SKILL.md"), "modified")
    await expect(
      installSkillVersion({
        ...item,
        skillId: prepared.skillId,
        name: prepared.skillName,
        kind: "skill",
        worktree: tree,
        runId: "run",
        variantId: "one",
      }),
    ).rejects.toMatchObject({ code: "skill_sha_mismatch" })
    await prepared.cleanup?.()
  })
})
