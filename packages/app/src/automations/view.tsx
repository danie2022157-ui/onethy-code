import { batch, createEffect, createMemo, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import type { ExperimentalScheduleCreateInput, ScheduleInfo, SessionInfo } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { Loader } from "@opencode/ui/loader"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { sessionTitle } from "@/session/title"
import { showToast } from "@/shell/notifications/toast"
import { useWorkbench } from "@/workbench/state"
import { AutomationsClockIcon, PlusSmallIcon } from "@/agents-window/icons"
import { ManagementPageShell } from "@/customizations/page-shell"

type ScheduleEntry = ScheduleInfo & { sessionTitle: string }

type TriggerMode = "every" | "cron" | "in"

export function AutomationsView() {
  const workbench = useWorkbench()
  const { tr, relativeTime } = useOnethyI18n()

  const [state, setState] = createStore<{
    sessions: readonly SessionInfo[]
    schedules: readonly ScheduleEntry[]
    loading: boolean
    disabledByConfig: boolean
    error: string | undefined
    creating: boolean
    showForm: boolean
    busyId: string | undefined
    form: {
      sessionID: string
      name: string
      mode: TriggerMode
      expression: string
      prompt: string
      shellCondition: string
    }
  }>({
    sessions: [],
    schedules: [],
    loading: false,
    disabledByConfig: false,
    error: undefined,
    creating: false,
    showForm: false,
    busyId: undefined,
    form: {
      sessionID: "",
      name: "",
      mode: "every",
      expression: "30m",
      prompt: "",
      shellCondition: "",
    },
  })

  let fetchGen = 0

  const loadAll = async () => {
    const ctx = workbench.activeServerCtx()

    if (!ctx) {
      batch(() => {
        setState("sessions", [])
        setState("schedules", [])
        setState("loading", false)
      })

      return
    }

    const gen = ++fetchGen
    batch(() => {
      setState("loading", true)
      setState("error", undefined)
      setState("disabledByConfig", false)
    })

    const sessionsRes = await ctx.sdk.api.session
      .list({ limit: 30, order: "desc", parentID: null, archived: false })
      .then((res) => res.data)
      .catch(() => ctx.data.session.list().filter((item) => !item.parentID && !item.time.archived))

    if (gen !== fetchGen) return

    setState("sessions", sessionsRes)

    if (!state.form.sessionID && sessionsRes[0]) {
      setState("form", "sessionID", workbench.activeSessionID() ?? sessionsRes[0].id)
    }

    if (sessionsRes.length === 0) {
      batch(() => {
        setState("schedules", [])
        setState("loading", false)
      })

      return
    }

    const collected: ScheduleEntry[] = []
    let forbidden = false
    let firstError: string | undefined

    const targetSessions = sessionsRes.slice(0, 15)
    const first = targetSessions[0]
    const firstRes = await ctx.sdk.api.experimental.schedule
      .list({ sessionID: first.id })
      .then((list) => ({ ok: true as const, list }))
      .catch((err) => ({ ok: false as const, message: err instanceof Error ? err.message : String(err) }))

    if (!firstRes.ok) {
      if (firstRes.message.includes("403") || firstRes.message.toLowerCase().includes("disabled")) {
        forbidden = true
      }
      if (!forbidden) firstError = firstRes.message
    }
    if (firstRes.ok) {
      const title = sessionTitle(first.title) || first.id
      for (const item of firstRes.list) {
        collected.push({ ...item, sessionTitle: title })
      }
    }

    if (!forbidden && targetSessions.length > 1) {
      await Promise.all(
        targetSessions.slice(1).map(async (session) => {
          const res = await ctx.sdk.api.experimental.schedule
            .list({ sessionID: session.id })
            .then((list) => ({ ok: true as const, list }))
            .catch((err) => ({ ok: false as const, message: err instanceof Error ? err.message : String(err) }))

          if (!res.ok) {
            if (res.message.includes("403") || res.message.toLowerCase().includes("disabled")) {
              forbidden = true

              return
            }

            firstError ??= res.message

            return
          }

          const title = sessionTitle(session.title) || session.id
          for (const item of res.list) {
            collected.push({ ...item, sessionTitle: title })
          }
        }),
      )
    }

    if (gen !== fetchGen) return

    collected.sort((a, b) => (b.time.updated ?? b.time.created) - (a.time.updated ?? a.time.created))

    batch(() => {
      setState("schedules", collected)
      setState("disabledByConfig", forbidden)
      setState("error", forbidden ? undefined : firstError)
      setState("loading", false)
    })
  }

  createEffect(() => {
    void workbench.activeServerCtx()
    void loadAll()
  })

  const createAutomation = async (event: SubmitEvent) => {
    event.preventDefault()
    const ctx = workbench.activeServerCtx()

    if (!ctx || state.creating) return
    const sessionID = state.form.sessionID.trim()
    const prompt = state.form.prompt.trim()
    const expr = state.form.expression.trim()

    if (!sessionID || !prompt || !expr) {
      showToast({
        variant: "error",
        title: tr("Select a session, trigger, and prompt", "Selecione uma sessão, gatilho e prompt"),
      })

      return
    }

    const when: ExperimentalScheduleCreateInput["when"] =
      state.form.mode === "cron"
        ? { cron: expr }
        : state.form.mode === "in"
          ? { in: expr }
          : { every: expr }

    const condition = state.form.shellCondition.trim()

    setState("creating", true)

    const res = await ctx.sdk.api.experimental.schedule
      .create({
        sessionID,
        name: state.form.name.trim() || undefined,
        when,
        if: condition ? { run: condition } : undefined,
        prompt,
      })
      .then((created) => ({ ok: true as const, created }))
      .catch((err) => ({ ok: false as const, message: err instanceof Error ? err.message : String(err) }))

    setState("creating", false)

    if (!res.ok) {
      showToast({
        variant: "error",
        title: tr("Failed to create automation", "Falha ao criar automação"),
        description: res.message,
      })

      return
    }

    batch(() => {
      setState("showForm", false)
      setState("form", "name", "")
      setState("form", "prompt", "")
      setState("form", "shellCondition", "")
    })
    showToast({ variant: "success", title: tr("Automation scheduled", "Automação agendada") })
    void loadAll()
  }

  const togglePause = async (entry: ScheduleEntry) => {
    const ctx = workbench.activeServerCtx()

    if (!ctx || state.busyId === entry.id) return
    setState("busyId", entry.id)

    const op =
      entry.status === "paused"
        ? ctx.sdk.api.experimental.schedule.resume({ scheduleID: entry.id })
        : ctx.sdk.api.experimental.schedule.pause({ scheduleID: entry.id })

    const ok = await op
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to update schedule", "Falha ao atualizar automação"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    setState("busyId", undefined)
    if (ok) void loadAll()
  }

  const deleteSchedule = async (entry: ScheduleEntry) => {
    const ctx = workbench.activeServerCtx()

    if (!ctx || state.busyId === entry.id) return
    setState("busyId", entry.id)

    const ok = await ctx.sdk.api.experimental.schedule
      .delete({ scheduleID: entry.id })
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to delete schedule", "Falha ao excluir automação"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    setState("busyId", undefined)

    if (!ok) return
    showToast({ variant: "default", title: tr("Automation deleted", "Automação excluída") })
    void loadAll()
  }

  const formatWhen = (when: ScheduleInfo["when"]) => {
    if (when.type === "every") return `${tr("Every", "A cada")} ${when.every}`
    if (when.type === "cron") return `Cron: ${when.cron}`
    if (when.type === "in") return `${tr("In", "Em")} ${when.in}`

    return `${tr("At", "Em")} ${when.at}`
  }

  const activeCount = createMemo(() => state.schedules.filter((item) => item.status === "active").length)

  return (
    <ManagementPageShell
      title={tr("Automations", "Automações")}
      subtitle={tr(
        "Schedule recurring or one-shot prompts bound to real OnethyCode sessions via the schedule runtime.",
        "Agende prompts recorrentes ou únicos vinculados a sessões reais do OnethyCode via runtime de schedules.",
      )}
      icon={<AutomationsClockIcon size={18} />}
      badge={`${activeCount()} ${tr("active", "ativas")}`}
      actions={
        <>
          <Button variant="ghost-muted" size="normal" onClick={() => void loadAll()}>
            {tr("Refresh", "Atualizar")}
          </Button>
          <Button variant="contrast" size="normal" onClick={() => setState("showForm", !state.showForm)}>
            <PlusSmallIcon size={14} />
            <span>{tr("New Automation", "Nova Automação")}</span>
          </Button>
        </>
      }
      notice={
        <Show when={state.disabledByConfig}>
          <div class="rounded-lg border border-v2-state-border-warning bg-v2-state-bg-warning p-3 text-[12px] text-v2-state-fg-warning">
            <div class="font-semibold">
              {tr("Experimental Schedules Disabled on Server", "Schedules Experimentais Desativados no Servidor")}
            </div>
            <p class="mt-1 text-v2-text-text-base">
              {tr(
                'Enable "experimental": { "schedules": true } in opencode.json / omnicode.json and reload the server to create and execute automations.',
                'Ative "experimental": { "schedules": true } em opencode.json / omnicode.json e recarregue o servidor para criar e executar automações.',
              )}
            </p>
          </div>
        </Show>
      }
    >
      <Show when={state.showForm}>
        <form data-slot="agents-mgmt-card" class="flex flex-col gap-3 p-4" onSubmit={(e) => void createAutomation(e)}>
          <div class="text-[13px] font-semibold text-v2-text-text-base">
            {tr("Create Scheduled Automation", "Criar Automação Agendada")}
          </div>

          <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label class="flex flex-col gap-1 text-[12px]">
              <span class="text-v2-text-text-muted">{tr("Target Session", "Sessão Alvo")}</span>
              <select
                value={state.form.sessionID}
                onChange={(e) => setState("form", "sessionID", e.currentTarget.value)}
                class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
              >
                <For each={state.sessions}>
                  {(s) => <option value={s.id}>{sessionTitle(s.title) || s.id}</option>}
                </For>
              </select>
            </label>

            <label class="flex flex-col gap-1 text-[12px]">
              <span class="text-v2-text-text-muted">{tr("Name (optional)", "Nome (opcional)")}</span>
              <input
                type="text"
                value={state.form.name}
                placeholder={tr("e.g. Nightly test check", "ex: Verificação de testes")}
                onInput={(e) => setState("form", "name", e.currentTarget.value)}
                class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
              />
            </label>

            <label class="flex flex-col gap-1 text-[12px]">
              <span class="text-v2-text-text-muted">{tr("Trigger Type", "Tipo de Gatilho")}</span>
              <select
                value={state.form.mode}
                onChange={(e) => {
                  const next = e.currentTarget.value as TriggerMode
                  batch(() => {
                    setState("form", "mode", next)
                    if (next === "cron") setState("form", "expression", "0 9 * * 1-5")
                    if (next === "every") setState("form", "expression", "30m")
                    if (next === "in") setState("form", "expression", "15m")
                  })
                }}
                class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
              >
                <option value="every">{tr("Recurring interval (every)", "Intervalo recorrente (every)")}</option>
                <option value="cron">{tr("Cron expression", "Expressão Cron")}</option>
                <option value="in">{tr("One-shot delay (in)", "Execução única (in)")}</option>
              </select>
            </label>

            <label class="flex flex-col gap-1 text-[12px]">
              <span class="text-v2-text-text-muted">{tr("Schedule Expression", "Expressão")}</span>
              <input
                type="text"
                value={state.form.expression}
                placeholder="30m / 0 9 * * *"
                onInput={(e) => setState("form", "expression", e.currentTarget.value)}
                class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 font-mono text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
              />
            </label>
          </div>

          <label class="flex flex-col gap-1 text-[12px]">
            <span class="text-v2-text-text-muted">
              {tr("Optional Shell Guard Command (if)", "Condição Shell Opcional (if)")}
            </span>
            <input
              type="text"
              value={state.form.shellCondition}
              placeholder="git status --porcelain"
              onInput={(e) => setState("form", "shellCondition", e.currentTarget.value)}
              class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 font-mono text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
            />
          </label>

          <label class="flex flex-col gap-1 text-[12px]">
            <span class="text-v2-text-text-muted">{tr("Prompt to Run", "Prompt a Executar")}</span>
            <textarea
              rows={3}
              value={state.form.prompt}
              placeholder={tr("Run tests, inspect any failures, and summarize findings...", "Execute os testes, analise falhas e resuma...")}
              onInput={(e) => setState("form", "prompt", e.currentTarget.value)}
              class="rounded-md border border-v2-border-border-base bg-v2-background-bg-base p-2.5 text-[12.5px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
            />
          </label>

          <div class="flex items-center justify-end gap-2">
            <Button type="button" variant="ghost-muted" size="normal" onClick={() => setState("showForm", false)}>
              {tr("Cancel", "Cancelar")}
            </Button>
            <Button type="submit" variant="contrast" size="normal" disabled={state.creating || state.sessions.length === 0}>
              {state.creating ? tr("Scheduling...", "Agendando...") : tr("Create Automation", "Criar Automação")}
            </Button>
          </div>
        </form>
      </Show>

      <Show when={state.error}>
        {(err) => (
          <div class="rounded-lg border border-v2-state-border-danger bg-v2-state-bg-danger p-3 text-[12px] text-v2-state-fg-danger">
            {err()}
          </div>
        )}
      </Show>

      <Show
        when={!state.loading}
        fallback={
          <div class="flex items-center gap-2 py-8 text-[12.5px] text-v2-text-text-muted">
            <Loader class="size-4" />
            <span>{tr("Loading automations...", "Carregando automações...")}</span>
          </div>
        }
      >
        <Show
          when={state.schedules.length > 0}
          fallback={
            <div data-slot="agents-mgmt-card" class="flex flex-col items-center gap-2 py-12 text-center">
              <AutomationsClockIcon size={28} class="text-v2-icon-icon-faint" />
              <div class="text-[13.5px] font-medium text-v2-text-text-base">
                {tr("No automations configured yet", "Nenhuma automação configurada ainda")}
              </div>
              <p class="max-w-[420px] text-[12px] text-v2-text-text-muted">
                {tr(
                  "Create a recurring or delayed schedule to have OnethyCode agents run prompts automatically inside an existing session.",
                  "Crie um agendamento recorrente ou único para que os agentes executem prompts automaticamente em uma sessão.",
                )}
              </p>
            </div>
          }
        >
          <div class="flex flex-col gap-2.5">
            <For each={state.schedules}>
              {(entry) => (
                <div data-slot="agents-mgmt-card" class="flex flex-col gap-2.5 p-4">
                  <div class="flex flex-wrap items-start justify-between gap-2">
                    <div class="min-w-0">
                      <div class="flex flex-wrap items-center gap-2">
                        <span class="text-[13.5px] font-semibold text-v2-text-text-base">
                          {entry.name || formatWhen(entry.when)}
                        </span>
                        <span
                          data-slot="agents-badge"
                          data-tone={
                            entry.status === "active"
                              ? "success"
                              : entry.status === "paused"
                                ? "warning"
                                : undefined
                          }
                        >
                          {entry.status}
                        </span>
                        <span data-slot="agents-badge">{formatWhen(entry.when)}</span>
                      </div>
                      <div class="mt-1 text-[11.5px] text-v2-text-text-faint">
                        {tr("Session", "Sessão")}: {entry.sessionTitle} · {tr("Runs", "Execuções")}: {entry.runCount}
                        <Show when={entry.lastFiredAt}>
                          {(at) => <> · {tr("Last run", "Última execução")}: {relativeTime(at())}</>}
                        </Show>
                        <Show when={entry.lastOutcome}>
                          {(outcome) => <> ({outcome()})</>}
                        </Show>
                      </div>
                    </div>

                    <div class="flex shrink-0 items-center gap-1.5">
                      <Show when={entry.status !== "done"}>
                        <Button
                          variant="ghost-muted"
                          size="small"
                          disabled={state.busyId === entry.id}
                          onClick={() => void togglePause(entry)}
                        >
                          {entry.status === "paused" ? tr("Resume", "Retomar") : tr("Pause", "Pausar")}
                        </Button>
                      </Show>
                      <Button
                        variant="ghost-muted"
                        size="small"
                        class="text-v2-state-fg-danger"
                        disabled={state.busyId === entry.id}
                        onClick={() => void deleteSchedule(entry)}
                      >
                        {tr("Delete", "Excluir")}
                      </Button>
                    </div>
                  </div>

                  <div class="rounded-md border border-v2-border-border-muted bg-v2-background-bg-base p-2.5 font-mono text-[11.5px] text-v2-text-text-muted">
                    {entry.action.prompt}
                  </div>
                </div>
              )}
            </For>
          </div>
        </Show>
      </Show>
    </ManagementPageShell>
  )
}
