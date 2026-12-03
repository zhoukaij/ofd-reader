import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { api } from '@/api'
import { ApiError } from '@/api/http'
import type { ChatIn, Job, JobSummary, PipelineDef, RevisionUnit, StageDef, Turn } from '@/api/types'
import { useUi } from './ui'

/**
 * 编排会话：流程定义 + 任务现场 + 修订单元/对话时间线。
 * 所有后端写操作都经这里，视图不再自己 fetch —— 保证「跑完一步 → 刷新现场 → 刷新修订数据」顺序只有一份实现。
 */
export const useSession = defineStore('session', () => {
  const ui = useUi()

  const def = ref<PipelineDef | null>(null)
  const job = ref<Job | null>(null)
  const jobs = ref<JobSummary[]>([])
  const sel = ref<string | null>(null)
  const units = ref<RevisionUnit[]>([])
  const turns = ref<Turn[]>([])
  const busy = ref(false)
  const revBusy = ref(false)
  const booted = ref(false)

  const stages = computed<StageDef[]>(() => def.value?.stages ?? [])
  const curStage = computed<StageDef | null>(() => stages.value.find((s) => s.id === sel.value) ?? null)
  const jobId = computed(() => job.value?.id ?? null)

  const sceneRefs = computed(() => units.value.map((u) => u.ref))

  function fail(e: unknown, prefix: string): string {
    const msg = e instanceof ApiError ? e.hint : (e as Error)?.message ?? String(e)
    ui.push(prefix + msg, 'err')
    return msg
  }

  async function loadPipeline(): Promise<void> {
    def.value = await api.pipeline.get()
    if (!sel.value || !stages.value.some((s) => s.id === sel.value)) sel.value = stages.value[0]?.id ?? null
  }

  async function refreshJobs(): Promise<void> {
    const r = await api.jobs.list()
    jobs.value = r.jobs ?? []
  }

  /** 拉任务现场；revise=true 时顺带补修订数据（不阻塞主渲染） */
  async function loadJob(id: string, withRevision = true): Promise<void> {
    const r = await api.jobs.get(id)
    job.value = r.job
    if (!def.value && r.job.definition) def.value = r.job.definition
    if (!sel.value || !stages.value.some((s) => s.id === sel.value)) sel.value = stages.value[0]?.id ?? null
    units.value = []
    turns.value = []
    if (withRevision) void refreshRevision()
  }

  async function refreshRevision(): Promise<void> {
    const id = jobId.value
    if (!id) return
    try {
      const [u, c] = await Promise.all([api.jobs.units(id), api.jobs.conversation(id)])
      // 任务可能在请求期间被切换，丢弃过期结果
      if (jobId.value !== id) return
      units.value = u.units ?? []
      turns.value = c.turns ?? []
    } catch (e) {
      fail(e, '修订数据加载失败：')
    }
  }

  async function boot(): Promise<void> {
    if (booted.value) return
    busy.value = true
    try {
      await loadPipeline()
      await refreshJobs()
      // 默认打开「已跑完」的最近任务：只跑了一两步的半成品没有可修订单元，
      // 一进来就选中它，看上去像功能坏了。
      const total = stages.value.length
      const last = jobs.value.find((j) => j.doneStages >= total) ?? jobs.value[0]
      if (last) await loadJob(last.id)
      booted.value = true
    } catch (e) {
      fail(e, '初始化失败：')
    } finally {
      busy.value = false
    }
  }

  async function createJob(paragraphs: { k: string; t: string }[], docId = 'console'): Promise<boolean> {
    if (!paragraphs.length) {
      ui.push('先粘一份公文', 'err')
      return false
    }
    busy.value = true
    try {
      const r = await api.jobs.create({ paragraphs, docId })
      job.value = r.job
      sel.value = stages.value[0]?.id ?? null
      units.value = []
      turns.value = []
      await refreshJobs()
      ui.push('已建任务：' + (r.job.title ?? ''), 'ok')
      return true
    } catch (e) {
      fail(e, '建任务失败：')
      return false
    } finally {
      busy.value = false
    }
  }

  async function runStage(stage: string, force = false): Promise<boolean> {
    const id = jobId.value
    if (!id) {
      ui.push('先新建任务', 'err')
      return false
    }
    busy.value = true
    // 先本地置 running，让流程链立刻有反馈，不等网络
    if (job.value) job.value.stages = { ...job.value.stages, [stage]: { status: 'running' } }
    try {
      const r = await api.jobs.runStage(id, stage, force)
      if (jobId.value === id) job.value = r.job
      if (r.skipped) ui.push('这一步已有产物，直接复用（要重跑点「强制重跑」）', 'info')
      void refreshRevision()
      return true
    } catch (e) {
      if (job.value) job.value.stages = { ...job.value.stages, [stage]: { status: 'error' } }
      fail(e, '执行失败：')
      return false
    } finally {
      busy.value = false
    }
  }

  async function saveArtifact(stage: string, artifact: unknown): Promise<boolean> {
    const id = jobId.value
    if (!id) return false
    busy.value = true
    try {
      const r = await api.jobs.putArtifact(id, stage, artifact)
      if (jobId.value === id) job.value = r.job
      ui.push('产物已保存', 'ok')
      return true
    } catch (e) {
      fail(e, '保存失败：')
      return false
    } finally {
      busy.value = false
    }
  }

  /** 定向重试：只改一幕 */
  async function retryScene(scene: string, instruction: string, segment: string | null = null): Promise<Turn | null> {
    const id = jobId.value
    if (!id) return null
    if (!instruction.trim()) {
      ui.push('先写修改要求', 'err')
      return null
    }
    revBusy.value = true
    ui.push('提交修订，等待模型…')
    try {
      const r = await api.jobs.retryScene(id, scene, instruction.trim(), segment)
      if (r.job && jobId.value === id) job.value = r.job
      await refreshRevision()
      ui.push(r.turn?.summary || '修订完成', 'ok')
      return r.turn ?? null
    } catch (e) {
      fail(e, '修订失败：')
      return null
    } finally {
      revBusy.value = false
    }
  }

  /** 按段落重编：只重排这一段 */
  async function retryParagraph(paragraph: number, instruction: string): Promise<Turn | null> {
    const id = jobId.value
    if (!id) return null
    if (!instruction.trim()) {
      ui.push('先写修改要求', 'err')
      return null
    }
    revBusy.value = true
    ui.push(`提交第 ${paragraph} 段的重编，等待模型…`)
    try {
      const r = await api.jobs.retryParagraph(id, paragraph, instruction.trim())
      if (r.job && jobId.value === id) job.value = r.job
      await refreshRevision()
      ui.push(r.turn?.summary || '重编完成', 'ok')
      return r.turn ?? null
    } catch (e) {
      fail(e, '重编失败：')
      return null
    } finally {
      revBusy.value = false
    }
  }

  /** 连续对话：带历史，不指定幕则改整段产物 */
  async function chat(body: ChatIn): Promise<Turn | null> {
    const id = jobId.value
    if (!id) return null
    if (!body.message.trim()) {
      ui.push('先写修改要求', 'err')
      return null
    }
    revBusy.value = true
    ui.push('提交对话，等待模型…')
    try {
      const r = await api.jobs.chat(id, { ...body, message: body.message.trim() })
      if (r.job && jobId.value === id) job.value = r.job
      await refreshRevision()
      ui.push(r.turn?.summary || '已按你的要求改写', 'ok')
      return r.turn ?? null
    } catch (e) {
      fail(e, '对话失败：')
      return null
    } finally {
      revBusy.value = false
    }
  }

  async function revert(turnId: string): Promise<boolean> {
    const id = jobId.value
    if (!id) return false
    revBusy.value = true
    try {
      const r = await api.jobs.revert(id, turnId)
      if (r.job && jobId.value === id) job.value = r.job
      await refreshRevision()
      ui.push('已撤销该轮修订', 'ok')
      return true
    } catch (e) {
      fail(e, '撤销失败：')
      return false
    } finally {
      revBusy.value = false
    }
  }

  async function clearConversation(): Promise<void> {
    const id = jobId.value
    if (!id) return
    try {
      await api.jobs.clearConversation(id)
      turns.value = []
      ui.push('对话历史已清空（产物未变）', 'ok')
    } catch (e) {
      fail(e, '清空失败：')
    }
  }

  function select(id: string): void {
    sel.value = id
  }

  return {
    def, job, jobs, sel, units, turns, busy, revBusy, booted,
    stages, curStage, jobId, sceneRefs,
    boot, loadPipeline, loadJob, refreshJobs, refreshRevision,
    createJob, runStage, saveArtifact, retryScene, retryParagraph, chat, revert, clearConversation, select,
  }
})
