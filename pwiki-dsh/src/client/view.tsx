import { useEffect, useMemo, useState } from 'react'
import type { PwikiBrowserState, PwikiBrowserController, PwikiRemote } from '../client.js'

import { PwikiBrowserController as BrowserController } from '../client.js'

const css = {
  panel: { pointerEvents: 'auto', position: 'fixed', inset: '72px 24px 24px auto', width: 720, maxWidth: 'calc(100vw - 48px)', background: 'var(--dsh-color-bg-primary, #fff)', border: '1px solid var(--dsh-color-border, #ddd)', borderRadius: 12, boxShadow: '0 12px 40px rgba(0,0,0,.2)', display: 'flex', flexDirection: 'column', overflow: 'hidden', zIndex: 20 },
  body: { display: 'grid', gridTemplateColumns: '220px 1fr', minHeight: 420 },
  rail: { borderRight: '1px solid var(--dsh-color-border, #ddd)', padding: 12, overflow: 'auto' },
  content: { padding: 16, overflow: 'auto' },
  button: { display: 'block', width: '100%', textAlign: 'left', padding: '7px 8px', border: 0, borderRadius: 6, background: 'transparent', cursor: 'pointer' },
  result: { margin: '8px 0', padding: '6px 0', borderBottom: '1px solid var(--dsh-color-border, #ddd)' },
  evidence: { margin: '4px 8px 8px', paddingLeft: 8, borderLeft: '2px solid var(--dsh-color-border, #ddd)' },
  excerpt: { maxHeight: 140, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 12 },
} as const

function useController(remote: PwikiRemote): [PwikiBrowserController, PwikiBrowserState] {
  const [controller] = useState(() => new BrowserController(remote))
  const [state, setState] = useState(controller.getState())
  useEffect(() => {
    const dispose = controller.subscribe(setState)
    void controller.open()
    return () => { dispose(); controller.dispose() }
  }, [controller])
  return [controller, state]
}

/** Minimal production-safe browser surface; host and client communicate only with JSON DTOs. */
export function PwikiBrowserView({ remote }: { remote: PwikiRemote }) {
  if (remote === undefined) return null
  return <PwikiBrowserBody remote={remote} />
}

function PwikiBrowserBody({ remote }: { remote: PwikiRemote }) {
  const [controller, state] = useController(remote)
  const [query, setQuery] = useState('')
  const currentFiles = state.files?.items ?? []
  const title = state.entry?.title ?? (state.sourceId ? `${state.sourceId}/${state.pathPrefix}` : 'Knowledge')
  const crumbs: string[] = useMemo(() => state.pathPrefix ? state.pathPrefix.split('/') : [], [state.pathPrefix])
  return <section aria-label="Pwiki Knowledge Browser" style={css.panel}>
    <header style={{ padding: 14, borderBottom: '1px solid var(--dsh-color-border, #ddd)', display: 'flex', gap: 8, alignItems: 'center' }}>
      <strong>Knowledge</strong>
      <input aria-label="Search knowledge" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void controller.search(query) }} placeholder="Search…" style={{ flex: 1 }} />
      <span aria-live="polite">{state.status}</span>
    </header>
    <div style={css.body}>
      <aside style={css.rail}>
        <strong>Sources</strong>
        {state.sources.length === 0 && <p>No sources</p>}
        {state.sources.map(source => <button key={source.id} style={css.button} onClick={() => void controller.selectSource(source.id)}>{source.name} <small>({source.fileCount})</small></button>)}
      </aside>
      <main style={css.content}>
        {state.error && <p role="alert">{state.error}</p>}
        {state.sourceId && <nav aria-label="Breadcrumbs"><button style={{ ...css.button, width: 'auto', display: 'inline-block' }} onClick={() => void controller.openDirectory('')}>{state.sourceId}</button>{crumbs.map((crumb, index) => <button key={`${crumb}-${index}`} style={{ ...css.button, width: 'auto', display: 'inline-block' }} onClick={() => void controller.openDirectory(crumbs.slice(0, index + 1).join('/'))}> / {crumb}</button>)}</nav>}
        {state.search && <div><h3>Search results ({state.search.total})</h3>{state.search.results.map(hit => <article key={`${hit.sourceId}:${hit.relPath}:${hit.chunkIndex ?? ''}`} style={css.result}>
          <button style={css.button} onClick={() => void controller.openEntry(hit.relPath)}><strong>{hit.title}</strong><br /><small>{hit.sourceId}/{hit.relPath}</small></button>
          {hit.matches?.length ? hit.matches.map((match, index) => <section key={`${match.kind}:${match.chunkIndex ?? index}`} style={css.evidence}>
            <strong>{match.kind === 'keyword' ? 'Keyword hit' : match.kind === 'semantic' ? 'Semantic block' : 'Semantic summary'}</strong>
            {(match.headingPath?.length || match.chunkIndex !== undefined || match.startLine !== undefined || match.matchLine !== undefined) && <small style={{ display: 'block' }}>{[
              match.chunkIndex === undefined ? '' : `chunk ${match.chunkIndex}`,
              ...(match.headingPath ?? (match.chunkHeading ? [match.chunkHeading] : [])),
              match.matchLine === undefined ? '' : `match L${match.matchLine}`,
              match.startLine === undefined || match.endLine === undefined ? '' : `L${match.startLine}-L${match.endLine}`,
            ].filter(Boolean).join(' · ')}</small>}
            <pre style={css.excerpt}>{match.excerpt}</pre>
          </section>) : <p style={{ margin: '4px 8px', whiteSpace: 'pre-wrap' }}>{hit.snippet || 'No excerpt'}</p>}
        </article>)}</div>}
        {!state.search && !state.entry && <div>{currentFiles.map(item => item.kind === 'directory'
          ? <button key={item.relPath} style={css.button} onClick={() => void controller.openDirectory(item.relPath)}>📁 {item.name}</button>
          : <button key={item.relPath} style={css.button} onClick={() => void controller.openEntry(item.relPath)}>📄 {item.title ?? item.name}</button>)}</div>}
        {state.entry && <article><h2>{title}</h2><small>{state.entry.sourceId}/{state.entry.relPath}</small><p>{state.entry.tags.join(', ')}</p><pre style={{ whiteSpace: 'pre-wrap', maxHeight: 520, overflow: 'auto' }}>{state.entry.content}</pre>{state.entry.truncated && <small>Content truncated.</small>}</article>}
      </main>
    </div>
  </section>
}
