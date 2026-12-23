import { createResource, createSignal, For, Show } from 'solid-js'
import type { QbittorrentImportCandidatesQuery, QbittorrentImportCandidatesResponse, QbittorrentImportFilters, QbittorrentImportResult, QbittorrentImportRow } from '../../../shared/api'
import { getJson, postJson, postJsonBody } from '../../lib/httpClient'
import ActionButton from './ActionButton'

const fieldClass = 'rounded-2xl border border-white/10 bg-white/5 px-4 py-2 text-sm text-slate-100 outline-none transition placeholder:text-slate-500 focus:border-amber-300/40'

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The request failed')

interface CandidateListProps {
	filter: { category?: string; tag?: string }
	query: string
	// Bumped after an import or a rebuild, to read the list again; `reload` also asks qBittorrent again.
	version: { count: number; reload: boolean }
	rootPath?: string
	selected: ReadonlySet<string>
	onToggle: (path: string) => void
	// The folder list is inside a selected root: everything in it is already included.
	included?: boolean
	children?: (row: QbittorrentImportRow) => unknown
	onRebuild?: () => Promise<void>
	busy: boolean
}

// One paginated list: of roots or, with rootPath, of that root's series folders.
function CandidateList(props: CandidateListProps) {
	const [pageState, setPageState] = createSignal({ key: '', page: 1 })
	// Another filter or search starts again from page 1.
	const listKey = () => JSON.stringify([props.filter, props.query])
	const page = () => (pageState().key === listKey() ? pageState().page : 1)
	const goTo = (next: number) => setPageState({ key: listKey(), page: next })
	let reloadedVersion = 0
	const [response] = createResource(
		() => ({ ...props.filter, query: props.query || undefined, rootPath: props.rootPath, page: page(), version: props.version }),
		async ({ version, ...query }) => {
			const reload = version.reload && !props.rootPath && version.count !== reloadedVersion
			reloadedVersion = version.count
			return (await postJsonBody<QbittorrentImportCandidatesResponse>('/api/qbittorrent/import/candidates', { ...query, reload } satisfies QbittorrentImportCandidatesQuery)).data
		},
	)
	const data = () => (response.error ? undefined : response.latest)
	const unit = () => (props.rootPath ? 'folder(s)' : 'root(s)')

	return (
		<div class="space-y-2" aria-busy={response.loading}>
			<Show when={response.error}><p role="alert" class="wrap-break-word text-xs text-rose-300">{errorText(response.error)}</p></Show>
			<Show when={response.loading}><p class="text-xs text-slate-400">Reading the torrent list… qBittorrent can take a while with a tag or category.</p></Show>
			<Show when={data()}>
				{(current) => (
					<>
						<Show when={current().qbittorrentError}>
							{(error) => <p class="wrap-break-word text-xs text-amber-200">qBittorrent unavailable, showing the local index: {error()}</p>}
						</Show>
						<Show when={!props.rootPath && current().qbittorrentIndex.torrents === 0 && !props.filter.tag && !props.filter.category}>
							<div class="flex flex-wrap items-center gap-2 text-xs text-slate-300">
								<span>The local qBittorrent index is not built yet.</span>
								<ActionButton label="Rebuild index" onClick={() => props.onRebuild?.()} disabled={props.busy} compact />
							</div>
						</Show>
						<p class="text-xs text-slate-400">
							{current().totalItems} {unit()} · page {current().currentPage} of {current().totalPages}
							<Show when={!props.rootPath && current().ungrouped > 0}> · {current().ungrouped} torrent(s) without a series folder left out</Show>
						</p>
						<For each={current().items}>
							{(row) => (
								<div class="rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs">
									<label class="flex items-start gap-2">
										<input
											type="checkbox"
											class="mt-0.5"
											checked={props.included || props.selected.has(row.path)}
											disabled={props.included || props.busy}
											onChange={() => props.onToggle(row.path)}
										/>
										<span class="min-w-0 flex-1">
											<span class="wrap-anywhere text-slate-100">{props.rootPath ? row.path.slice(props.rootPath.length).replace(/^[\\/]/, '') : row.path}</span>
											<Show when={row.tracked}><span class="ml-2 rounded-full border border-emerald-400/20 bg-emerald-400/10 px-2 py-0.5 text-[11px] text-emerald-200">watched</span></Show>
											<span class="block text-slate-400">
												<Show when={!props.rootPath}>{row.folders} folder(s) · </Show>
												{row.torrents} torrent(s) · {row.notInHistory} not in the history
											</span>
										</span>
									</label>
									{props.children?.(row) as Element}
								</div>
							)}
						</For>
						<Show when={current().totalPages > 1}>
							<div class="flex justify-end gap-2">
								<ActionButton label="Previous" onClick={() => { goTo(current().currentPage - 1) }} disabled={response.loading || current().currentPage <= 1} compact />
								<ActionButton label="Next" onClick={() => { goTo(current().currentPage + 1) }} disabled={response.loading || current().currentPage >= current().totalPages} compact />
							</div>
						</Show>
					</>
				)}
			</Show>
		</div>
	)
}

// Starts watching the folders of torrents that were added to qBittorrent outside nyaadl.
export default function QbittorrentImportPanel(props: { onImported: () => unknown }) {
	const [collapsed, setCollapsed] = createSignal(true)
	const [category, setCategory] = createSignal('')
	const [tag, setTag] = createSignal('')
	const [searchText, setSearchText] = createSignal('')
	const [query, setQuery] = createSignal('')
	const [version, setVersion] = createSignal({ count: 0, reload: false })
	const [roots, setRoots] = createSignal<ReadonlySet<string>>(new Set())
	const [folders, setFolders] = createSignal<ReadonlySet<string>>(new Set())
	const [openRoots, setOpenRoots] = createSignal<ReadonlySet<string>>(new Set())
	const [busy, setBusy] = createSignal(false)
	const [actionError, setActionError] = createSignal<string>()
	const [result, setResult] = createSignal<QbittorrentImportResult>()
	// Asked only once the panel is opened.
	const [filters] = createResource(() => !collapsed() || undefined, async () => (await getJson<QbittorrentImportFilters>('/api/qbittorrent/import/filters')).data)
	const options = () => (filters.error ? undefined : filters.latest)

	const toggled = (current: ReadonlySet<string>, path: string) => {
		const next = new Set(current)
		if (!next.delete(path)) {
			next.add(path)
		}
		return next
	}
	const clearSelection = () => {
		setRoots(new Set<string>())
		setFolders(new Set<string>())
	}
	// The selection belongs to the filtered list it was made in.
	const changeFilter = (apply: () => void) => {
		apply()
		clearSelection()
		setResult(undefined)
	}
	const refresh = (reload: boolean) => setVersion((current) => ({ count: current.count + 1, reload }))
	const run = async (action: () => Promise<void>) => {
		setBusy(true)
		setActionError(undefined)
		try {
			await action()
		} catch (error) {
			setActionError(errorText(error))
		} finally {
			setBusy(false)
		}
	}
	const importSelected = () => run(async () => {
		setResult(undefined)
		const body = { category: category() || undefined, tag: tag() || undefined, roots: [...roots()], folders: [...folders()] }
		setResult((await postJsonBody<QbittorrentImportResult>('/api/qbittorrent/import', body)).data)
		clearSelection()
		refresh(false)
		await props.onImported()
	})
	const rebuild = () => run(async () => {
		await postJson('/api/qbittorrent/index/rebuild')
		refresh(false)
	})
	const filter = () => ({ category: category() || undefined, tag: tag() || undefined })

	return (
		<div class="border-t border-white/10 pt-4">
			<div class="flex items-center justify-between gap-3">
				<h3 class="text-sm font-semibold uppercase tracking-[0.2em] text-slate-400">Import from qBittorrent</h3>
				<button
					type="button"
					class="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-slate-300"
					onClick={() => setCollapsed((current) => !current)}
				>
					{collapsed() ? 'Expand' : 'Collapse'}
				</button>
			</div>
			<Show when={!collapsed()}>
				<p class="mt-1 text-sm text-slate-400">
					Watch the folders of torrents added outside nyaadl. Select a root to watch every folder in it, or open it and select only some folders. Their Nyaa torrents enter the history as already downloaded.
				</p>
				<p class="mt-1 text-sm text-amber-200">New releases that match an imported folder will be downloaded automatically.</p>
				<div class="mt-3 space-y-3">
					<div class="flex flex-col gap-2 sm:flex-row">
						<Show when={(options()?.categories.length ?? 0) > 0}>
							<select aria-label="Category" value={category()} disabled={busy()} onChange={(event) => { const { value } = event.currentTarget; changeFilter(() => setCategory(value)) }} class={`w-full appearance-none ${fieldClass}`}>
								<option class="bg-slate-950" value="">All categories</option>
								<For each={options()?.categories}>{(name) => <option class="bg-slate-950" value={name}>{name}</option>}</For>
							</select>
						</Show>
						<select aria-label="Tag" value={tag()} disabled={busy()} onChange={(event) => { const { value } = event.currentTarget; changeFilter(() => setTag(value)) }} class={`w-full appearance-none ${fieldClass}`}>
							<option class="bg-slate-950" value="">{filters.loading ? 'Loading tags…' : 'All tags'}</option>
							<For each={options()?.tags}>{(name) => <option class="bg-slate-950" value={name}>{name}</option>}</For>
						</select>
					</div>
					<Show when={filters.error}><p class="wrap-break-word text-xs text-amber-200">Could not read the tags from qBittorrent: {errorText(filters.error)}</p></Show>
					<form
						class="flex gap-2"
						onSubmit={(event) => {
							event.preventDefault()
							setQuery(searchText().trim())
						}}
					>
						<input type="search" aria-label="Search by path" placeholder="Search by path" value={searchText()} onInput={(event) => setSearchText(event.currentTarget.value)} class={`w-0 flex-1 ${fieldClass}`} />
						<ActionButton label="Search" onClick={() => { setQuery(searchText().trim()) }} compact />
						<ActionButton label="Reload" onClick={() => { refresh(true) }} disabled={busy()} compact />
					</form>

					<CandidateList
						filter={filter()}
						query={query()}
						version={version()}
						selected={roots()}
						onToggle={(path) => setRoots((current) => toggled(current, path))}
						onRebuild={rebuild}
						busy={busy()}
					>
						{(row) => (
							<div class="mt-1 pl-5">
								<button type="button" class="text-[11px] text-sky-200 hover:text-white" aria-expanded={openRoots().has(row.path)} onClick={() => setOpenRoots((current) => toggled(current, row.path))}>
									{openRoots().has(row.path) ? 'Hide folders' : 'Choose folders'}
								</button>
								<Show when={openRoots().has(row.path)}>
									<div class="mt-2">
										<CandidateList
											filter={filter()}
											query={query()}
											version={version()}
											rootPath={row.path}
											selected={folders()}
											onToggle={(path) => setFolders((current) => toggled(current, path))}
											included={roots().has(row.path)}
											busy={busy()}
										/>
									</div>
								</Show>
							</div>
						)}
					</CandidateList>

					<div class="flex flex-wrap items-center gap-3">
						<ActionButton label={busy() ? 'Working…' : 'Import selected'} onClick={importSelected} disabled={busy() || roots().size + folders().size === 0} compact />
						<span class="text-xs text-slate-400">{roots().size} root(s) and {folders().size} folder(s) selected</span>
						<Show when={roots().size + folders().size > 0}><ActionButton label="Clear selection" onClick={clearSelection} disabled={busy()} compact /></Show>
					</div>
					<Show when={actionError()}>{(error) => <p role="alert" class="wrap-break-word text-xs text-rose-300">{error()}</p>}</Show>
					<Show when={result()}>
						{(current) => (
							<div role="status" class="space-y-1 text-xs text-emerald-200">
								<p>{current().addedRoots.length} root(s) and {current().addedFolders.length} folder(s) added, {current().recorded} torrent(s) recorded in the history.</p>
								<For each={current().failures}>{(failure) => <p class="wrap-break-word text-rose-300">{failure.path}: {failure.reason}</p>}</For>
							</div>
						)}
					</Show>
				</div>
			</Show>
		</div>
	)
}
