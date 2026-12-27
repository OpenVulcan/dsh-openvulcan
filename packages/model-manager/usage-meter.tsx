// Generated from Vulcan Code by scripts/sync-vulcan.mjs. / 由 Vulcan Code 同步生成。

import type { CSSProperties } from "react"

// USAGE_METER_CELLS is the number of discrete cells in one usage gauge.
// USAGE_METER_CELLS 是单个用量仪表的离散格数。
const USAGE_METER_CELLS = 20

// UsageMeterTone is the urgency band of a remaining-quota share.
// UsageMeterTone 是剩余额度比例的紧迫程度分档。
export type UsageMeterTone = "ok" | "warn" | "bad"

// UsageMeterProps configures one segmented remaining-quota gauge.
// UsageMeterProps 配置一个分段式剩余额度仪表。
export interface UsageMeterProps {
  // label is the accessible name, normally "window: value".
  // label 是无障碍名称，通常为“周期: 数值”。
  label: string
  // percentage is the remaining share from zero to one hundred.
  // percentage 是零至一百的剩余比例。
  percentage: number
  // tone selects the urgency color; the caller owns its thresholds.
  // tone 选择紧迫程度颜色；阈值由调用方持有。
  tone: UsageMeterTone
  // cells overrides the cell count for gauges too narrow for the standard resolution, such as status-bar items.
  // cells 为过窄而无法容纳标准分辨率的仪表（如状态栏项）覆盖格数。
  cells?: number
}

// UsageMeter renders a remaining share as discrete instrument cells with synchronized ARIA values.
// UsageMeter 以离散仪表格渲染剩余比例，并同步 ARIA 数值。
export function UsageMeter(props: UsageMeterProps) {
  // percentage prevents invalid geometry while the caller keeps the exact text value.
  // percentage 防止无效几何，精确文本值由调用方保留。
  const percentage = Math.max(0, Math.min(100, props.percentage))
  // cells is the rendered cell count; the stylesheet's column count follows it through --cells.
  // cells 是渲染的格数；样式表的列数通过 --cells 跟随该值。
  const cells = props.cells !== undefined && Number.isSafeInteger(props.cells) && props.cells > 0 ? props.cells : USAGE_METER_CELLS
  // lit is the count of filled cells; any non-zero share keeps at least one cell visible.
  // lit 是点亮格数；任何非零比例至少保留一格可见。
  const lit = percentage > 0 ? Math.max(1, Math.round((percentage / 100) * cells)) : 0
  return (
    <div
      aria-label={props.label}
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={Math.round(percentage)}
      className="vk-meter"
      data-tone={props.tone}
      role="progressbar"
      style={cells === USAGE_METER_CELLS ? undefined : { "--cells": cells } as CSSProperties}
    >
      {Array.from({ length: cells }, (_, index) => <i data-on={index < lit ? "" : undefined} key={index} />)}
    </div>
  )
}

// USAGE_CRITICAL_PERCENT is the remaining share at or below which a quota counts as nearly exhausted.
// USAGE_CRITICAL_PERCENT 是额度视为即将耗尽的剩余比例上限（含）。
export const USAGE_CRITICAL_PERCENT = 10
// USAGE_WARNING_PERCENT is the remaining share at or below which a quota is shown as running low.
// USAGE_WARNING_PERCENT 是额度显示为偏低的剩余比例上限（含）。
const USAGE_WARNING_PERCENT = 30

// usageMeterTone grades a remaining-quota share by the shared thresholds.
// usageMeterTone 按共享阈值为剩余额度比例分档。
export function usageMeterTone(percentage: number): UsageMeterTone {
  if (percentage <= USAGE_CRITICAL_PERCENT) return "bad"
  if (percentage <= USAGE_WARNING_PERCENT) return "warn"
  return "ok"
}

// usageResetDuration renders the provider reset time as a compact countdown.
// usageResetDuration 将供应商重置时间渲染为紧凑倒计时。
export function usageResetDuration(value?: string): string {
  if (!value) {
    return "—"
  }
  // numeric distinguishes epoch timestamps from ISO date strings.
  // numeric 区分纪元时间戳与 ISO 日期字符串。
  const numeric = Number(value)
  // resetMilliseconds normalizes seconds, milliseconds, and ISO dates.
  // resetMilliseconds 规范化秒、毫秒与 ISO 日期。
  const resetMilliseconds = Number.isFinite(numeric)
    ? numeric * (numeric < 1_000_000_000_000 ? 1000 : 1)
    : new Date(value).getTime()
  if (!Number.isFinite(resetMilliseconds)) {
    return "—"
  }
  // remainingMilliseconds is clamped because expired windows reset immediately.
  // remainingMilliseconds 进行下限约束，因为过期窗口应立即重置。
  const remainingMilliseconds = Math.max(0, resetMilliseconds - Date.now())
  // hours and minutes form the compact countdown.
  // hours 与 minutes 组成紧凑倒计时。
  const hours = Math.floor(remainingMilliseconds / 3_600_000)
  const minutes = Math.floor((remainingMilliseconds % 3_600_000) / 60_000)
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`
}
