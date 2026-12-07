import { batch, createEffect, createMemo, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import type { SkillInfo } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { Loader } from "@opencode/ui/loader"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { showToast } from "@/shell/notifications/toast"
import { SkillsSparkIcon } from "@/workbench/icons"
import { useWorkbench } from "@/workbench/state"
import { PlusSmallIcon } from "@/agents-window/icons"
import { ManagementPageShell } from "./page-shell"

export function CustomizationsSkillsView() {
  const workbench = useWorkbench()
  const { tr } = useOnethyI18n()

  const [state, setState] = createStore<{
    query: string
    loading: boolean
    selectedId: string | undefined
    showEditor: boolean
    editorMode: "create" | "edit"
    editingRelativePath: string | undefined
    skillName: string
    skillDescription: string
    skillBody: string
    saving: boolean
    activatingId: string | undefined
  }>({
    query: "",
    loading: false,
    selectedId: undefined,
    showEditor: false,
    editorMode: "create",
    editingRelativePath: undefined,
    skillName: "",
    skillDescription: "",
    skillBody: "",
    saving: false,
    activatingId: undefined,
  })

  const location = createMemo(() => {
    const ctx = workbench.activeServerCtx()

    if (!ctx) return undefined

    return workbench.activeLocation() ?? ctx.data.location.default()
  })

  const skills = createMemo<readonly SkillInfo[]>(() => {
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc) return []

    return ctx.data.location.skill.list(loc) ?? []
  })

  const refresh = async () => {
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc) return
    setState("loading", true)
    await ctx.data.location.skill.sync(loc).catch(() => undefined)
    setState("loading", false)
  }

  createEffect(() => {
    void location()
    void refresh()
  })

  const filtered = createMemo(() => {
    const q = state.query.trim().toLowerCase()

    if (!q) return skills()

    return skills().filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        (item.description ?? "").toLowerCase().includes(q) ||
        item.path.toLowerCase().includes(q),
    )
  })

  const selected = createMemo(() => filtered().find((item) => item.id === state.selectedId) ?? filtered()[0])

  const openCreate = () => {
    batch(() => {
      setState("editorMode", "create")
      setState("editingRelativePath", undefined)
      setState("skillName", "")
      setState("skillDescription", "")
      setState(
        "skillBody",
        "# Skill Instructions\n\nDescribe the steps, guidelines, and constraints for the agent when this skill is activated.\n",
      )
      setState("showEditor", true)
    })
  }

  const resolveWorkspaceSkillPath = (skillPath: string) => {
    const dir = location()?.directory
    if (!dir) return undefined
    const normSkill = skillPath.replace(/\\/g, "/")
    const normDir = dir.replace(/\\/g, "/").replace(/\/+$/, "")
    if (!normSkill.toLowerCase().startsWith(`${normDir.toLowerCase()}/`)) return undefined
    return normSkill.slice(normDir.length + 1)
  }

  const openEdit = (skill: SkillInfo) => {
    batch(() => {
      setState("editorMode", "edit")
      setState("editingRelativePath", resolveWorkspaceSkillPath(skill.path))
      setState("skillName", skill.name)
      setState("skillDescription", skill.description ?? "")
      setState("skillBody", skill.content)
      setState("showEditor", true)
    })
  }

  const saveSkill = async (event: SubmitEvent) => {
    event.preventDefault()
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc || state.saving) return
    const slug = state.skillName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "")

    if (!slug) {
      showToast({ variant: "error", title: tr("Enter a valid skill name", "Digite um nome válido para a skill") })

      return
    }

    const content = state.skillBody.trimStart().startsWith("---")
      ? state.skillBody
      : `---\nname: ${slug}\ndescription: ${state.skillDescription.trim() || slug}\n---\n\n${state.skillBody}`

    setState("saving", true)
    const relativePath =
      state.editorMode === "edit" && state.editingRelativePath
        ? state.editingRelativePath
        : `.opencode/skills/${slug}/SKILL.md`

    const ok = await ctx.sdk.api.experimental.file
      .write({
        path: relativePath,
        location: loc,
        payload: new TextEncoder().encode(content),
      })
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to save skill", "Falha ao salvar skill"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    setState("saving", false)

    if (!ok) return
    setState("showEditor", false)
    showToast({ variant: "success", title: tr("Skill saved", "Skill salva"), description: relativePath })
    await ctx.sdk.api.location.reload().catch(() => undefined)
    await refresh()
  }

  const activateInSession = async (skill: SkillInfo) => {
    const ctx = workbench.activeServerCtx()
    const sessionID = workbench.targetSessionID()

    if (!ctx || !sessionID) {
      workbench.insertComposerText(`/${skill.name} `)
      showToast({
        variant: "default",
        title: tr("Inserted /{{name}} into composer", "Inserido /{{name}} no composer", { name: skill.name }),
      })

      return
    }

    setState("activatingId", skill.id)

    const ok = await ctx.sdk.api.experimental.session
      .skill({ sessionID, id: skill.id, resume: false })
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to activate skill", "Falha ao ativar skill"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    setState("activatingId", undefined)

    if (ok) {
      showToast({
        variant: "success",
        title: tr("Skill activated in current session", "Skill ativada na sessão atual"),
        description: skill.name,
      })
    }
  }

  return (
    <ManagementPageShell
      title={tr("Skills", "Skills")}
      subtitle={tr(
        "Browse discovered skills, create or edit workspace SKILL.md definitions, and activate skills in your sessions.",
        "Explore skills descobertas, crie ou edite arquivos SKILL.md no workspace e ative skills nas suas sessões.",
      )}
      icon={<SkillsSparkIcon size={18} />}
      badge={`${skills().length}`}
      actions={
        <>
          <Button variant="ghost-muted" size="normal" onClick={() => void refresh()}>
            {tr("Refresh", "Atualizar")}
          </Button>
          <Button variant="contrast" size="normal" onClick={openCreate}>
            <PlusSmallIcon size={14} />
            <span>{tr("New Skill", "Nova Skill")}</span>
          </Button>
        </>
      }
      toolbar={
        <input
          type="search"
          value={state.query}
          onInput={(e) => setState("query", e.currentTarget.value)}
          placeholder={tr("Search skills by name, description, or path...", "Pesquisar skills por nome ou caminho...")}
          class="h-8 w-full max-w-[360px] rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 text-[12px] text-v2-text-text-base placeholder:text-v2-text-text-faint focus:border-v2-border-border-focus focus:outline-none"
        />
      }
    >
      <Show when={state.showEditor}>
        <form data-slot="agents-mgmt-card" class="flex flex-col gap-3 p-4" onSubmit={(e) => void saveSkill(e)}>
          <div class="text-[13px] font-semibold text-v2-text-text-base">
            {state.editorMode === "create"
              ? tr("Create Workspace Skill (.opencode/skills/<name>/SKILL.md)", "Criar Skill no Workspace (.opencode/skills/<name>/SKILL.md)")
              : tr("Edit Skill ({{name}})", "Editar Skill ({{name}})", { name: state.skillName })}
          </div>

          <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label class="flex flex-col gap-1 text-[12px]">
              <span class="text-v2-text-text-muted">{tr("Skill Slug / Name", "Identificador da Skill")}</span>
              <input
                type="text"
                required
                disabled={state.editorMode === "edit"}
                value={state.skillName}
                placeholder="code-review-checklist"
                onInput={(e) => setState("skillName", e.currentTarget.value)}
                class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 font-mono text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none disabled:opacity-60"
              />
            </label>

            <label class="flex flex-col gap-1 text-[12px]">
              <span class="text-v2-text-text-muted">{tr("Description", "Descrição")}</span>
              <input
                type="text"
                value={state.skillDescription}
                placeholder={tr("When the agent should invoke this skill", "Quando o agente deve usar esta skill")}
                onInput={(e) => setState("skillDescription", e.currentTarget.value)}
                class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
              />
            </label>
          </div>

          <label class="flex flex-col gap-1 text-[12px]">
            <span class="text-v2-text-text-muted">SKILL.md Content</span>
            <textarea
              rows={9}
              value={state.skillBody}
              onInput={(e) => setState("skillBody", e.currentTarget.value)}
              class="rounded-md border border-v2-border-border-base bg-v2-background-bg-base p-2.5 font-mono text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
            />
          </label>

          <div class="flex justify-end gap-2">
            <Button type="button" variant="ghost-muted" size="normal" onClick={() => setState("showEditor", false)}>
              {tr("Cancel", "Cancelar")}
            </Button>
            <Button type="submit" variant="contrast" size="normal" disabled={state.saving}>
              {state.saving ? tr("Saving...", "Salvando...") : tr("Save SKILL.md", "Salvar SKILL.md")}
            </Button>
          </div>
        </form>
      </Show>

      <Show when={state.loading && skills().length === 0}>
        <div class="flex items-center gap-2 py-8 text-[12.5px] text-v2-text-text-muted">
          <Loader class="size-4" />
          <span>{tr("Discovering skills...", "Carregando skills...")}</span>
        </div>
      </Show>

      <Show
        when={filtered().length > 0}
        fallback={
          <Show when={!state.loading}>
            <div data-slot="agents-mgmt-card" class="p-8 text-center text-[12.5px] text-v2-text-text-muted">
              {tr("No skills found in this workspace.", "Nenhuma skill encontrada neste workspace.")}
            </div>
          </Show>
        }
      >
        <div class="grid grid-cols-1 gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
          <div class="flex flex-col gap-1.5">
            <For each={filtered()}>
              {(skill) => (
                <button
                  type="button"
                  data-slot="agents-mgmt-card"
                  class="flex flex-col gap-1 p-3 text-start"
                  classList={{
                    "border-v2-border-border-focus bg-v2-background-bg-layer-02": selected()?.id === skill.id,
                  }}
                  onClick={() => setState("selectedId", skill.id)}
                >
                  <div class="flex items-center justify-between gap-2">
                    <span class="truncate text-[13px] font-semibold text-v2-text-text-base">{skill.name}</span>
                    <Show when={skill.autoinvoke}>
                      <span data-slot="agents-badge" data-tone="accent">auto</span>
                    </Show>
                  </div>
                  <Show when={skill.description}>
                    <span class="line-clamp-2 text-[11.5px] text-v2-text-text-muted">{skill.description}</span>
                  </Show>
                </button>
              )}
            </For>
          </div>

          <Show when={selected()}>
            {(item) => (
              <div data-slot="agents-mgmt-card" class="flex flex-col gap-3 p-4">
                <div class="flex flex-wrap items-start justify-between gap-2 border-b border-v2-border-border-muted pb-3">
                  <div class="min-w-0">
                    <div class="text-[15px] font-semibold text-v2-text-text-base">{item().name}</div>
                    <div class="mt-0.5 truncate font-mono text-[11px] text-v2-text-text-faint">{item().path}</div>
                  </div>
                  <div class="flex shrink-0 items-center gap-1.5">
                    <Button variant="ghost-muted" size="small" onClick={() => openEdit(item())}>
                      {tr("Edit", "Editar")}
                    </Button>
                    <Button
                      variant="contrast"
                      size="small"
                      disabled={state.activatingId === item().id}
                      onClick={() => void activateInSession(item())}
                    >
                      {tr("Activate in Session", "Ativar na Sessão")}
                    </Button>
                  </div>
                </div>

                <Show when={item().description}>
                  <p class="text-[12.5px] text-v2-text-text-muted">{item().description}</p>
                </Show>

                <pre
                  data-scrollable
                  class="max-h-[460px] overflow-y-auto rounded-md border border-v2-border-border-muted bg-v2-background-bg-base p-3 font-mono text-[11.5px] leading-[1.55] whitespace-pre-wrap text-v2-text-text-base"
                >
                  {item().content}
                </pre>
              </div>
            )}
          </Show>
        </div>
      </Show>
    </ManagementPageShell>
  )
}
