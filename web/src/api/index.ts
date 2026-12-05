import { request } from './http'
import type {
  AnalyzeIn,
  AnalyzeResult,
  ArtifactsAdminConfig,
  ArtifactsAdminResult,
  CapabilitySchema,
  ChatIn,
  ConversationResult,
  CreateJobIn,
  GlossResult,
  Health,
  Job,
  JobSummary,
  ParagraphIn,
  PipelineDef,
  PolicyDetail,
  ReaderArtifacts,
  RevisionResult,
  SearchResult,
  UnitsResult,
} from './types'

/**
 * 全部后端调用集中在这里。
 * 视图层只调用语义化方法，不出现路径字符串 —— 接口调整时只改这一个文件。
 */
export const api = {
  health: () => request<Health>('/api/health', { timeout: 6000 }),

  capabilities: () => request<CapabilitySchema>('/api/skills/capabilities', { timeout: 8000 }),

  skills: () => request<{ ok: boolean; skills: unknown[] }>('/api/skills', { timeout: 8000 }),

  analyze: (body: AnalyzeIn) => request<AnalyzeResult>('/api/analyze', { method: 'POST', body }),

  pipeline: {
    get: () => request<PipelineDef>('/api/pipeline'),
    put: (def: PipelineDef) => request<PipelineDef>('/api/pipeline', { method: 'PUT', body: def }),
    reset: () => request<PipelineDef>('/api/pipeline/reset', { method: 'POST' }),
  },

  adminArtifacts: {
    get: () => request<ArtifactsAdminResult>('/api/admin/artifacts'),
    put: (cfg: ArtifactsAdminConfig) =>
      request<ArtifactsAdminResult>('/api/admin/artifacts', { method: 'PUT', body: cfg }),
    reset: () => request<ArtifactsAdminResult>('/api/admin/artifacts/reset', { method: 'POST' }),
  },

  /**
   * 阅读增强产物。传的是「读页上已经排好版的段落数组」，
   * 所以返回的 anchor.start 可以直接当纸上字符偏移用，不需要二次换算。
   * 超时给 20s：几百段的抽句是纯 Python 规则，正常不到 50ms，慢只可能是服务在冷启动。
   */
  reader: {
    artifacts: (paragraphs: ParagraphIn[], docId = 'doc-001') =>
      request<ReaderArtifacts>('/api/reader/artifacts', {
        method: 'POST',
        body: { paragraphs, docId },
        timeout: 20_000,
      }),

    search: (paragraphs: ParagraphIn[], q: string, scope: 'doc' | 'section' | 'kb' = 'doc', section?: number | null) =>
      request<SearchResult>('/api/reader/search', {
        method: 'POST',
        body: { paragraphs, q, scope, section: section ?? null },
        timeout: 15_000,
      }),

    gloss: (paragraphs: ParagraphIn[], term: string, context = '') =>
      request<GlossResult>('/api/reader/gloss', {
        method: 'POST',
        body: { paragraphs, term, context },
        timeout: 15_000,
      }),

    policy: (paragraphs: ParagraphIn[], term: string, policySource = '') =>
      request<PolicyDetail>('/api/reader/policy', {
        method: 'POST',
        body: { paragraphs, term, policySource },
        timeout: 20_000,
      }),
  },

  jobs: {
    list: () => request<{ ok: boolean; jobs: JobSummary[] }>('/api/jobs'),

    create: (body: CreateJobIn) => request<{ ok: boolean; job: Job }>('/api/jobs', { method: 'POST', body }),

    get: (id: string) => request<{ ok: boolean; job: Job }>(`/api/jobs/${encodeURIComponent(id)}`),

    runStage: (id: string, stage: string, force = false) =>
      request<{ ok: boolean; job: Job; skipped?: boolean }>(
        `/api/jobs/${encodeURIComponent(id)}/stages/${encodeURIComponent(stage)}/run`,
        { method: 'POST', body: { force } },
      ),

    putArtifact: (id: string, stage: string, artifact: unknown) =>
      request<{ ok: boolean; job: Job }>(`/api/jobs/${encodeURIComponent(id)}/stages/${encodeURIComponent(stage)}`, {
        method: 'PUT',
        body: { artifact },
      }),

    xml: (id: string) => request<{ ok: boolean; xml: string }>(`/api/jobs/${encodeURIComponent(id)}/xml`),

    /** 可修订单元：哪一幕、哪一段、当前什么特效 */
    units: (id: string) => request<UnitsResult>(`/api/jobs/${encodeURIComponent(id)}/units`, { timeout: 20_000 }),

    /** 对话时间线 */
    conversation: (id: string) =>
      request<ConversationResult>(`/api/jobs/${encodeURIComponent(id)}/conversation`, { timeout: 20_000 }),

    clearConversation: (id: string) =>
      request<{ ok: boolean }>(`/api/jobs/${encodeURIComponent(id)}/conversation`, { method: 'DELETE' }),

    /** 连续对话：不指定 scene 时改整段产物 */
    chat: (id: string, body: ChatIn) =>
      request<RevisionResult>(`/api/jobs/${encodeURIComponent(id)}/chat`, { method: 'POST', body }),

    /** 定向重试：只改一幕（scene 可传 0 基下标或 ref 如 s1） */
    retryScene: (id: string, scene: string, instruction: string, segment?: string | null) =>
      request<RevisionResult>(`/api/jobs/${encodeURIComponent(id)}/scenes/${encodeURIComponent(scene)}/retry`, {
        method: 'POST',
        body: { instruction, segment: segment ?? null },
      }),

    /** 按段落重编：只重排这一段（1~3 幕），其它段不动 */
    retryParagraph: (id: string, paragraph: number, instruction: string) =>
      request<RevisionResult>(`/api/jobs/${encodeURIComponent(id)}/paragraphs/${paragraph}/retry`, {
        method: 'POST',
        body: { instruction },
      }),

    revert: (id: string, turnId: string) =>
      request<RevisionResult>(
        `/api/jobs/${encodeURIComponent(id)}/conversation/${encodeURIComponent(turnId)}/revert`,
        { method: 'POST' },
      ),
  },
}

export type Api = typeof api
