<script setup lang="ts">
import { computed, ref } from 'vue'
import { useSession } from '@/stores/session'
import { useUi } from '@/stores/ui'
import type { Turn } from '@/api/types'

/**
 * 修订面板：把「可修订单元 → 改这一幕 → 对话时间线 → 撤销」串成一条链。
 *
 * 与旧工作台的差别不在功能，而在职责：
 * 这里只负责表达意图，所有请求、串行化、刷新顺序都在 session store 里，
 * 避免出现「提交后一边刷新一边用旧 job 渲染」的竞态。
 */
const s = useSession()
const ui = useUi()

const selected = ref<string | null>(null)
const message = ref('')
const stage = ref('perform')
const propagate = ref(false)
const expanded = ref<string | null>(null)

const STAGES = ['classify', 'outline', 'plan', 'perform']

const selUnit = computed(() => s.units.find((u) => u.ref === selected.value) ?? null)
const canRetry = computed(() => !!selUnit.value && message.value.trim().length > 0 && !s.revBusy)
const canChat = computed(() => message.value.trim().length > 0 && !s.revBusy)

function pick(ref_: string): void {
  selected.value = selected.value === ref_ ? null : ref_
}

async function retry(): Promise<void> {
  if (!selected.value) {
    ui.push('先在左侧选一幕', 'err')
    return
  }
  const t = await s.retryScene(selected.value, message.value, null)
  if (t) message.value = ''
}

async function chat(): Promise<void> {
  const t = await s.chat({ message: message.value, stage: stage.value, propagate: propagate.value })
  if (t) message.value = ''
}

async function revert(t: Turn): Promise<void> {
  if (!window.confirm('撤销这一轮修订？产物会恢复到改之前。')) return
  await s.revert(t.id)
}

async function clear(): Promise<void> {
  if (!window.confirm('清空对话历史？产物不会变，快照仍保留。')) return
  await s.clearConversation()
}

function modeLabel(m: Turn['mode']): string {
  return m === 'scene' ? '定向' : m === 'revert' ? '撤销' : '对话'
}

function changeText(c: { path: string; before: unknown; after: unknown }): string {
  const b = typeof c.before === 'object' ? JSON.stringify(c.before) : String(c.before)
  const a = typeof c.after === 'object' ? JSON.stringify(c.after) : String(c.after)
  return `${c.path}: ${b} → ${a}`
}
</script>

<template>
  <aside class="rev">
    <div class="hd">
      <b>剧本微调</b>
      <span class="badge">{{ s.units.length }} 幕</span>
      <span class="badge">{{ s.turns.length }} 轮</span>
      <div class="grow"></div>
      <button class="btn sm" :disabled="!s.job" @click="s.refreshRevision()">刷新</button>
      <button class="btn sm" :disabled="!s.turns.length" @click="clear">清空</button>
    </div>

    <div class="body">
      <div class="units">
        <button
          v-for="u in s.units"
          :key="u.ref"
          class="unit"
          :class="{ on: selected === u.ref }"
          @click="pick(u.ref)"
        >
          <span class="r">{{ u.ref }}</span>
          <span class="t">{{ u.target || u.caption || u.role || '' }}</span>
          <span class="sk">{{ u.skill }}</span>
        </button>
        <p v-if="!s.units.length" class="empty">这一步还没有可修订的单元。先跑完「逐幕编排」。</p>
      </div>

      <div class="compose">
        <div class="ctx">
          <span v-if="selUnit" class="pill on">{{ selUnit.ref }} · {{ selUnit.tag || selUnit.skill }}</span>
          <span v-else class="pill">未选单幕：将对整篇剧本进行调整</span>
        </div>
        <div class="qchips">
          <button type="button" @click="message = '整体节奏更紧凑，缩短过场停顿'">节奏更紧凑</button>
          <button type="button" @click="message = '重点突出时间节点与红线要求'">突出时限红线</button>
          <button type="button" @click="message = '整体表现更庄重克制'">更庄重克制</button>
        </div>
        <textarea
          v-model="message"
          rows="3"
          spellcheck="false"
          placeholder="写清楚要改成什么，例如：这一幕太刺眼，换成缓慢浮现，时长加长一点"
          @keydown.ctrl.enter.prevent="selUnit ? retry() : chat()"
        />
        <div class="opts">
          <select v-model="stage" :disabled="!!selUnit">
            <option v-for="x in STAGES" :key="x" :value="x">{{ x }}</option>
          </select>
          <label class="prop" :class="{ off: !!selUnit }">
            <input v-model="propagate" type="checkbox" :disabled="!!selUnit" />
            连带重跑后续
          </label>
        </div>
        <div class="go">
          <button class="btn sm primary" :disabled="!canRetry" @click="retry">改这一幕</button>
          <button class="btn sm teal" :disabled="!canChat" @click="chat">继续对话</button>
          <span class="kbd">Ctrl+Enter</span>
        </div>
      </div>

      <div class="timeline">
        <div v-for="t in [...s.turns].reverse()" :key="t.id" class="turn" :class="t.mode">
          <div class="hrow">
            <span class="mode" :class="t.mode">{{ modeLabel(t.mode) }}</span>
            <span class="at">{{ t.at }}</span>
            <span v-if="t.reverted" class="rv">已撤销</span>
            <div class="grow"></div>
            <button
              v-if="t.mode !== 'revert' && !t.reverted"
              class="btn sm warn"
              :disabled="s.revBusy"
              @click="revert(t)"
            >
              撤销
            </button>
          </div>
          <div class="msg">{{ t.message }}</div>
          <div v-if="t.summary" class="sum">{{ t.summary }}</div>
          <div v-if="t.changes?.length" class="chg">
            <code v-for="(c, i) in t.changes.slice(0, 8)" :key="i">{{ changeText(c) }}</code>
          </div>
          <button v-if="t.raw" class="raw" @click="expanded = expanded === t.id ? null : t.id">
            {{ expanded === t.id ? '收起模型原话' : '看模型原话' }}
          </button>
          <pre v-if="expanded === t.id" class="rawbox">{{ t.raw }}</pre>
          <div class="foot">
            <span v-if="t.model">{{ t.model }}</span>
            <span v-if="t.latencyMs">{{ t.latencyMs }}ms</span>
            <span v-if="t.usage?.totalTokens">{{ t.usage.totalTokens }} tok</span>
            <span v-if="t.attempts && t.attempts > 1">尝试 {{ t.attempts }} 次</span>
          </div>
        </div>
        <p v-if="!s.turns.length" class="empty">还没有修订记录。改一次就会记一轮，可撤销。</p>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.rev {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-left: 1px solid var(--line);
  background: var(--sunken);
}
.hd {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--line);
  flex: 0 0 auto;
}
.hd b {
  font-size: 11px;
  letter-spacing: 0.06em;
}
.badge {
  font: 9px/1 var(--mono);
  color: var(--dim);
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 3px 6px;
}
.grow {
  flex: 1;
}

.body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.units {
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  border-bottom: 1px solid var(--line);
  max-height: 190px;
  overflow-y: auto;
}
.unit {
  display: flex;
  align-items: center;
  gap: 7px;
  text-align: left;
  border: 1px solid transparent;
  background: transparent;
  border-radius: 6px;
  padding: 5px 7px;
  cursor: pointer;
  color: var(--sub);
  transition: 0.14s;
  /* 单元行必须单行：一旦换行，右栏会变成高低不齐的卡片墙 */
  white-space: nowrap;
  overflow: hidden;
}
.unit:hover {
  background: var(--raise-1);
}
.unit.on {
  background: rgba(229, 180, 92, 0.1);
  border-color: rgba(229, 180, 92, 0.35);
  color: var(--txt);
}
.r {
  font: 9.5px/1 var(--mono);
  color: var(--gold);
  width: 20px;
  flex: 0 0 20px;
}
.t {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sk {
  flex: 0 0 auto;
  max-width: 58px;
  overflow: hidden;
  text-overflow: ellipsis;
  font: 9px/1 var(--mono);
  color: var(--dim);
}

.compose {
  padding: 9px 10px;
  border-bottom: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ctx .pill {
  display: inline-block;
  font: 9.5px/1 var(--mono);
  color: var(--dim);
  border: 1px dashed var(--line);
  border-radius: 999px;
  padding: 3px 7px;
}
.pill.on {
  color: var(--gold);
  border-style: solid;
  border-color: rgba(229, 180, 92, 0.4);
  background: var(--gold-soft);
}
textarea {
  width: 100%;
  resize: vertical;
  border: 1px solid var(--line-strong);
  border-radius: var(--r-sm);
  background: var(--sunken);
  color: var(--txt);
  font-size: 11.5px;
  line-height: 1.65;
  padding: 7px 9px;
  outline: none;
}
textarea:focus {
  border-color: rgba(229, 180, 92, 0.45);
}
.opts {
  display: flex;
  align-items: center;
  gap: 8px;
}
select {
  height: 24px;
  border-radius: 5px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--sub);
  font-size: 10.5px;
  padding: 0 5px;
  outline: none;
}
.prop {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 10px;
  color: var(--muted);
  cursor: pointer;
}
.prop.off {
  opacity: 0.4;
  cursor: not-allowed;
}
.go {
  display: flex;
  align-items: center;
  gap: 6px;
}
.kbd {
  margin-left: auto;
  font: 9px/1 var(--mono);
  color: var(--dim);
}

.prop input[type='checkbox'] {
  width: 12px;
  height: 12px;
  accent-color: var(--gold);
}

.timeline {
  padding: 8px 10px 16px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.turn {
  border: 1px solid var(--line);
  border-left: 2px solid var(--line-strong);
  border-radius: 8px;
  padding: 7px 9px;
  background: var(--raise-1);
}
.turn.scene {
  border-left-color: rgba(229, 180, 92, 0.6);
}
.turn.chat {
  border-left-color: rgba(95, 208, 192, 0.6);
}
.turn.revert {
  border-left-color: rgba(174, 53, 44, 0.5);
}
.hrow {
  display: flex;
  align-items: center;
  gap: 6px;
}
.mode {
  font: 9px/1 var(--mono);
  padding: 3px 5px;
  border-radius: 3px;
  background: var(--raise-2);
  color: var(--sub);
}
.mode.scene {
  color: var(--gold);
  background: var(--gold-soft);
}
.mode.chat {
  color: var(--teal);
  background: rgba(35, 127, 114, 0.08);
}
.at {
  font: 9px/1 var(--mono);
  color: var(--dim);
}
.rv {
  font: 9px/1 var(--mono);
  color: var(--red);
}
.msg {
  margin-top: 5px;
  font-size: 11px;
  line-height: 1.6;
  color: var(--txt);
  word-break: break-word;
}
.sum {
  margin-top: 3px;
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--teal);
}
.chg {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 5px;
}
.chg code {
  font: 9.5px/1.5 var(--mono);
  color: var(--dim);
  background: var(--sunken);
  padding: 2px 5px;
  border-radius: 3px;
  word-break: break-all;
}
.raw {
  margin-top: 5px;
  border: none;
  background: transparent;
  color: var(--muted);
  font-size: 9.5px;
  padding: 0;
  cursor: pointer;
  text-decoration: underline dotted;
}
.rawbox {
  margin: 4px 0 0;
  max-height: 160px;
  overflow: auto;
  white-space: pre-wrap;
  font: 9.5px/1.6 var(--mono);
  color: var(--muted);
  background: var(--sunken);
  border-radius: 5px;
  padding: 6px 7px;
}
.foot {
  display: flex;
  gap: 8px;
  margin-top: 5px;
  font: 9px/1 var(--mono);
  color: var(--dim);
}
.empty {
  margin: 6px 0;
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--dim);
}
.qchips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.qchips button {
  height: 22px;
  padding: 0 8px;
  border-radius: 5px;
  border: 1px solid var(--line);
  background: var(--sunken);
  color: var(--sub);
  font-size: 10.5px;
  cursor: pointer;
  transition: 0.15s;
}
.qchips button:hover {
  border-color: var(--gold-line);
  color: var(--gold);
}
</style>
