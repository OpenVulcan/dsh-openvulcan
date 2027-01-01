import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { pageSize, type History, type GitRef, type HistoryPage, type Status } from './contracts.ts'
import { layoutGraph, type GraphRow, type Lanes } from './graph-layout.ts'
import type { Text } from './locales.ts'
import { api } from './updates.ts'

const step = 16
const rowHeight = 36
const center = rowHeight / 2
const x = (lane: number) => lane * step + step / 2
const color = (lane: number) => 'var(--ovg-track-' + (lane % 6) + ')'

function Tracks({ row, width, head, merge }: { row: GraphRow; width: number; head: boolean; merge: boolean }) {
  const cx = x(row.lane)
  const segment = (col: number, edge: number) => {
    const y = (edge + center) / 2
    return (
      <path
        key={edge + '-' + col}
        stroke={color(col)}
        d={
          col === row.lane
            ? 'M' + cx + ' ' + center + 'V' + edge
            : 'M' + cx + ' ' + center + 'C' + cx + ' ' + y + ' ' + x(col) + ' ' + y + ' ' + x(col) + ' ' + edge
        }
      />
    )
  }
  return (
    <svg className="ovg-tracks" aria-hidden="true" width={width} height={rowHeight} strokeWidth={2} fill="none">
      {row.through.map((col) => (
        <path key={'t' + col} stroke={color(col)} d={'M' + x(col) + ' 0V' + rowHeight} />
      ))}
      {row.incoming.map((col) => segment(col, 0))}
      {row.outgoing.map((col) => segment(col, rowHeight))}
      {head && <circle cx={cx} cy={center} r={8} fill="var(--ovg-accent)" opacity=".22" />}
      <circle
        cx={cx}
        cy={center}
        r={head ? 5 : 4}
        stroke={head ? 'var(--ovg-accent)' : color(row.lane)}
        fill={merge ? 'var(--ovg-surface)' : head ? 'var(--ovg-accent)' : color(row.lane)}
      />
      {head && merge && <circle cx={cx} cy={center} r={2} fill="var(--ovg-accent)" />}
    </svg>
  )
}

function Label({ item }: { item: GitRef }) {
  const icon = {
    local: 'M4 2v9m8-6c0 5-8 2-8 7M2 13a2 2 0 1 0 4 0a2 2 0 1 0-4 0M10 3a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
    remote: 'M4 12a3 3 0 0 1 0-6 4 4 0 0 1 8 1 2.5 2.5 0 0 1 0 5Z',
    tag: 'M2 2h6l6 6-6 6-6-6ZM5 5h1v1H5Z',
  }
  return (
    <span className="ovg-ref" data-kind={item.kind} title={item.name}>
      <svg
        width="12"
        height="12"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        aria-hidden="true"
      >
        <path d={icon[item.kind]} />
      </svg>
      <span>{item.name}</span>
    </span>
  )
}

function labels(commit: History, limit = commit.refs.length) {
  return (
    <>
      {commit.refs.slice(0, limit).map((ref) => (
        <Label key={ref.kind + ':' + ref.name} item={ref} />
      ))}
      {commit.refs.length > limit && (
        <small
          title={commit.refs
            .slice(limit)
            .map((r) => r.name)
            .join('\n')}
        >
          +{commit.refs.length - limit}
        </small>
      )}
    </>
  )
}

type Props = { sessionId: string; repo: number; t: Text; status: Status; refresh: number }
type Cursor = { lanes: Lanes; first?: string }
const initial: Cursor = { lanes: [] }

export function GitGraph({ sessionId, repo, t, status, refresh }: Props) {
  const [headOnly, setHeadOnly] = useState(false)
  const [trail, setTrail] = useState<Cursor[]>([])
  const [page, setPage] = useState<HistoryPage>()
  const [selected, setSelected] = useState<string>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const version = JSON.stringify([status.revision.id, status.revision.refs, status.head, refresh, headOnly])
  const shown = useRef(version)
  const cursor = trail.at(-1) ?? initial
  const offset = trail.length * pageSize
  const graph = useMemo(() => layoutGraph(page?.commits ?? [], cursor.lanes), [page, cursor])
  const width = Math.max(54, graph.columns * step)
  const detail = page?.commits.find((commit) => commit.id === selected)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    // A new ref may reorder the entire walk, including the lanes crossing a page.
    // 引用更新可能改变前面任意一页，过期的连线不能用于新的提交序列。
    if (shown.current !== version) {
      shown.current = version
      if (offset) {
        setPage(undefined)
        setTrail([])
        return
      }
    }
    setLoading(true)
    setError(false)
    void api<HistoryPage>({ sessionId, repo, action: 'history', headOnly, offset }, signal)
      .then((result) => {
        if (signal.aborted) return
        if (cursor.first && cursor.first !== result.commits[0]?.id) {
          setPage(undefined)
          setTrail([])
          return
        }
        setPage(result)
        setSelected((id) => (result.commits.some((c) => c.id === id) ? id : undefined))
      })
      .catch(() => {
        if (!signal.aborted) {
          setError(true)
          setPage(undefined)
        }
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [sessionId, repo, headOnly, offset, cursor, version])

  useLayoutEffect(() => {
    if (!selected) return
    // Opening the detail pane shrinks the list. Keep the selected row visible.
    // 展开详情后列表高度会变化，选中行应留在可见区域。
    list.current?.querySelector('[aria-expanded="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected])

  function turn(next: Cursor[]) {
    setPage(undefined)
    setSelected(undefined)
    setTrail(next)
    setLoading(true)
    if (list.current) list.current.scrollTop = 0
  }
  function jump(id: string) {
    setSelected(id)
    const target = list.current?.querySelector<HTMLButtonElement>('[data-commit="' + id + '"]')
    target?.focus({ preventScroll: true })
  }
  return (
    <div className="ovg-graph" aria-busy={loading}>
      <div className="ovg-graph-tools">
        <select
          data-ovg="graph-scope"
          value={headOnly ? 'current' : 'all'}
          aria-label={t('graphScope')}
          onChange={(e) => {
            setHeadOnly(e.target.value === 'current')
            turn([])
          }}
        >
          <option value="all">{t('allRefs')}</option>
          <option value="current">{status.branch === '(detached)' ? 'HEAD' : t('current')}</option>
        </select>
        <span className="ovg-fill" />
        <span className="ovg-key">
          <i />
          {t('singleCommit')}
          <i data-merge />
          {t('mergeCommit')}
        </span>
      </div>
      <div className="ovg-graph-scroll" ref={list}>
        {page?.commits.length ? (
          <div
            className="ovg-graph-table"
            style={{ '--ovg-tree': width + 'px', '--ovg-row': rowHeight + 'px' } as CSSProperties}
          >
            <div className="ovg-graph-columns">
              <span>{t('graph')}</span>
              <span>{t('subject')}</span>
              <span>{t('author')}</span>
              <span>{t('date')}</span>
              <span>{t('hash')}</span>
            </div>
            {page.commits.map((c, i) => (
              <button
                type="button"
                key={c.id}
                data-commit={c.id}
                aria-expanded={selected === c.id}
                className="ovg-commit"
                onClick={() => setSelected(selected === c.id ? undefined : c.id)}
              >
                <Tracks row={graph.rows[i]!} width={width} head={c.id === status.head} merge={c.parents.length > 1} />
                <span className="ovg-summary">
                  {c.id === status.head && (
                    <span className="ovg-ref" data-kind="head">
                      HEAD
                    </span>
                  )}
                  {labels(c, 2)}
                  <span className="ovg-message" title={c.subject}>
                    {c.subject || t('untitled')}
                  </span>
                </span>
                <span className="ovg-graph-author" title={c.author}>
                  {c.author}
                </span>
                <time title={c.date}>{c.date.slice(0, 10)}</time>
                <code title={c.id}>{c.id.slice(0, 8)}</code>
              </button>
            ))}
          </div>
        ) : (
          <p role={error ? 'alert' : 'status'}>
            {error ? t('historyError') : loading ? t('loading') : t('no-history')}
          </p>
        )}
      </div>
      {detail && (
        <div className="ovg-detail" data-ovg="commit-detail" key={detail.id}>
          <div className="ovg-detail-title">
            <strong>{detail.subject || t('untitled')}</strong>
            <button type="button" aria-label={t('closeDetail')} onClick={() => setSelected(undefined)}>
              ×
            </button>
          </div>
          {detail.body && <div className="ovg-detail-body">{detail.body}</div>}
          <dl>
            <dt>{t('hash')}</dt>
            <dd>
              <code>{detail.id}</code>
            </dd>
            <dt>{t('author')}</dt>
            <dd>
              {detail.author}
              {detail.email ? ' <' + detail.email + '>' : ''}
            </dd>
            <dt>{t('date')}</dt>
            <dd>{detail.date.replace('T', ' ')}</dd>
            {detail.refs.length > 0 && (
              <>
                <dt>{t('refs')}</dt>
                <dd>{labels(detail)}</dd>
              </>
            )}
            <dt>{t('parents')}</dt>
            <dd>
              {!detail.parents.length
                ? t('rootCommit')
                : detail.parents.map((id) =>
                    page?.commits.some((c) => c.id === id) ? (
                      <button type="button" key={id} title={id} onClick={() => jump(id)}>
                        <code>{id.slice(0, 8)}</code>
                      </button>
                    ) : (
                      <code key={id} title={id}>
                        {id.slice(0, 8)}
                      </code>
                    ),
                  )}
            </dd>
          </dl>
        </div>
      )}
      <footer>
        {page && page.commits.length > 0 && (
          <span>
            {offset + 1} – {offset + page.commits.length}
          </span>
        )}
        <span className="ovg-fill" />
        <button
          type="button"
          disabled={loading || !offset}
          data-ovg="graph-prev"
          onClick={() => turn(trail.slice(0, -1))}
        >
          {t('previous')}
        </button>
        <button
          type="button"
          disabled={loading || !page?.next}
          data-ovg="graph-next"
          onClick={() => turn([...trail, { lanes: graph.next, first: page?.next }])}
        >
          {t('next')}
        </button>
      </footer>
    </div>
  )
}
