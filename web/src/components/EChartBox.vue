<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Anchor, ChartSpec } from '@/api/types'

defineOptions({ name: 'EChartBox' })

const props = defineProps<{ spec: ChartSpec }>()
const emit = defineEmits<{ pick: [anchor: Anchor] }>()

const host = ref<HTMLDivElement | null>(null)
let chart: import('echarts').ECharts | null = null
let ro: ResizeObserver | null = null

const PALETTE = ['#b63b2b', '#c68b2c', '#2e7d6b', '#4d6f8c', '#8c5a3c', '#7a638e']

async function renderChart(): Promise<void> {
  if (!host.value) return
  if (!chart) {
    const echarts = await import('echarts')
    if (!host.value) return
    chart = echarts.init(host.value)
    chart.on('click', (params: { dataIndex?: number }) => {
      const idx = params.dataIndex ?? -1
      const item = props.spec.items[idx]
      if (item?.anchor) emit('pick', item.anchor)
    })
  }

  const items = props.spec.items
  if (props.spec.kind === 'pie') {
    chart.setOption({
      color: PALETTE,
      tooltip: {
        trigger: 'item',
        confine: true,
        extraCssText: 'max-width:210px;white-space:normal;word-break:break-all;font-size:11px;line-height:1.45;padding:6px 8px;',
        formatter: (p: { name: string; value: number; percent: number }) =>
          `${p.name}: ${p.value} 项 (${p.percent}%)<br/><span style="font-size:10px;opacity:.75">点击定位文稿</span>`,
      },
      series: [
        {
          type: 'pie',
          radius: ['38%', '68%'],
          center: ['50%', '54%'],
          label: { fontSize: 11, color: '#4c463d' },
          data: items.map((it) => ({ name: it.name, value: it.value })),
        },
      ],
    })
  } else {
    chart.setOption({
      color: [props.spec.kind === 'timeline' ? '#2e7d6b' : '#b63b2b'],
      grid: { left: 10, right: 14, top: 14, bottom: 26, containLabel: true },
      tooltip: {
        trigger: 'axis',
        confine: true,
        extraCssText: 'max-width:210px;white-space:normal;word-break:break-all;font-size:11px;line-height:1.45;padding:6px 8px;',
        formatter: (arr: Array<{ dataIndex?: number }>) => {
          const idx = arr?.[0]?.dataIndex ?? -1
          const it = items[idx]
          if (!it) return ''
          return `${it.name}<br/><b>${it.raw}</b><br/><span style="font-size:10px;opacity:.75">点击定位文稿</span>`
        },
      },
      xAxis: {
        type: 'category',
        data: items.map((it) => (it.name.length > 7 ? it.name.slice(0, 7) + '…' : it.name)),
        axisLabel: { fontSize: 10, color: '#6b6357', interval: 0, rotate: items.length > 5 ? 25 : 0 },
        axisLine: { lineStyle: { color: 'rgba(76,70,61,.2)' } },
      },
      yAxis: {
        type: 'value',
        axisLabel: { fontSize: 10, color: '#6b6357' },
        splitLine: { lineStyle: { color: 'rgba(76,70,61,.08)' } },
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: 24,
          itemStyle: { borderRadius: [4, 4, 0, 0] },
          data: items.map((it) => it.value),
        },
      ],
    })
  }
}

onMounted(() => {
  void renderChart()
  if (host.value && typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => chart?.resize())
    ro.observe(host.value)
  }
})

watch(
  () => props.spec,
  () => {
    void renderChart()
  },
  { deep: true },
)

onBeforeUnmount(() => {
  ro?.disconnect()
  ro = null
  chart?.dispose()
  chart = null
})
</script>

<template>
  <div class="ec-card">
    <div class="ec-hd">
      <b>{{ spec.title }}</b>
      <span>{{ spec.subtitle }}</span>
    </div>
    <div ref="host" class="ec-canvas"></div>
  </div>
</template>

<style scoped>
.ec-card {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--sunken);
  padding: 8px 10px;
}
.ec-hd {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-bottom: 4px;
}
.ec-hd b {
  font-size: 12px;
  color: var(--txt);
}
.ec-hd span {
  font-size: 10.5px;
  color: var(--muted);
}
.ec-canvas {
  width: 100%;
  height: 176px;
}
</style>
