import type { EntryRow } from '@/data/types'

export const MODULE = 'archive'
export const ENTITY = '资料归档'
export const NAME = '资料归档'
export const OPERATION_TERM = "登记归档"
export const FIELDS = ["档案编号", "归档日期", "档案类型", "区段编号", "材料版本", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["档案编号", "归档日期", "档案类型"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"登记归档": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
