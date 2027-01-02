import { samplesOf, type Progress, type Sample } from './contracts.ts'
import type { DetectionText } from './locales.ts'
import { compareRankings, sampleMetrics, totalCost, usageSummary } from './metrics.ts'

export interface Item { name: string; progress: Progress }
type Text = { t: DetectionText }
const seconds = (n?: number) => n == null ? '—' : (n / 1000).toFixed(1) + 's'
const value = (n?: number) => n == null ? '—' : n.toLocaleString()
const pct = (n: number | null) => n == null ? '—' : (n * 100).toFixed(1) + '%'
const money = (samples: Sample[]) => {
  const cost = totalCost(samples)
  return cost == null ? '—' : cost > 0 && cost < 0.0001 ? '< $0.0001' : '$' + cost.toFixed(4)
}

function Totals({ t, samples, duration }: Text & { samples: Sample[]; duration: number }) {
  const usage = usageSummary(samples)
  return <div className="ov-fp-overview">
    <dl className="ov-fp-totals">
      <div><dt>{t('duration')}</dt><dd>{seconds(duration)}</dd></div>
      <div><dt>{t('total')}</dt><dd>{value(usage.total)}</dd></div>
      <div><dt>{t('input')}</dt><dd>{value(usage.input)}</dd></div>
      <div><dt>{t('output')}</dt><dd>{value(usage.output)}</dd></div>
      <div><dt>{t('read')}</dt><dd>{value(usage.read)}</dd></div>
      <div><dt>{t('write')}</dt><dd>{value(usage.write)}</dd></div>
    </dl>
    <small>{t('reported')} {usage.reports}/{usage.requests} · {t('cost')} {money(samples)} · {t('estimates')}</small>
  </div>
}

function SampleRow({ t, sample: s, index, elapsed }: Text & { sample: Sample; index: number; elapsed: number }) {
  const stats = sampleMetrics(s, elapsed)
  const approximate = stats.estimated ? '≈' : ''
  const failed = ['failed', 'timedOut', 'unavailable'].includes(s.state)
  const label = s.state === 'done' ? 'ok' : failed ? 'fault' : s.state
  return <tr data-state={s.state}>
    <th scope="row">#{index + 1}</th>
    <td title={t(s.state)}><span className="ov-fp-state">{t(label)}</span></td>
    <td><div className="ov-fp-count">
      <progress aria-label={t('sample') + ' ' + (index + 1)} max={s.expected} value={s.received} />
      <span>{s.received}/{s.expected}</span>
    </div></td>
    <td>{stats.tokens == null ? '—' : approximate + value(stats.tokens)}</td>
    <td>{stats.speed == null ? '—' : approximate + stats.speed.toFixed(1)}</td>
    <td>{seconds(s.firstMs)}</td>
    <td>{seconds(stats.elapsed)}</td>
  </tr>
}

function Result({ t, item: { name, progress }, count, batch, clock }: Text & { item: Item; count: number; batch: boolean; clock?: number }) {
  const { result, error, phase, completed, samples = [], comparison } = progress
  const elapsedMs = progress.elapsedMs ?? Math.max(0, (clock ?? 0) - (progress.offsetMs ?? 0))
  if (comparison) {
    const verdict = compareRankings(comparison.text.result, comparison.image.result)
    return <div className="ov-fp-pair">
      <header><strong>{name}</strong><span>{completed}/{2 * count} · {seconds(elapsedMs)}</span></header>
      {phase === 'done' && <p className={verdict === 'differentTop' ? 'ov-fp-warning' : 'ov-fp-meta'} role="status">{t(verdict)}</p>}
      <div>{(['text', 'image'] as const).map(side => <Result key={side} t={t} count={count} batch clock={elapsedMs}
        item={{ name: t(side), progress: comparison[side] }} />)}</div>
    </div>
  }
  const usage = usageSummary(samples)
  return <article className="ov-fp-result">
    <header><strong>{name}</strong><span className={phase === 'loading' ? 'ov-fp-working' : undefined}>
      {t(error ?? progress.preparing ?? phase)} · {completed}/{count}
      {batch && phase !== 'pending' && phase !== 'skipped' && <> · {seconds(elapsedMs)} · {value(usage.total)} tok · {money(samples)}</>}</span></header>
    {samples.length > 0 && <div className="ov-fp-grid">
      <table>
        <thead><tr>
          <th>{t('sample')}</th><th>{t('status')}</th><th>{t('numbers')}</th>
          <th>{t('output')} (tok)</th><th title={t('rate')}>tok/s</th><th>{t('first')}</th><th>{t('elapsed')}</th>
        </tr></thead>
        <tbody>{samples.map((sample, index) => <SampleRow key={index} sample={sample} index={index} elapsed={clock ?? elapsedMs} t={t} />)}</tbody>
      </table>
    </div>}
    {result && <>
      <header className="ov-fp-candidates">
        <strong>{t('candidates')}</strong>
        <span>{t('valid')} {result.used}/{count} · {t('confidence')} {pct(result.confidence)}</span>
      </header>
      {result.candidates.length > 0 && <div>
        <div className="ov-fp-columns"><span>#</span><span>{t('models')}</span><span>{t('score')}</span><span>{t('confidence')}</span></div>
        {result.candidates.map((c, i) => <div className="ov-fp-rank" key={c.id}>
          <span>{i + 1}</span><span title={c.id}>{c.name || c.id}</span>
          <span>{Number.isFinite(c.score) ? c.score.toFixed(3) : '—'}</span>
          <span>{c.probability != null && <meter aria-label={c.name || c.id} min="0" max="1" value={c.probability} />}
            <b>{pct(c.probability)}</b></span>
        </div>)}
      </div>}
      {result.replay ? <p role="alert">{t('replay')}</p> : !result.candidates.length ? <p>{t('insufficient')}</p>
        : result.confidence === null ? <p>{t('partial')}</p> : result.confidence < 0.75 && <p>{t('low')}</p>}
    </>}
  </article>
}

export function Results({ t, items, count, total, running, cancelled, duration }: Text & {
  items: Item[]; count: number; total: number; running: boolean; cancelled: boolean; duration: number
}) {
  // Models in a batch run sequentially. Parallel samples share their model's clock.
  // 批量按模型串行推进。并行样本共享同一轮时间，不累加各自的耗时。
  const measured = items.reduce((ms, item) => ms + (item.progress.elapsedMs ?? 0), 0)
  const elapsed = !running && total === 1 && measured ? measured : Math.max(duration, measured)
  const samples = items.flatMap(i => samplesOf(i.progress))
  const failed = items.some(i => i.progress.error) || samples.some(row => ['failed', 'timedOut', 'unavailable'].includes(row.state))
  const completed = items.filter(i => i.progress.phase === 'done').length
  const status = cancelled ? 'cancelled' : running ? 'live' : failed ? 'issues' : 'done'
  const banks = [...new Set(items.flatMap(i => i.progress.builtAt ? [i.progress.builtAt] : []))]
  return <>
    <div className="ov-fp-run" role="status"><strong>{t(status)}</strong>
      <span>{t('models')} {completed}/{total}
        {items.length < total && <> · {running && !cancelled ? t('pending') : t('skipped')} {total - items.length}</>}</span></div>
    <Totals t={t} samples={samples} duration={elapsed} />
    {[...items].reverse().map(item => <Result key={item.name} item={item} t={t} count={count} batch={total > 1} />)}
    <small>{t('advice')} {banks.map(bank => <span key={bank}>{t('bank')} · {new Date(bank).toLocaleString()}</span>)}</small>
  </>
}
