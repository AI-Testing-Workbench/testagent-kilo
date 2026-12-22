import { describe, expect, test } from "bun:test"
import { createKiloClient } from "@kilocode/sdk/v2/client"
import { load } from "../../src/agent-manager/replay-draft"
import { overlay } from "../../src/agent-manager/replay-plan"

describe("replay draft", () => {
  test("loads full tool arguments for editing and replay", async () => {
    const parts = [
      { id: "step", type: "step-start" },
      { id: "text", type: "text", text: "original" },
      {
        id: "write",
        type: "tool",
        tool: "write",
        callID: "call-write",
        state: { input: { filePath: "a.txt", content: "full file contents" } },
      },
      {
        id: "patch",
        type: "tool",
        tool: "apply_patch",
        callID: "call-patch",
        state: { input: { patchText: "full patch" } },
      },
      { id: "next", type: "step-start" },
      { id: "other", type: "text", text: "next step" },
    ]
    const client = createKiloClient({
      baseUrl: "http://localhost",
      fetch: async (request) => {
        expect(new URL(request.url).pathname).toBe("/session/session-1/message")
        expect(new URL(request.url).searchParams.get("directory")).toBe("/workspace")
        return Response.json([{ info: { id: "message-1", role: "assistant" }, parts }])
      },
    })
    const script = await load(client, {
      sessionID: "session-1",
      messageID: "message-1",
      partID: "step",
      directory: "/workspace",
    })
    expect(script.text).toBe("original")
    expect(script.tools).toEqual([
      { tool: "write", callID: "call-write", input: { filePath: "a.txt", content: "full file contents" } },
      { tool: "apply_patch", callID: "call-patch", input: { patchText: "full patch" } },
    ])
    const tools = script.tools.map((tool) =>
      tool.callID === "call-write" ? { ...tool, input: { ...tool.input, filePath: "b.txt" } } : tool,
    )
    expect(overlay(script, { text: "edited", tools }).tools).toEqual([
      { tool: "write", callID: "call-write", input: { filePath: "b.txt", content: "full file contents" } },
      { tool: "apply_patch", callID: "call-patch", input: { patchText: "full patch" } },
    ])
  })

  test("fails when the original step cannot be found", async () => {
    const client = createKiloClient({ baseUrl: "http://localhost", fetch: async () => Response.json([]) })
    await expect(
      load(client, { sessionID: "session-1", messageID: "missing", partID: "step", directory: "/workspace" }),
    ).rejects.toThrow("Replay message not found")
  })
})
