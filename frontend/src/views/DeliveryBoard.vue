<template>
  <section class="delivery-board" data-testid="delivery-board">
    <header class="board-head">
      <div>
        <h3>{{ title }}</h3>
        <p class="page-desc">
          核对实际档案与登记版本后再签收；撤回与补登不会改写历史回执。
        </p>
      </div>
      <label class="board-pick">
        <span>交接单</span>
        <select
          v-model="pickedHandover"
          data-testid="board-handover"
          :disabled="!!handoverId"
          @change="refresh"
        >
          <option value="">全部交接</option>
          <option v-for="item in handovers" :key="item.id" :value="String(item.id)">
            {{ item['登记编号'] || '交接 #' + item.id }} · {{ item['交接区段'] }}
          </option>
        </select>
      </label>
      <button class="btn ghost" type="button" data-testid="board-refresh" @click="refresh">刷新核对</button>
    </header>

    <p v-if="message" class="board-message" :class="{ error: messageError }" data-testid="board-message">
      {{ message }}
    </p>

    <div v-if="activeHandover" class="handover-check" data-testid="handover-check">
      <div>
        <strong>{{ activeHandover['登记编号'] || '交接 #' + activeHandover.id }}</strong>
        <span class="page-desc">
          区段 {{ activeHandover['交接区段'] }} · {{ activeHandover['交出人员'] }} → {{ activeHandover['接手人员'] }}
          · 档号 {{ activeHandover['档号'] || '未登记' }}
        </span>
      </div>
      <div class="check-actions">
        <span v-if="handoverCheck && handoverCheck.ok" class="ok-text" data-testid="handover-ready">
          交付档案核对通过
        </span>
        <span v-else-if="handoverCheck" class="error-text" data-testid="handover-blockers">
          {{ handoverCheck.blockers.join('；') }}
        </span>
        <button
          v-if="replacementArchiveNo"
          class="btn"
          type="button"
          data-testid="board-replace-archive"
          @click="replaceWithAlternative"
        >
          改用 {{ replacementArchiveNo }} 核对
        </button>
        <button
          class="btn primary"
          type="button"
          data-testid="board-confirm-handover"
          :disabled="!handoverCheck || !handoverCheck.ok || activeHandover.status === '已确认'"
          @click="confirmHandover"
        >
          {{ activeHandover.status === '已确认' ? '交接已确认' : '确认交接' }}
        </button>
      </div>
    </div>

    <div v-if="!visibleTodos.length" class="empty-state board-empty" data-testid="board-empty">
      {{ pickedHandover ? '该交接暂无档案交付待办，登记资料归档后会自动生成。' : '暂无档案交付待办，登记资料归档后会自动生成。' }}
    </div>

    <article
      v-for="todo in visibleTodos"
      :key="String(todo.id)"
      class="todo-card"
      :class="`todo-${todo.status}`"
      :data-testid="`todo-${todo['档号'] || todo['档案编号']}`"
      :data-status="String(todo.status)"
    >
      <div class="todo-main">
        <div class="todo-title">
          <strong>{{ todo['档案编号'] }}</strong>
          <span class="todo-status">{{ todo.status }}</span>
          <span class="page-desc">{{ todo['待办编号'] }}</span>
        </div>
        <dl class="todo-meta">
          <div><dt>登记版本</dt><dd>{{ todo['登记版本'] }}</dd></div>
          <div><dt>实际档案</dt><dd data-testid="todo-actual">{{ actualOf(todo) }}</dd></div>
          <div><dt>交接区段</dt><dd>{{ todo['交接区段'] || todo['区段编号'] || '—' }}</dd></div>
          <div><dt>回执</dt><dd>{{ todo['回执编号'] || '尚未签收' }}</dd></div>
          <div>
            <dt>经办</dt>
            <dd data-testid="todo-owner">
              {{ todo['经办角色'] || '接班人' }}
              <template v-if="todo['补交档号']">· 本次补交落在 {{ todo['补交档号'] }}</template>
            </dd>
          </div>
        </dl>
      </div>

      <div class="todo-actions">
        <button
          v-if="todo.status === '待签收'"
          class="btn primary"
          type="button"
          :data-testid="`sign-${todo['档案编号']}`"
          @click="sign(todo)"
        >
          核对并签收
        </button>
        <button
          v-if="todo.status === '待签收'"
          class="btn"
          type="button"
          :data-testid="`supplement-${todo['档案编号']}`"
          @click="enterSupplement(todo)"
        >
          进入补材料
        </button>
        <button
          v-if="todo.status === '已签收'"
          class="btn"
          type="button"
          :data-testid="`mark-supplement-${todo['档案编号']}`"
          @click="enterSupplement(todo)"
        >
          进入补材料
        </button>
        <button
          v-if="todo.status === '需补材料'"
          class="btn"
          type="button"
          :data-testid="`reopen-${todo['档案编号']}`"
          @click="reopen(todo)"
        >
          重开回执
        </button>
        <button
          v-if="todo.status === '需补材料'"
          class="btn primary"
          type="button"
          :data-testid="`supplement-original-${todo['档案编号']}`"
          @click="supplementToOriginal(todo)"
        >
          补交到原交接
        </button>
        <button
          v-if="todo.status === '待续办'"
          class="btn primary"
          type="button"
          :data-testid="`continue-${todo['档案编号']}`"
          @click="continueTodo(todo)"
        >
          完成续办
        </button>
      </div>

      <div v-if="todo.status === '需补材料'" class="transfer-row">
        <label>
          <span>转给档案员续办</span>
          <select v-model="transferTargets[String(todo.id)]" :data-testid="`transfer-target-${todo['档案编号']}`">
            <option value="">选择替代档案</option>
            <option v-for="item in continuationOptions(todo)" :key="item.id" :value="String(item['档案编号'])">
              {{ item['档案编号'] }} · 版本 {{ item['材料版本'] || item['生效版本'] || 'V1' }}
            </option>
          </select>
        </label>
        <button
          class="btn"
          type="button"
          :data-testid="`transfer-${todo['档案编号']}`"
          @click="transfer(todo)"
        >
          转办续办
        </button>
      </div>

      <div v-if="receiptFor(todo)" class="receipt" :data-testid="`receipt-${receiptFor(todo)?.['原档号']}`">
        <span class="receipt-title">签收回执 {{ receiptFor(todo)?.['回执编号'] }}</span>
        <span>原档号：{{ receiptFor(todo)?.['原档号'] }}</span>
        <span v-if="receiptFor(todo)?.['原档号'] !== todo['档案编号']">
          本次已按 {{ todo['档案编号'] }} 核对
        </span>
        <span>签收版本：{{ receiptFor(todo)?.['签收版本'] }}</span>
        <span>签收时间：{{ receiptFor(todo)?.['签收时间'] }}</span>
        <span>签收状态：{{ receiptFor(todo)?.['签收状态'] }}</span>
        <span>回执状态：{{ receiptFor(todo)?.['回执状态'] }}</span>
        <span v-if="receiptFor(todo)?.['承接档号']">承接档号：{{ receiptFor(todo)?.['承接档号'] }}</span>
        <span v-if="receiptFor(todo)?.['补交档号']">补交档号：{{ receiptFor(todo)?.['补交档号'] }}</span>
        <span v-if="receiptFor(todo)?.['补交时间']">补交时间：{{ receiptFor(todo)?.['补交时间'] }}</span>
        <span v-if="receiptFor(todo)?.['附件数']">附件数：{{ receiptFor(todo)?.['附件数'] }}</span>
      </div>
    </article>

    <details v-if="!handoverId && receipts.length" class="receipt-history" open>
      <summary>签收回执（按原档号留存）</summary>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>回执编号</th><th>原档号</th><th>签收版本</th><th>签收时间</th>
              <th>签收状态</th><th>回执状态</th><th>承接档号</th><th>补交档号</th><th>附件数</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="receipt in receipts" :key="String(receipt.id)" :data-testid="`receipt-row-${receipt['回执编号']}`">
              <td>{{ receipt['回执编号'] }}</td>
              <td>{{ receipt['原档号'] }}</td>
              <td>{{ receipt['签收版本'] }}</td>
              <td>{{ receipt['签收时间'] }}</td>
              <td>{{ receipt['签收状态'] }}</td>
              <td>{{ receipt['回执状态'] }}</td>
              <td>{{ receipt['承接档号'] || '—' }}</td>
              <td>{{ receipt['补交档号'] || '—' }}</td>
              <td>{{ receipt['附件数'] }}</td>
            </tr>
            <tr v-if="!receipts.length"><td colspan="9" class="empty-state">暂无签收回执</td></tr>
          </tbody>
        </table>
      </div>
    </details>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'

import { listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  checkHandover,
  completeContinuation as completeContinuationAction,
  confirmHandover as confirmHandoverAction,
  listDeliveries,
  listReceipts,
  markSupplement,
  receiptsByOriginalArchive,
  reopenReceipt,
  signDelivery,
  supplementOriginal as supplementOriginalAction,
  replaceHandoverArchive,
  transferSupplement,
  verifyTodo,
} from '@/api/delivery-service'
import { receiptForTodo } from '@/domain/delivery'

const props = defineProps<{
  handoverId?: string | number | null
  archiveNo?: string | null
  title?: string
}>()

const todos = ref<EntryRow[]>([])
const receipts = ref<EntryRow[]>([])
const pickedHandover = ref('')
const message = ref('')
const messageError = ref(false)
const transferTargets = ref<Record<string, string>>({})

const handovers = ref<EntryRow[]>([])
const archiveRows = ref<EntryRow[]>([])
const refreshVersion = ref(0)

const activeHandover = computed<EntryRow | null>(() => {
  const id = String(props.handoverId ?? pickedHandover.value ?? '')
  if (!id) return null
  return handovers.value.find((row) => String(row.id) === id) ?? null
})

const replacementArchiveNo = computed(() => {
  if (!activeHandover.value || !handoverCheck.value) return ''
  const blockers = handoverCheck.value.blockers.join('；')
  if (!blockers.includes('已撤回')) return ''
  const segment = String(activeHandover.value['交接区段'] ?? '')
  const signed = todos.value.find(
    (todo) =>
      String(todo['交接记录ID']) === String(activeHandover.value?.id) &&
      ['已签收', '需补材料', '已补交', '已转办'].includes(String(todo.status)) &&
      String(todo['档案编号']) !== String(activeHandover.value?.['档号']),
  )
  if (signed) return String(signed['档案编号'])
  const candidate = archiveRows.value.find(
    (row) =>
      String(row.status) !== '已撤回' &&
      !!segment &&
      String(row['区段编号']) === segment &&
      !String(activeHandover.value?.['档号'] ?? '').includes(String(row['档案编号'])),
  )
  return candidate ? String(candidate['档案编号']) : ''
})

const handoverCheck = computed(() => {
  // 依赖 refreshVersion，让刷新后重新核对
  void refreshVersion.value
  if (!activeHandover.value) return null
  return checkHandover(activeHandover.value.id)
})

const visibleTodos = computed(() => {
  let rows = todos.value
  if (props.archiveNo) {
    rows = rows.filter((row) => String(row['档案编号']) === props.archiveNo || String(row['原档号']) === props.archiveNo)
  }
  if (activeHandover.value) {
    const handover = activeHandover.value
    rows = rows.filter((row) => {
      if (String(row['交接记录ID']) === String(handover.id)) return true
      const numbers = String(handover['档号'] ?? '')
        .split(/[,，、;；\s]+/)
        .filter(Boolean)
      return numbers.includes(String(row['档案编号'] ?? '')) && String(row['交接区段']) === String(handover['交接区段'])
    })
  }
  return rows
})

function actualOf(todo: EntryRow): string {
  const verified = verifyTodo(todo.id)
  if (!verified || !verified.archive) return '档案不存在'
  return `${verified.archive['档案编号']} · 版本 ${verified.actualVersion} · ${verified.archiveStatus}`
}

function receiptFor(todo: EntryRow): EntryRow | undefined {
  return receiptForTodo(receipts.value, todo)
}

function continuationOptions(todo: EntryRow): EntryRow[] {
  const segment = String(todo['区段编号'] ?? '')
  const original = String(todo['档案编号'] ?? '')
  return listRows('archive')
    .filter((row) => String(row.status) !== '已撤回')
    .filter((row) => !segment || String(row['区段编号']) === segment || !String(row['区段编号']))
    .filter((row) => String(row['档案编号']) !== original)
}

function refresh() {
  handovers.value = listRows('handover').filter((row) => String(row.status) !== '已撤回')
  archiveRows.value = listRows('archive')
  todos.value = listDeliveries()
  receipts.value = listReceipts()
  refreshVersion.value += 1
  if (props.archiveNo) {
    // 打开某档号的交接时，回执仍按原档号查询
    receipts.value = receiptsByOriginalArchive(props.archiveNo)
    const matched = todos.value.filter((row) => String(row['档案编号']) === props.archiveNo)
    const handoverId = String(matched[matched.length - 1]?.['交接记录ID'] ?? '')
    // 优先定位到登记了该档号的交接单
    if (!props.handoverId) {
      const active = handovers.value.find((row) =>
        String(row['档号'] ?? '')
          .split(/[,，、;；\s]+/)
          .includes(props.archiveNo as string),
      )
      pickedHandover.value = active ? String(active.id) : handoverId
    }
  } else if (!props.handoverId && !pickedHandover.value && handovers.value.length) {
    // 交接工作台默认展示最需要处理的那张交接单，避免把全量待办堆到页首。
    const withPending = handovers.value.filter((handover) =>
      todos.value.some(
        (todo) =>
          String(todo['交接记录ID']) === String(handover.id) &&
          ['待签收', '需补材料', '待续办'].includes(String(todo.status)),
      ),
    )
    const first = withPending[0] ?? handovers.value[0]
    pickedHandover.value = String(first.id)
  }
}

function notify(text: string, ok = true) {
  message.value = text
  messageError.value = !ok
  refresh()
}

function sign(todo: EntryRow) {
  const verified = verifyTodo(todo.id)
  if (!verified || !verified.guard.ok) {
    notify(verified ? verified.guard.reason : '没有找到该交付待办', false)
    return
  }
  const result = signDelivery(todo.id, String(todo['接手人员'] ?? '接班人'))
  notify(result.message, result.ok)
}

function enterSupplement(todo: EntryRow) {
  // 原件查验时已能判断缺附件：先记下查验签收，再进入补材料，回执可随时重开。
  if (todo.status === '待签收') {
    const signed = signDelivery(todo.id, String(todo['接手人员'] ?? '接班人'))
    if (!signed.ok) {
      notify(signed.message, false)
      return
    }
  }
  const result = markSupplement(todo.id)
  notify(result.message, result.ok)
}

function reopen(todo: EntryRow) {
  const result = reopenReceipt(todo.id)
  notify(result.message, result.ok)
}

function supplementToOriginal(todo: EntryRow) {
  const result = supplementOriginalAction(todo.id, 1)
  notify(result.message, result.ok)
}

function transfer(todo: EntryRow) {
  const target = transferTargets.value[String(todo.id)] ?? ''
  if (!target) {
    notify('请先选择一份有效替代档案（如 A-18）', false)
    return
  }
  const result = transferSupplement(todo.id, target, 1)
  notify(result.message, result.ok)
}

function continueTodo(todo: EntryRow) {
  const result = completeContinuationAction(todo.id)
  notify(result.message, result.ok)
}

function replaceWithAlternative() {
  if (!activeHandover.value || !replacementArchiveNo.value) return
  const result = replaceHandoverArchive(activeHandover.value.id, replacementArchiveNo.value)
  notify(result.message, result.ok)
}

function confirmHandover() {
  if (!activeHandover.value) return
  const result = confirmHandoverAction(activeHandover.value.id)
  notify(result.message, result.ok)
}

defineExpose({ refresh })
onMounted(refresh)
watch(() => props.handoverId, refresh)
watch(() => pickedHandover.value, refresh)
watch(() => props.archiveNo, refresh)
</script>

<style scoped>
.delivery-board {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px;
  margin: 0 0 16px;
}
.board-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
}
.board-head h3 {
  margin: 0 0 4px;
  font-size: 18px;
}
.board-pick span {
  display: block;
  font-size: 12px;
  color: var(--muted);
}
.board-pick select,
.transfer-row select {
  font: inherit;
  border: 1px solid #9eafa4;
  border-radius: 6px;
  padding: 7px 9px;
  max-width: 100%;
}
.board-message {
  padding: 8px 10px;
  border-radius: 6px;
  background: #edf5e8;
  color: #175849;
  font-size: 13px;
}
.board-message.error {
  background: #fdecea;
  color: #b42318;
}
.handover-check {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  background: #f2f6f1;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
  margin: 10px 0;
}
.check-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.ok-text {
  color: #175849;
  font-size: 13px;
}
.board-empty {
  padding: 18px 0;
}
.todo-card {
  border: 1px solid var(--border);
  border-left: 4px solid #708c70;
  border-radius: 8px;
  padding: 10px 12px;
  margin-bottom: 10px;
}
.todo-card.todo-需补材料 {
  border-left-color: #ab6e29;
  background: #fffaf1;
}
.todo-card.todo-已撤回 {
  border-left-color: #b42318;
  background: #fdf3f2;
}
.todo-title {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.todo-status {
  border-radius: 999px;
  background: #e6ede7;
  padding: 2px 10px;
  font-size: 12px;
}
.todo-meta {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 6px 12px;
  margin: 8px 0;
}
.todo-meta div {
  min-width: 0;
}
.todo-meta dt {
  font-size: 11px;
  color: var(--muted);
}
.todo-meta dd {
  margin: 0;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.todo-actions,
.transfer-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: flex-end;
}
.transfer-row {
  margin-top: 8px;
}
.transfer-row label span {
  display: block;
  font-size: 12px;
  color: var(--muted);
  margin-bottom: 4px;
}
.receipt {
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: 6px;
  background: #f5f7f4;
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  font-size: 12px;
  color: #344e40;
}
.receipt-title {
  font-weight: 700;
}
.receipt-history {
  margin-top: 12px;
}
.receipt-history summary {
  cursor: pointer;
  font-weight: 600;
  font-size: 13px;
  margin-bottom: 8px;
}
@media (max-width: 720px) {
  .todo-meta {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
