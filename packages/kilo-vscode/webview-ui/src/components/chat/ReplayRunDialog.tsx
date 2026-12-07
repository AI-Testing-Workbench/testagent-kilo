import { For, Show, createSignal } from "solid-js"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { Button } from "@kilocode/kilo-ui/button"
import { TextField } from "@kilocode/kilo-ui/text-field"
import { useSession } from "../../context/session"
import { useLanguage } from "../../context/language"

type ReplayDraft = {
  messageID: string
  partID: string
  snapshot: string
  head: boolean
  prompt: string
  text: string
  tools: Array<{ tool: string; callID: string; input: Record<string, unknown> }>
}

function packed(input: Record<string, unknown>) {
  return JSON.stringify(input, null, 2)
}

function parse(raw: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(raw)
    if (!value || typeof value !== "object" || Array.isArray(value)) return
    return value as Record<string, unknown>
  } catch {
    return
  }
}

export function ReplayRunDialog(props: { draft: ReplayDraft; onClose: () => void }) {
  const session = useSession()
  const language = useLanguage()
  const [prompt, setPrompt] = createSignal(props.draft.prompt)
  const [note, setNote] = createSignal("")
  const [text, setText] = createSignal(props.draft.text)
  const [names, setNames] = createSignal(props.draft.tools.map((tool) => tool.tool))
  const [args, setArgs] = createSignal(props.draft.tools.map((tool) => packed(tool.input)))

  const dirtyIn = () => {
    if (props.draft.head) return prompt() !== props.draft.prompt
    return note().trim().length > 0
  }
  const dirtyOut = () => {
    if (text() !== props.draft.text) return true
    return props.draft.tools.some((tool, i) => names()[i] !== tool.tool || args()[i] !== packed(tool.input))
  }
  const clash = () => dirtyIn() && dirtyOut()
  const tools = () => {
    const rows: ReplayDraft["tools"] = []
    for (const [i, raw] of args().entries()) {
      const name = names()[i]?.trim()
      const input = parse(raw)
      if (!name || !input) return
      rows.push({ tool: name, callID: props.draft.tools[i]?.callID || name, input })
    }
    return rows
  }
  const liveOk = () => !clash() && !dirtyOut() && (!props.draft.head || prompt().trim().length > 0)
  const loopOk = () => !clash() && !dirtyIn() && !!tools()

  const extra = (kind: "live" | "loop") => {
    if (kind === "live") {
      return {
        prompt: props.draft.head && dirtyIn() ? prompt() : undefined,
        note: !props.draft.head && dirtyIn() ? note().trim() : undefined,
      }
    }
    const rows = tools()
    return {
      script: dirtyOut() && rows ? { text: text(), tools: rows } : undefined,
    }
  }

  const run = (mode: "live" | "loop", span: "step" | "rest") => {
    session.replayStep(props.draft.messageID, props.draft.partID, props.draft.snapshot, mode, span, extra(mode))
    props.onClose()
  }

  return (
    <Dialog title={language.t("replay.edit.title")} size="large" fit>
      <div class="replay-dialog">
        <p class="replay-dialog-copy">{language.t("replay.edit.copy")}</p>

        <section class="replay-dialog-block">
          <h3>{language.t("replay.edit.input")}</h3>
          <Show when={!props.draft.head}>
            <p class="replay-dialog-copy">{language.t("replay.edit.input.locked")}</p>
          </Show>
          <TextField
            label={language.t("replay.edit.prompt")}
            multiline
            readOnly={!props.draft.head}
            value={prompt()}
            onChange={setPrompt}
          />
          <Show when={!props.draft.head}>
            <TextField
              label={language.t("replay.edit.note")}
              description={language.t("replay.edit.note.hint")}
              multiline
              value={note()}
              onChange={setNote}
            />
          </Show>
        </section>

        <section class="replay-dialog-block">
          <h3>{language.t("replay.edit.output")}</h3>
          <TextField label={language.t("replay.edit.text")} multiline value={text()} onChange={setText} />
          <Show when={props.draft.tools.length > 0}>
            <div class="replay-dialog-tools">
              <For each={props.draft.tools}>
                {(tool, i) => (
                  <div class="replay-dialog-tool">
                    <TextField
                      label={`${language.t("replay.edit.tool")} ${i() + 1}`}
                      value={names()[i()] ?? tool.tool}
                      onChange={(value) => setNames((list) => list.map((item, idx) => (idx === i() ? value : item)))}
                    />
                    <TextField
                      label={language.t("replay.edit.args")}
                      multiline
                      value={args()[i()] ?? packed(tool.input)}
                      onChange={(value) => setArgs((list) => list.map((item, idx) => (idx === i() ? value : item)))}
                      validationState={parse(args()[i()] ?? packed(tool.input)) ? undefined : "invalid"}
                      error={parse(args()[i()] ?? packed(tool.input)) ? undefined : language.t("replay.edit.json")}
                    />
                  </div>
                )}
              </For>
            </div>
          </Show>
        </section>

        <Show when={clash()}>
          <p class="replay-dialog-hint">{language.t("replay.edit.conflict")}</p>
        </Show>
        <Show when={!clash() && dirtyIn()}>
          <p class="replay-dialog-hint">{language.t("replay.edit.input.dirty")}</p>
        </Show>
        <Show when={!clash() && dirtyOut()}>
          <p class="replay-dialog-hint">{language.t("replay.edit.output.dirty")}</p>
        </Show>

        <div class="replay-dialog-actions">
          <Button variant="ghost" onClick={props.onClose}>
            {language.t("common.cancel")}
          </Button>
          <Button variant={liveOk() ? "primary" : "secondary"} disabled={!liveOk()} onClick={() => run("live", "step")}>
            {language.t("replay.live")}
          </Button>
          <Button
            variant={loopOk() && !liveOk() ? "primary" : "secondary"}
            disabled={!loopOk()}
            onClick={() => run("loop", "step")}
          >
            {language.t("replay.loop.step")}
          </Button>
          <Button variant="secondary" disabled={!loopOk()} onClick={() => run("loop", "rest")}>
            {language.t("replay.loop.rest")}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

