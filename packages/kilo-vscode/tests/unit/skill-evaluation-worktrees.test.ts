import { afterEach, describe, expect, it } from "bun:test"
import * as fsp from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import simpleGit from "simple-git"
import { AgentManagerProvider } from "../../src/agent-manager/AgentManagerProvider"
import { WorktreeManager } from "../../src/agent-manager/WorktreeManager"
import { WorktreeStateManager } from "../../src/agent-manager/WorktreeStateManager"
import { snapshot } from "../../src/agent-manager/local-skill-evaluation"
import { installSkillVersion } from "../../src/agent-manager/SkillArtifactMaterializer"
import { prepareEvaluation } from "../../src/agent-manager/SkillEvaluationPreparer"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fsp.rm(root, { recursive: true, force: true })))
})

describe("Skill evaluation with existing worktrees", () => {
  it("accepts a new request without removing an existing busy worktree", async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "testagent-evaluation-worktrees-"))
    roots.push(root)
    const git = simpleGit(root)
    await git.init()
    await git.addConfig("user.name", "Test")
    await git.addConfig("user.email", "test@example.com")
    await fsp.writeFile(path.join(root, "README.md"), "initial")
    await git.add("README.md")
    await git.commit("initial")

    const manager = new WorktreeManager(root, () => {})
    const old = await manager.createWorktree({ prompt: "previous evaluation", localOnly: true })
    const marker = path.join(old.path, "uncommitted.txt")
    await fsp.writeFile(marker, "preserve this work")
    const state = new WorktreeStateManager(root, () => {})
    const tree = state.addWorktree(old)
    state.addSession("existing-session", tree.id)
    await state.flush()

    const activity = { type: "busy" }
    const provider = Object.assign(Object.create(AgentManagerProvider.prototype) as AgentManagerProvider, {
      host: { workspacePath: () => root },
      connectionService: {
        getClientAsync: async () => ({
          session: { status: async () => ({ data: { "existing-session": activity } }) },
        }),
      },
      state,
      stateReady: Promise.resolve(),
      panel: {},
      ready: false,
      evaluationPreparing: false,
      evaluationRuns: 0,
      evaluations: [],
    })
    const before = await provider.openSkillEvaluationSession("review", false)
    expect(before).toMatchObject({
      success: true,
      running: false,
      hasWorktrees: true,
      allIdle: false,
      worktreeCount: 1,
    })
    activity.type = "idle"
    expect(await provider.openSkillEvaluationSession("review", false)).toMatchObject({ running: false, allIdle: true })
    activity.type = "busy"

    const dirs = [path.join(root, "skill-v1"), path.join(root, "skill-v2")]
    await Promise.all(dirs.map((dir) => fsp.mkdir(dir)))
    await Promise.all(dirs.map((dir, index) => fsp.writeFile(path.join(dir, "SKILL.md"), `version ${index + 1}`)))
    const input = await snapshot(
      {
        apiVersion: 1 as const,
        skillId: "review",
        skillName: "review",
        versions: dirs.map((dir, index) => ({
          versionId: `v${index + 1}`,
          version: String(index + 1),
          skillDirectory: dir,
        })),
        model: { providerID: "provider", modelID: "model" },
        prompt: "review",
      },
      path.join(root, "storage"),
    )
    const accepted = await Promise.all([provider.prepareSkillEvaluation(input), provider.prepareSkillEvaluation(input)])
    expect(accepted.filter(Boolean)).toHaveLength(1)
    expect(await provider.openSkillEvaluationSession("review", false)).toMatchObject({
      running: true,
      hasWorktrees: true,
    })
    const contents: string[] = []
    const result = await prepareEvaluation(input, {
      create: async (item) => {
        const result = await manager.createWorktree({ prompt: item.version, localOnly: true })
        return { id: result.branch, versionId: item.versionId, result, ...result }
      },
      setup: async () => {},
      install: async (item, tree, run, variant) =>
        (
          await installSkillVersion({
            ...item,
            skillId: input.skillId,
            name: input.skillName,
            kind: "skill",
            worktree: tree.path,
            runId: run,
            variantId: variant,
          })
        ).content,
      finish: async (tree) => tree.id,
      run: async (_item, _tree, _session, content) => {
        contents.push(content)
      },
      remove: async (tree) => manager.removeWorktree(tree.path, tree.branch),
      progress: () => {},
      error: (message) => {
        throw new Error(message)
      },
      log: () => {},
    })
    expect(result.completed).toBe(2)
    expect(contents.sort()).toEqual(["version 1", "version 2"])
    expect((await git.raw(["worktree", "list", "--porcelain"])).match(/^worktree /gm)).toHaveLength(4)
    expect(await fsp.readFile(marker, "utf8")).toBe("preserve this work")
    expect(state.getWorktree(tree.id)?.path).toBe(old.path)
    await input.cleanup?.()
  })
})
