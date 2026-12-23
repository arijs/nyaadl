import { createResource, createSignal, For, Show } from 'solid-js'
import type { QbittorrentTorrentSummary, WatchTargetFile, WatchTargetFilesResponse } from '../../../shared/api'
import { postJson, postJsonBody } from '../../lib/httpClient'
import { statusTagClass } from '../../lib/statusTag'
import NyaaMeta from './NyaaMeta'

interface WatchTargetFileListProps {
	folderPath: string
	comboKey: string
}

function formatBytes(bytes: number | undefined): string | undefined {
	if (bytes === undefined) {
		return undefined
	}
	const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
	let value = bytes
	let unit = 0
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024
		unit += 1
	}
	return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

// The subfolder is already in the title of the list.
const baseName = (filePath: string) => filePath.split(/[\\/]/).pop()!

const formatDate = (unixSeconds: number | undefined) => (unixSeconds ? new Date(unixSeconds * 1000).toISOString().slice(0, 10) : undefined)

// Fallback for files the decision history doesn't know: the torrent as qBittorrent has it.
function QbittorrentInfo(props: { torrent: QbittorrentTorrentSummary; fileName?: string }) {
	return (
		<div class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400">
			<Show when={props.torrent.name !== props.fileName}>
				<p class="wrap-break-word basis-full text-slate-300">Torrent: {props.torrent.name}</p>
			</Show>
			<span class="rounded-full border border-violet-400/30 bg-violet-400/10 px-3 py-1 text-xs font-medium text-violet-200">qBittorrent</span>
			<Show when={props.torrent.live} fallback={<span class="text-amber-200">offline (from the local index)</span>}>
				<span>{props.torrent.state} · {Math.round((props.torrent.progress ?? 0) * 100)}%</span>
			</Show>
			<Show when={props.torrent.nyaaTorrentId}>{(torrentId) => <NyaaMeta torrentId={torrentId()} />}</Show>
			<span>
				added {formatDate(props.torrent.addedOn) ?? 'n/a'}
				<Show when={formatDate(props.torrent.completionOn)}>{(date) => <> · completed {date()}</>}</Show>
				<Show when={props.torrent.live}>
					{' · '}ratio {props.torrent.ratio?.toFixed(2) ?? 'n/a'} · seeders {props.torrent.numComplete ?? 'n/a'} · leechers {props.torrent.numIncomplete ?? 'n/a'}
				</Show>
				<Show when={props.torrent.tags}>{(tags) => <> · tags {tags()}</>}</Show>
			</span>
		</div>
	)
}

// Where the files came from: the decision history first, then qBittorrent.
function TorrentInfo(props: { files: WatchTargetFile[] }) {
	const file = () => props.files[0]!
	// The name of a lone file is already on screen; a batch always shows its own.
	const fileName = () => (props.files.length === 1 ? baseName(file().name) : undefined)
	return (
		<Show
			when={file().torrent}
			fallback={(
				<Show when={file().qbittorrent} fallback={<p class="mt-0.5 text-[11px] text-slate-500">No torrent for {props.files.length === 1 ? 'this file' : `these ${props.files.length} files`} in the history or in qBittorrent.</p>}>
					{(qb) => <QbittorrentInfo torrent={qb()} fileName={fileName()} />}
				</Show>
			)}
		>
			{(torrent) => (
				<div class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400">
					<Show when={torrent().item.title !== fileName()?.replace(/\.[^.]+$/, '')}>
						<p class="wrap-break-word basis-full text-slate-300">Torrent: {torrent().item.title}</p>
					</Show>
					<span class={statusTagClass(torrent().status)}>{torrent().status}</span>
					<NyaaMeta torrentId={torrent().torrentId} category={torrent().item.category} sizeText={torrent().item.sizeText} />
					<span>
						{torrent().item.publishedAtUtc?.slice(0, 10) ?? 'n/a'} · seeders {torrent().item.seeders ?? 'n/a'} · leechers {torrent().item.leechers ?? 'n/a'} · downloads {torrent().item.downloads ?? 'n/a'}
					</span>
				</div>
			)}
		</Show>
	)
}

// Files of the same torrent together, in the order they came; the ones without a torrent are a group too.
function groupByTorrent(files: WatchTargetFile[]): WatchTargetFile[][] {
	const groups = new Map<string, WatchTargetFile[]>()
	for (const file of files) {
		const key = file.torrent?.torrentId ?? file.qbittorrent?.hash ?? ''
		groups.set(key, [...(groups.get(key) ?? []), file])
	}
	return [...groups.values()]
}

// Local files of one release combo of a watch target, by the torrent they came from.
export default function WatchTargetFileList(props: WatchTargetFileListProps) {
	const [response, { refetch }] = createResource(
		() => ({ folderPath: props.folderPath, comboKey: props.comboKey }),
		async (body) => (await postJsonBody<WatchTargetFilesResponse>('/api/watchlist/target-files', body)).data,
	)
	const files = () => response()?.files ?? []
	const [rebuilding, setRebuilding] = createSignal(false)
	const [rebuildError, setRebuildError] = createSignal<string>()
	const rebuildIndex = async () => {
		setRebuilding(true)
		setRebuildError(undefined)
		try {
			await postJson('/api/qbittorrent/index/rebuild')
			await refetch()
		} catch (error) {
			setRebuildError(error instanceof Error ? error.message : 'Failed to rebuild the qBittorrent index')
		} finally {
			setRebuilding(false)
		}
	}
	// Files neither the history nor the qBittorrent index know: the index may be missing or out of date.
	const unmatchedCount = () => files().filter((file) => !file.torrent && !file.qbittorrent).length
	return (
		<div class="mt-2 space-y-1.5">
			<Show when={!response.loading} fallback={<p class="text-[11px] text-slate-400">Loading files…</p>}>
				<Show when={!response.error} fallback={<p class="text-[11px] text-rose-300">{response.error instanceof Error ? response.error.message : 'Failed to load files'}</p>}>
					<Show when={response()?.qbittorrentError}>
						{(error) => <p class="text-[11px] text-amber-200">qBittorrent unavailable, showing what the history and the local index know: {error()}</p>}
					</Show>
					<Show when={unmatchedCount() > 0 && response()?.qbittorrentIndex}>
						{(index) => (
							<div class="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
								<span>
									{index().torrents === 0
										? 'The qBittorrent torrent list was not loaded yet, so these files can\'t be matched to a torrent.'
										: `${unmatchedCount()} file(s) without a known torrent. New torrents are found automatically: reload the list only if you moved or renamed torrents in qBittorrent (last loaded ${index().fullSyncAt?.slice(0, 10) ?? 'n/a'}).`}
								</span>
								<button
									type="button"
									disabled={rebuilding()}
									class="rounded-full border border-violet-300/30 bg-violet-300/10 px-2 py-0.5 text-violet-100 transition hover:border-violet-300/60 disabled:opacity-50"
									onClick={() => void rebuildIndex()}
								>
									{rebuilding() ? 'Loading the whole qBittorrent list…' : index().torrents === 0 ? 'Load torrent list' : 'Reload torrent list'}
								</button>
								<Show when={rebuildError()}>{(error) => <span class="text-rose-300">{error()}</span>}</Show>
							</div>
						)}
					</Show>
					<Show when={files().length > 0} fallback={<p class="text-[11px] text-slate-400">No files.</p>}>
						<For each={groupByTorrent(files())}>
							{(group) => (
								<div class="rounded-lg border border-white/10 bg-slate-900/40 px-2 py-1.5">
									<Show when={group.length > 1}><TorrentInfo files={group} /></Show>
									<div class={group.length > 1 ? 'mt-1.5 space-y-0.5 border-t border-white/10 pt-1.5' : ''}>
										<For each={group}>
											{(file) => (
												<p class="wrap-break-word text-xs text-slate-100">
													{baseName(file.name)}
													<Show when={formatBytes(file.sizeBytes)}>{(size) => <span class="ml-2 text-slate-500">{size()}</span>}</Show>
												</p>
											)}
										</For>
									</div>
									<Show when={group.length === 1}><TorrentInfo files={group} /></Show>
								</div>
							)}
						</For>
					</Show>
				</Show>
			</Show>
		</div>
	)
}
