/**
 * 后端契约类型（来源：app/api.py + docs/INTEGRATION_REVISIONS.md）。
 * 只声明前端真正消费的字段；后端新增字段通过索引签名兼容，不让类型成为演进的阻力。
 */

export type Role = 'leader' | 'officer' | 'public'
export type Engine = 'auto' | 'rule' | 'llm-tools' | 'llm-json'

export type StageStatus = 'idle' | 'running' | 'done' | 'error' | 'edited'

export interface LlmState {
  configured: boolean
  provider?: string
  model?: string
}

export interface Health {
  ok: boolean
  version?: string
  skills?: number
  llm?: LlmState
  [k: string]: unknown
}

export interface CapabilitySpec {
  key: string
  label: string
  desc?: string
  [k: string]: unknown
}

export interface CapabilitySchema {
  ok: boolean
  capabilities?: CapabilitySpec[]
  presets?: Record<string, Record<string, boolean> | null>
  [k: string]: unknown
}

export interface ParagraphIn {
  k: string
  t: string
}

export interface AnalyzeIn {
  docId?: string
  docType?: string
  paragraphs?: ParagraphIn[]
  text?: string
  role?: Role
  engine?: Engine
  capabilities?: Record<string, boolean> | null
}

export interface Scene {
  skill?: string
  effect?: string
  tag?: string
  target?: string
  text?: string
  caption?: string
  dur?: number | string
  hold?: number | string
  why?: string
  [k: string]: unknown
}

export interface AnalyzeResult {
  ok: boolean
  scenes?: Scene[]
  meta?: Record<string, unknown>
  xml?: string
  negotiation?: Record<string, unknown>
  [k: string]: unknown
}

export interface StageDef {
  id: string
  name: string
  kind: 'llm' | 'code' | string
  prompt?: string
  desc?: string
  output?: string
  [k: string]: unknown
}

export interface PipelineDef {
  stages: StageDef[]
  [k: string]: unknown
}

export interface StageState {
  status: StageStatus
  at?: string
  ms?: number
  latencyMs?: number
  model?: string
  attempts?: number
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number }
  error?: string
  skipped?: boolean
  [k: string]: unknown
}

export interface Job {
  id: string
  title?: string
  docId?: string
  createdAt?: string
  stages: Record<string, StageState>
  artifacts: Record<string, unknown>
  definition?: PipelineDef
  xml?: string
  doneStages?: number
  [k: string]: unknown
}

export interface JobSummary {
  id: string
  title: string
  doneStages: number
  [k: string]: unknown
}

export interface UnitSegment {
  ref?: string
  paragraph?: number
  target?: string
  skill?: string
  caption?: string
  intensity?: number
  dur?: number
  hold?: number
  [k: string]: unknown
}

export interface RevisionUnit {
  index: number
  /** 场景引用，如 s1 —— 定向重试接口的 scene 参数 */
  ref: string
  paragraph?: number
  page?: number
  role?: string
  skill?: string
  tag?: string
  target?: string
  caption?: string
  why?: string
  segments?: UnitSegment[]
  [k: string]: unknown
}

export interface FieldChange {
  path: string
  before: unknown
  after: unknown
}

export type TurnMode = 'scene' | 'chat' | 'revert'

export interface Turn {
  id: string
  at?: string
  mode: TurnMode
  status?: string
  message?: string
  scope?: Record<string, unknown>
  summary?: string
  changes?: FieldChange[]
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number }
  model?: string
  attempts?: number
  latencyMs?: number
  raw?: string
  reverted?: boolean
  [k: string]: unknown
}

export interface UnitsResult {
  ok: boolean
  jobId: string
  count: number
  units: RevisionUnit[]
}

export interface ConversationResult {
  ok: boolean
  turns: Turn[]
}

export interface RevisionResult {
  ok: boolean
  turn?: Turn
  job?: Job
  usable?: boolean
}

export interface CreateJobIn {
  paragraphs: ParagraphIn[]
  docId?: string
  docType?: string
  role?: Role
}

export interface ChatIn {
  message: string
  stage?: string
  propagate?: boolean
}

/* ---------------- 阅读增强产物（全部由服务端规则产出，不调模型） ---------------- */

/** 原文锚点：段落下标 + 段内字符偏移。与批注 models 的 {p,start,len,quote} 同一套坐标。 */
export interface Anchor {
  p: number
  start: number
  len: number
  quote: string
}

export interface OutlineNode {
  p: number
  level: number
  label: string
}

export interface SummarySection {
  p: number
  title: string
  gist: string
  anchor?: Anchor
}

export interface DocSummary {
  /** extractive = 原文摘句，llm = 模型概括 */
  mode: 'extractive' | 'llm'
  abstract: { text: string; anchor: Anchor | null } | null
  sections: SummarySection[]
}

export interface DocMeta {
  docType: string
  docNumber: string
  issuer: string
  recipient: string
  date: string
  anchors: Record<string, Anchor>
}

export interface RiskItem {
  id: string
  level: 'high' | 'medium'
  keyword: string
  text: string
  anchor: Anchor
}

export interface CitationItem {
  id: string
  title: string
  kind: 'law' | 'docno'
  anchor: Anchor
}

export interface ChartItem {
  name: string
  value: number
  unit: string
  raw: string
  anchor: Anchor
}

export interface ChartSpec {
  id: string
  title: string
  subtitle: string
  kind: 'bar' | 'pie' | 'timeline'
  items: ChartItem[]
}

export interface ArtifactsAdminConfig {
  mode: 'auto' | 'rule' | 'llm'
  enabled: Record<string, boolean>
  limits: Record<string, number>
  chartTypes: Array<'bar' | 'pie' | 'timeline'>
  fingerprint?: string
}

export interface ArtifactsAdminResult {
  ok: boolean
  config: ArtifactsAdminConfig
  labels: Record<string, string>
}

export type KeypointType = 'goal' | 'task' | 'risk' | 'deadline'

export interface Keypoint {
  id: string
  type: KeypointType
  text: string
  anchor: Anchor
}

export interface TaskRow {
  id: string
  task: string
  owner: string
  deadline: string
  anchor: Anchor
}

export interface TimelineItem {
  p: number
  text: string
  anchor: Anchor
}

export interface TimelineNode {
  key: string
  label: string
  seq: number
  items: TimelineItem[]
}

export type NumberCategory = 'redline' | 'workload' | 'budget' | 'duration'

export interface NumberPoint {
  id: string
  value: string
  unit: string
  raw: string
  metric?: string
  category?: NumberCategory
  context?: string
  anchor: Anchor
}

export type TermLevel = 'L1' | 'L2'

export interface TermNote {
  id: string
  term: string
  gloss: string
  level: TermLevel
  /** defined=原文自带定义 / glossary=政策词典 / llm=语境释义 / manual=人工录入 */
  source: 'defined' | 'glossary' | 'llm' | 'manual'
  policySource?: string
  anchor: Anchor
}

export interface ReaderStats {
  paragraphs: number
  chars: number
  outline: number
  keypoints: number
  tasks: number
  timeline: number
  numbers: number
  charts?: number
  risks?: number
  citations?: number
  terms: number
  l1: number
  l2: number
}

export interface ReaderArtifacts {
  ok: boolean
  docId: string
  config?: ArtifactsAdminConfig
  stats: ReaderStats
  meta?: DocMeta
  outline: OutlineNode[]
  summary: DocSummary
  keypoints: Keypoint[]
  tasks: TaskRow[]
  timeline: TimelineNode[]
  numbers: NumberPoint[]
  charts?: ChartSpec[]
  risks?: RiskItem[]
  citations?: CitationItem[]
  terms: TermNote[]
}

export interface SearchHit {
  p: number
  start: number
  len: number
  quote: string
  before: string
  after: string
}

export interface SearchResult {
  ok: boolean
  hits: SearchHit[]
  total: number
  note: string
}

export interface GlossResult {
  ok: boolean
  term: string
  gloss: string
  source: 'defined' | 'glossary' | 'llm' | 'none'
  policySource?: string
  level?: TermLevel
  near?: string[]
  note: string
}

export interface PolicyDetail {
  ok: boolean
  kind: 'policy' | 'internal' | 'hint'
  term: string
  title: string
  docNo: string
  issuer: string
  effectiveDate: string
  article: string
  excerpt: string
  p?: number
}
