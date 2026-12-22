import { For, Show, type Component } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { useLanguage } from "../../context/language"
import type { AgentReplayRun, ToolOutcome } from "../../../../src/shared/eval-agent"

const ReplayTools: Component<{ run: AgentReplayRun; close: () => void }> = (props) => {
  const language = useLanguage()
  const outcome = (value?: ToolOutcome | null) => value
    ? language.t(`eval.replay.outcome.${value.status}`) +
      (value.exit !== null ? " · " + language.t("eval.replay.exit") + " " + value.exit : "")
    : language.t("eval.replay.unavailable")
  return (
    <Dialog title={language.t("eval.replay.details")} class="eval-dialog" size="large" fit>
      <div class="eval-import-log">
        <code>{props.run.id}</code>
        <div class="eval-muted">{language.t("eval.replay.hint")}</div>
        <div class="eval-muted">{language.t("eval.upgrade.hint")}</div>
        <div class="eval-upgrade-summary">
          <For each={[
            ["fixed", props.run.upgradeFixedCount],
            ["regressed", props.run.upgradeRegressedCount],
            ["persistent", props.run.upgradePersistentCount],
            ["healthy", props.run.upgradeHealthyCount],
            ["unknown", props.run.upgradeUnknownCount],
            ["originalErrors", props.run.baselineErrorCount],
            ["replayErrors", props.run.replayErrorCount],
            ["reduction", props.run.errorReductionCount],
          ] as const}>{(item) => <span>{language.t("eval.upgrade." + item[0])} {item[1] ?? "—"}</span>}</For>
        </div>
        <Show when={props.run.replayTools?.length} fallback={<div>{language.t(props.run.replayTools ? "eval.replay.noTools" : "eval.replay.legacy")}</div>}>
          <div class="eval-replay-details">
            <For each={props.run.replayTools}>{(row) => (
              <div class="eval-replay-tool">
                <div>
                  <strong>{row.tool}</strong>
                  <span> · {language.t("eval.upgrade." + (row.upgrade || "unknown"))}</span> · {language.t(`eval.replay.compare.${row.comparison}`)}
                </div>
                <code>{row.callID || "—"}</code>
                <div>{language.t("eval.replay.baseline")} · {outcome(row.baseline)}</div>
                <Show when={row.baseline?.error}><pre>{row.baseline!.error}</pre></Show>
                <div>{language.t("eval.replay.actual")} · {outcome(row.actual)}</div>
                <Show when={row.actual?.error}><pre>{row.actual!.error}</pre></Show>
                <div class="eval-muted">{language.t(`eval.replay.reason.${row.reason}`)}</div>
              </div>
            )}</For>
          </div>
        </Show>
        <div class="dialog-confirm-actions">
          <Button onClick={props.close}>{language.t("common.close")}</Button>
        </div>
      </div>
    </Dialog>
  )
}

export default ReplayTools
