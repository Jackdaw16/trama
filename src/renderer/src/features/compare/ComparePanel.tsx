import { ClipboardList, GitMerge, GitPullRequestArrow } from 'lucide-react'
import { useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/form'
import { shortOid } from '@/lib/utils'
import { openCompareFile, setCompareMode } from '@/state/compare'
import { isBranch, mergeTarget, openMerge, openPr } from '@/state/integrate'
import { openDialog, useRepoTab, useSnapshot, useTab } from '@/state/store'
import { FileList } from '../diff/FileList'
import { Empty } from '../history/HistoryView'

/** Archivos de la comparación, según la pregunta: qué aporta la rama, o en qué se diferencian los dos estados. */
export function ComparePanel() {
  const tab = useRepoTab()
  const compare = useTab((s) => s.compare)
  const snapshot = useSnapshot()
  const clashes = useMemo(() => new Set(compare?.forecast?.conflicts), [compare?.forecast])
  if (!compare?.data) return <div className="h-full bg-panel">{!compare && <Empty title="Sin comparación" body="Aquí verás los archivos que cambian entre los dos extremos." />}</div>
  const { data, mode, source, target } = compare
  const base = data.bases[0]
  const list = compare.files[mode]
  const both = isBranch(source) && isBranch(target)
  const to = mergeTarget(snapshot, { source, target })
  const header = (
    <div className="shrink-0 border-b px-4 pt-3 pb-3">
      <Segmented label="Qué se compara" value={mode} onChange={(m) => { if (m !== 'contributes' || base) setCompareMode(tab, m) }} options={[{ value: 'contributes', label: 'Qué aporta la rama' }, { value: 'states', label: 'Comparar estados' }]} />
      <p className="mt-2 text-[12px] text-pretty text-fg-2">
        {mode === 'contributes'
          ? <>Desde la base común <span className="code">{base && shortOid(base)}</span></>
          : <>De <b className="font-semibold text-fg">{target.label}</b> a <b className="font-semibold text-fg">{source.label}</b>, árbol contra árbol</>}
      </p>
      {!base && <p className="mt-1 text-[12px] text-warn">Sin base común solo se pueden comparar los estados.</p>}
    </div>
  )
  return (
    <section aria-label="Archivos de la comparación" className="flex h-full min-h-0 flex-col bg-panel">
      {list ? (
        <FileList name="Archivos de la comparación" kept={`compare:${mode}:${data.target.oid}:${data.source.oid}`} files={list.files} open={compare.file} truncated={list.truncated} rev={data.source.oid} onOpen={(path) => openCompareFile(tab, path)} clashes={clashes} header={header}
          empty={mode === 'contributes' ? 'No aporta cambios en archivos.' : 'Los dos estados son idénticos.'} />
      ) : <>{header}{compare.filesError && <p role="alert" className="p-4 text-pretty text-warn">{compare.filesError.message}</p>}</>}
      {data.sourceOnly.total > 0 && list && (
        <div className="flex shrink-0 flex-wrap gap-2 border-t bg-base p-2.5">
          {both ? <>
            <Button variant="primary" className="min-w-0 flex-1" disabled={'reason' in to || data.relation === 'unrelated'} title={'reason' in to ? to.reason : undefined} onClick={() => openMerge(tab, { source, target })}><GitMerge size={14} /><span className="truncate">Fusionar en {'target' in to ? to.target.label : target.label}…</span></Button>
            <Button className="flex-1" disabled={snapshot.remotes.length === 0} title={snapshot.remotes.length === 0 ? 'Este repositorio no tiene remotos' : undefined} onClick={() => openPr(tab, { source, target })}><GitPullRequestArrow size={14} /> Crear PR…</Button>
          </> : <Button className="w-full" onClick={() => openDialog(tab, { kind: 'draft' })}><ClipboardList size={14} /> Copiar como texto…</Button>}
        </div>
      )}
    </section>
  )
}
