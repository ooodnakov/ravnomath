<script setup lang="ts">
import { computed, ref, useId } from 'vue'

type SheetTab = 'grading' | 'diagram' | 'fsrs'
type DiagramKind = 'geometry' | 'plot'

interface FractionOption {
  value: string
  ok: boolean
  note: string
}

interface ExprOption {
  value: string
  ok: boolean
  note: string
}

const activeTab = ref<SheetTab>('grading')
const diagramKind = ref<DiagramKind>('geometry')
const selectedFraction = ref<string>('1/2')
const selectedExpr = ref<string>('x + 6')
const panelId = useId()

const fractionOptions: readonly FractionOption[] = [
  { value: '1/2', ok: true, note: 'Верно · 1·4 = 2·2' },
  { value: '2/4', ok: true, note: 'Верно · эквивалентна 1/2' },
  { value: '3/6', ok: true, note: 'Верно · 3·2 = 6·1' },
  { value: '2/3', ok: false, note: 'Неверно · 2·2 ≠ 3·1' },
]

const exprOptions: readonly ExprOption[] = [
  { value: 'x + 6', ok: true, note: 'Верно · expression.ts, без eval' },
  { value: '6 + x', ok: true, note: 'Верно · эквивалентно в контрольных точках' },
  { value: '2x + 6', ok: false, note: 'Неверно · при x = 1: 8 ≠ 7' },
]

const fractionVerdict = computed(
  () => fractionOptions.find((item) => item.value === selectedFraction.value) ?? fractionOptions[0]
)

const exprVerdict = computed(
  () => exprOptions.find((item) => item.value === selectedExpr.value) ?? exprOptions[0]
)

const masteryRows = [
  { topic: 'Дроби и проценты', pct: 94, status: 'Стабильно', warn: false },
  { topic: 'Линейные уравнения', pct: 81, status: 'Повтор через 6 дн.', warn: false },
  { topic: 'Квадратные корни', pct: 54, status: 'К повторению', warn: true },
] as const

const diagramCode = computed(() =>
  diagramKind.value === 'geometry'
    ? 'point: A 40 60 · C 40 180 · B 200 180\nsegment: A C "3" · C B "4" · A B "5"\nright-angle: A C B · angle: C B A "α"'
    : 'x: -3..5 · y: -5..6\nfn: x^2 - 2*x - 3 · fn: x - 1\npoint: (1, -4) "Вершина (1; -4)"'
)
</script>

<template>
  <section class="rm-sheet" aria-label="Интерактивный пример платформы RavnoMath">
    <div class="rm-sheet-bar">
      <span class="rm-sheet-host">ravnomath.ru</span>
      <div class="rm-tabs" role="tablist" aria-label="Разделы примера">
        <button
          type="button"
          role="tab"
          :aria-selected="activeTab === 'grading'"
          :aria-controls="panelId"
          class="rm-tab"
          :class="{ active: activeTab === 'grading' }"
          @click="activeTab = 'grading'"
        >
          Автопроверка
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="activeTab === 'diagram'"
          :aria-controls="panelId"
          class="rm-tab"
          :class="{ active: activeTab === 'diagram' }"
          @click="activeTab = 'diagram'"
        >
          Урок и SVG
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="activeTab === 'fsrs'"
          :aria-controls="panelId"
          class="rm-tab"
          :class="{ active: activeTab === 'fsrs' }"
          @click="activeTab = 'fsrs'"
        >
          FSRS и MCP
        </button>
      </div>
    </div>

    <div :id="panelId" class="rm-body" role="tabpanel">
      <div v-if="activeTab === 'grading'" class="rm-stack">
        <div class="rm-task">
          <div class="rm-task-head">
            <span class="rm-task-label">Задание 1.1 · Дроби</span>
            <span class="rm-task-type">fraction</span>
          </div>
          <p class="rm-task-prompt">Сократи дробь <code>2/4</code></p>
          <div class="rm-choice-row" role="group" aria-label="Варианты ответа по дробям">
            <button
              v-for="opt in fractionOptions"
              :key="opt.value"
              type="button"
              class="rm-choice"
              :class="{ selected: selectedFraction === opt.value }"
              :aria-pressed="selectedFraction === opt.value"
              @click="selectedFraction = opt.value"
            >
              {{ opt.value }}
            </button>
          </div>
          <div class="rm-verdict" :class="fractionVerdict.ok ? 'is-ok' : 'is-bad'">
            <span class="rm-dot" aria-hidden="true" />
            <span>{{ fractionVerdict.note }}</span>
          </div>
        </div>

        <div class="rm-task">
          <div class="rm-task-head">
            <span class="rm-task-label">Задание 2 · Алгебра</span>
            <span class="rm-task-type">expression</span>
          </div>
          <p class="rm-task-prompt">Упрости выражение <code>2(x + 3) - x</code></p>
          <div class="rm-choice-row" role="group" aria-label="Варианты алгебраического ответа">
            <button
              v-for="opt in exprOptions"
              :key="opt.value"
              type="button"
              class="rm-choice"
              :class="{ selected: selectedExpr === opt.value }"
              :aria-pressed="selectedExpr === opt.value"
              @click="selectedExpr = opt.value"
            >
              {{ opt.value }}
            </button>
          </div>
          <div class="rm-verdict" :class="exprVerdict.ok ? 'is-ok' : 'is-bad'">
            <span class="rm-dot" aria-hidden="true" />
            <span>{{ exprVerdict.note }}</span>
          </div>
        </div>
      </div>

      <div v-else-if="activeTab === 'diagram'" class="rm-stack">
        <div class="rm-diag-bar">
          <span class="rm-task-label">
            {{ diagramKind === 'geometry' ? 'Прямоугольный треугольник ABC' : 'Парабола и прямая' }}
          </span>
          <div class="rm-seg" role="group" aria-label="Тип диаграммы">
            <button
              type="button"
              class="rm-seg-btn"
              :class="{ active: diagramKind === 'geometry' }"
              :aria-pressed="diagramKind === 'geometry'"
              @click="diagramKind = 'geometry'"
            >
              geometry
            </button>
            <button
              type="button"
              class="rm-seg-btn"
              :class="{ active: diagramKind === 'plot' }"
              :aria-pressed="diagramKind === 'plot'"
              @click="diagramKind = 'plot'"
            >
              plot
            </button>
          </div>
        </div>

        <div class="rm-svg-stage">
          <svg
            v-if="diagramKind === 'geometry'"
            class="rm-svg"
            viewBox="0 0 300 175"
            role="img"
            aria-label="Прямоугольный треугольник ABC со сторонами 3, 4 и 5"
          >
            <polygon
              points="64,28 64,142 224,142"
              class="rm-poly-fill"
              stroke="currentColor"
              stroke-width="2"
              stroke-linejoin="round"
            />
            <path d="M64 128 H78 V142" fill="none" class="rm-accent-stroke" stroke-width="1.8" />
            <path d="M196 142 A28 28 0 0 1 202 126" fill="none" class="rm-accent-stroke" stroke-width="1.8" />
            <circle cx="64" cy="28" r="3.5" class="rm-accent-fill" />
            <circle cx="64" cy="142" r="3.5" class="rm-accent-fill" />
            <circle cx="224" cy="142" r="3.5" class="rm-accent-fill" />
            <text x="50" y="24" class="rm-svg-label">A</text>
            <text x="48" y="154" class="rm-svg-label">C</text>
            <text x="231" y="150" class="rm-svg-label">B</text>
            <text x="46" y="90" class="rm-svg-measure">3</text>
            <text x="140" y="160" class="rm-svg-measure">4</text>
            <text x="150" y="76" class="rm-svg-measure rm-accent-text">5</text>
            <text x="180" y="135" class="rm-svg-measure rm-accent-text">α</text>
          </svg>

          <svg
            v-else
            class="rm-svg"
            viewBox="0 0 300 175"
            role="img"
            aria-label="График параболы y = x^2 - 2x - 3 и прямой y = x - 1"
          >
            <line x1="26" y1="84" x2="274" y2="84" class="rm-axis" stroke-width="1.2" />
            <line x1="118" y1="16" x2="118" y2="162" class="rm-axis" stroke-width="1.2" />
            <path
              d="M68 18 Q146 266 224 18"
              fill="none"
              class="rm-accent-stroke"
              stroke-width="2.2"
              stroke-linecap="round"
            />
            <line
              x1="54"
              y1="146"
              x2="246"
              y2="38"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-dasharray="5 4"
            />
            <circle cx="146" cy="142" r="4" class="rm-accent-fill" />
            <text x="266" y="78" class="rm-svg-measure">x</text>
            <text x="125" y="25" class="rm-svg-measure">y</text>
            <text x="156" y="152" class="rm-svg-measure rm-accent-text">Вершина (1; -4)</text>
            <text x="186" y="34" class="rm-svg-measure">y = x - 1</text>
          </svg>
        </div>

        <pre class="rm-code-mini"><code>{{ diagramCode }}</code></pre>
      </div>

      <div v-else class="rm-stack">
        <div class="rm-task">
          <div class="rm-task-head">
            <span class="rm-task-label">Освоение тем · FSRS</span>
            <span class="rm-task-type">topic_mastery</span>
          </div>
          <div class="rm-mastery-list">
            <div v-for="row in masteryRows" :key="row.topic" class="rm-mastery-row">
              <div class="rm-mastery-top">
                <span class="rm-mastery-topic">{{ row.topic }}</span>
                <span class="rm-mastery-meta" :class="{ warn: row.warn }">
                  {{ row.pct }}% · {{ row.status }}
                </span>
              </div>
              <div class="rm-track" aria-hidden="true">
                <span
                  class="rm-fill"
                  :class="{ warn: row.warn }"
                  :style="{ width: `${row.pct}%` }"
                />
              </div>
            </div>
          </div>
        </div>

        <div class="rm-task">
          <div class="rm-task-head">
            <span class="rm-task-label">MCP для ИИ-ассистентов</span>
            <span class="rm-task-type">/api/mcp</span>
          </div>
          <p class="rm-mcp-line">
            Streamable HTTP · OAuth 2.1 + PKCE + DCR · 17 инструментов преподавателя и 11 ученика
          </p>
        </div>
      </div>
    </div>

    <div class="rm-sheet-foot">
      <span>Демонстрационный пример</span>
      <span>Bun · Hono · React · Postgres</span>
    </div>
  </section>
</template>

<style scoped>
.rm-sheet {
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background-color: var(--vp-c-bg-elv);
  color: var(--vp-c-text-1);
  overflow: hidden;
  text-align: left;
}

.rm-sheet-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--vp-c-divider);
  background-color: var(--vp-c-bg-alt);
}

.rm-sheet-host {
  font-family: var(--vp-font-family-mono);
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--vp-c-text-2);
}

.rm-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.rm-tab {
  min-height: 44px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--vp-c-text-2);
  font-family: var(--vp-font-family-base);
  font-size: 0.8125rem;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

@media (max-width: 479px) {
  .rm-tab {
    padding: 0 8px;
    font-size: 0.78125rem;
  }
}

.rm-tab:hover {
  color: var(--vp-c-text-1);
  background-color: var(--vp-c-bg-soft);
}

.rm-tab.active {
  border-color: var(--vp-c-divider);
  background-color: var(--vp-c-bg-elv);
  color: var(--vp-c-brand-1);
  font-weight: 600;
}

.rm-body {
  padding: 14px;
}

.rm-stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.rm-task {
  padding: 12px 14px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background-color: var(--vp-c-bg-soft);
}

.rm-task-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.rm-task-label {
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--vp-c-text-1);
}

.rm-task-type {
  font-family: var(--vp-font-family-mono);
  font-size: 0.75rem;
  color: var(--vp-c-text-2);
  background-color: var(--vp-c-bg-alt);
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  padding: 1px 7px;
}

.rm-task-prompt {
  margin: 0 0 10px;
  font-size: 0.875rem;
  line-height: 1.5;
  color: var(--vp-c-text-2);
}

.rm-task-prompt code {
  font-family: var(--vp-font-family-mono);
  font-size: 0.875rem;
  color: var(--vp-c-text-1);
  background-color: var(--vp-c-bg-alt);
  border-radius: 5px;
  padding: 1px 6px;
}

.rm-choice-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}

.rm-choice {
  min-height: 44px;
  min-width: 56px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid var(--vp-c-divider);
  background-color: var(--vp-c-bg-elv);
  color: var(--vp-c-text-1);
  font-family: var(--vp-font-family-mono);
  font-size: 0.8125rem;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}

.rm-choice:hover {
  border-color: var(--vp-c-brand-1);
}

.rm-choice.selected {
  border-color: var(--vp-c-brand-1);
  background-color: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-weight: 600;
}

.rm-verdict {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.8125rem;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.rm-dot {
  width: 7px;
  height: 7px;
  border-radius: 9999px;
  flex-shrink: 0;
}

.rm-verdict.is-ok {
  color: var(--vp-c-success-1);
}

.rm-verdict.is-ok .rm-dot {
  background-color: var(--vp-c-success-1);
}

.rm-verdict.is-bad {
  color: var(--vp-c-danger-1);
}

.rm-verdict.is-bad .rm-dot {
  background-color: var(--vp-c-danger-1);
}

.rm-diag-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.rm-seg {
  display: inline-flex;
  gap: 4px;
}

.rm-seg-btn {
  min-height: 44px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid var(--vp-c-divider);
  background-color: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-family: var(--vp-font-family-mono);
  font-size: 0.8125rem;
  cursor: pointer;
}

.rm-seg-btn.active {
  border-color: var(--vp-c-brand-1);
  background-color: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-weight: 600;
}

.rm-svg-stage {
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background-color: var(--vp-c-bg-soft);
  padding: 8px 12px;
}

.rm-svg {
  display: block;
  width: 100%;
  height: auto;
  max-height: 175px;
  color: var(--vp-c-text-1);
}

.rm-poly-fill {
  fill: color-mix(in srgb, var(--vp-c-brand-1) 8%, transparent);
}

.rm-accent-stroke {
  stroke: var(--vp-c-brand-1);
}

.rm-accent-fill {
  fill: var(--vp-c-brand-1);
}

.rm-axis {
  stroke: var(--vp-c-border);
}

.rm-svg-label {
  font-family: var(--vp-font-family-display);
  font-size: 13px;
  font-weight: 700;
  fill: var(--vp-c-text-1);
}

.rm-svg-measure {
  font-family: var(--vp-font-family-mono);
  font-size: 11.5px;
  fill: var(--vp-c-text-2);
}

.rm-accent-text {
  fill: var(--vp-c-brand-1);
  font-weight: 600;
}

.rm-code-mini {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background-color: var(--vp-c-bg-alt);
  color: var(--vp-c-text-2);
  font-family: var(--vp-font-family-mono);
  font-size: 0.75rem;
  line-height: 1.55;
  overflow-x: auto;
}

.rm-mastery-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 8px;
}

.rm-mastery-row {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.rm-mastery-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 0.8125rem;
}

.rm-mastery-topic {
  color: var(--vp-c-text-1);
  font-weight: 500;
}

.rm-mastery-meta {
  font-family: var(--vp-font-family-mono);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  color: var(--vp-c-text-2);
}

.rm-mastery-meta.warn {
  color: var(--vp-c-warning-1);
}

.rm-track {
  height: 6px;
  border-radius: 9999px;
  background-color: var(--vp-c-bg-alt);
  overflow: hidden;
}

.rm-fill {
  display: block;
  height: 100%;
  border-radius: 9999px;
  background-color: var(--vp-c-brand-1);
}

.rm-fill.warn {
  background-color: var(--vp-c-warning-1);
}

.rm-mcp-line {
  margin: 4px 0 0;
  font-size: 0.8125rem;
  line-height: 1.55;
  color: var(--vp-c-text-2);
}

.rm-sheet-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  padding: 9px 14px;
  border-top: 1px solid var(--vp-c-divider);
  background-color: var(--vp-c-bg-alt);
  font-family: var(--vp-font-family-mono);
  font-size: 0.75rem;
  color: var(--vp-c-text-3);
}
</style>
