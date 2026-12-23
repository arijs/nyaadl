import path from 'node:path'
import type {
	QbittorrentImportCandidatesQuery,
	QbittorrentImportCandidatesResponse,
	QbittorrentImportFilter,
	QbittorrentImportFilters,
	QbittorrentImportRequest,
	QbittorrentImportResult,
	QbittorrentImportRow,
} from '@shared/api'
import type { DecisionRecord, TorrentItem } from '@shared/types'
import { createDecisionRecord } from './decisionWorkflowService'
import { isVideoFile } from './localLibraryService'
import { buildTorrentMatchResult } from './matchingService'
import {
	checkNewQbittorrentTorrents,
	getIndexStatus,
	getQbittorrentIndex,
	toIndexedTorrent,
	type IndexedTorrent,
	type QbittorrentInfo,
} from './qbittorrentIndexService'
import { getQbittorrentJson } from './qbittorrentService'
import { decisionsState, pendingState, qbittorrentFailuresState, refreshWatchRoots, refreshWatchTargets } from './runtimeStateService'
import { saveDecisions } from './stateService'
import { addWatchFolders, loadAliases, loadStandaloneTargets, loadWatchRoots, validateWatchRootPath } from './watchlistService'

export interface ImportFolder {
	path: string
	torrents: IndexedTorrent[]
}

export interface ImportRoot {
	path: string
	folders: Map<string, ImportFolder>
}

// Keyed by lower-case root path, each with its series folders keyed by lower-case folder path.
export interface ImportGroups {
	roots: Map<string, ImportRoot>
	// Torrents with no series folder of their own (e.g. a video straight in a drive's root).
	ungrouped: number
}

const isDriveRoot = (folder: string) => path.dirname(folder) === folder
const withSeparator = (folder: string) => (folder.endsWith(path.sep) ? folder : folder + path.sep)

// Finds the series folder (a future watch target) and its parent (a future watch root) of every torrent.
export function groupTorrentsByRoot(torrents: Iterable<IndexedTorrent>, watchRoots: string[]): ImportGroups {
	const groups: ImportGroups = { roots: new Map(), ungrouped: 0 }
	const add = (folder: string, torrent: IndexedTorrent) => {
		const rootPath = path.dirname(folder)
		const rootKey = rootPath.toLowerCase()
		const root = groups.roots.get(rootKey) ?? { path: rootPath, folders: new Map<string, ImportFolder>() }
		groups.roots.set(rootKey, root)
		const entry = root.folders.get(folder.toLowerCase()) ?? { path: folder, torrents: [] }
		root.folders.set(folder.toLowerCase(), entry)
		entry.torrents.push(torrent)
	}
	const known = watchRoots
		.map((root) => ({ root, prefix: withSeparator(root).toLowerCase() }))
		.sort((left, right) => right.prefix.length - left.prefix.length)
	const batches: Array<{ content: string; torrent: IndexedTorrent }> = []

	for (const torrent of torrents) {
		const content = path.normalize(torrent.contentPath).replace(/(?<=[^:])[\\/]$/, '')
		const watched = known.find(({ prefix }) => content.toLowerCase().startsWith(prefix))
		if (watched) {
			const inside = content.slice(watched.prefix.length).split(path.sep)
			if (inside.length === 1 && isVideoFile(content)) {
				groups.ungrouped += 1
			} else {
				add(path.join(watched.root, inside[0]!), torrent)
			}
		} else if (!isVideoFile(content)) {
			batches.push({ content, torrent })
		} else if (isDriveRoot(path.dirname(content))) {
			groups.ungrouped += 1
		} else {
			add(path.dirname(content), torrent)
		}
	}

	// A batch folder is either the series folder itself or inside one ("<root>/<series>/<batch>"). The roots found
	// through single files tell which; a drive's root says nothing, since every season folder is right below it.
	const fileRoots = new Set(groups.roots.keys())
	for (const { content, torrent } of batches) {
		const parent = path.dirname(content)
		const grandparent = path.dirname(parent)
		if (isDriveRoot(content)) {
			groups.ungrouped += 1
		} else if (!fileRoots.has(parent.toLowerCase()) && !isDriveRoot(grandparent) && fileRoots.has(grandparent.toLowerCase())) {
			add(parent, torrent)
		} else {
			add(content, torrent)
		}
	}
	return groups
}

export interface KnownState {
	watchRoots: string[]
	standaloneTargets: string[]
	// Nyaa ids the decision history (or a queue) already has.
	torrentIds: Set<string>
}

const isNewToHistory = (torrent: IndexedTorrent, torrentIds: Set<string>) => torrent.nyaaTorrentId !== undefined && !torrentIds.has(torrent.nyaaTorrentId)

// One page of roots or, with rootPath, of that root's series folders; the ones with most torrents first.
export function buildImportPage(groups: ImportGroups, query: QbittorrentImportCandidatesQuery, known: KnownState): Omit<QbittorrentImportCandidatesResponse, 'qbittorrentIndex' | 'qbittorrentError'> {
	const pageSize = 20
	const search = query.query?.trim().toLowerCase() ?? ''
	const matches = (value: string) => value.toLowerCase().includes(search)
	const watchRoots = new Set(known.watchRoots.map((root) => root.toLowerCase()))
	const standalone = new Set(known.standaloneTargets.map((folder) => folder.toLowerCase()))
	const toRow = (rowPath: string, folders: ImportFolder[], tracked: boolean): QbittorrentImportRow => ({
		path: rowPath,
		folders: folders.length,
		torrents: folders.reduce((total, folder) => total + folder.torrents.length, 0),
		notInHistory: folders.reduce((total, folder) => total + folder.torrents.filter((torrent) => isNewToHistory(torrent, known.torrentIds)).length, 0),
		tracked,
	})

	let rows: QbittorrentImportRow[]
	if (query.rootPath) {
		const root = groups.roots.get(query.rootPath.toLowerCase())
		const rootTracked = watchRoots.has(query.rootPath.toLowerCase())
		rows = [...root?.folders.values() ?? []]
			.filter((folder) => matches(folder.path))
			.map((folder) => toRow(folder.path, [folder], rootTracked || standalone.has(folder.path.toLowerCase())))
	} else {
		rows = [...groups.roots.values()]
			.filter((root) => matches(root.path) || [...root.folders.values()].some((folder) => matches(folder.path)))
			.map((root) => toRow(root.path, [...root.folders.values()], watchRoots.has(root.path.toLowerCase())))
	}
	rows.sort((left, right) => right.torrents - left.torrents || left.path.localeCompare(right.path))
	const totalPages = Math.max(1, Math.ceil(rows.length / pageSize))
	const currentPage = Math.min(Math.max(1, Math.floor(query.page ?? 1) || 1), totalPages)
	return {
		items: rows.slice((currentPage - 1) * pageSize, currentPage * pageSize),
		currentPage,
		pageSize,
		totalItems: rows.length,
		totalPages,
		ungrouped: groups.ungrouped,
	}
}

// History records for torrents that came from Nyaa and the history doesn't know. Page 0: never listed by a scrape.
export function buildImportedDecisions(torrents: IndexedTorrent[], knownIds: Set<string>, aliases: Record<string, string>): DecisionRecord[] {
	const seen = new Set(knownIds)
	return torrents.flatMap((torrent) => {
		const torrentId = torrent.nyaaTorrentId
		if (!torrentId || seen.has(torrentId)) {
			return []
		}
		seen.add(torrentId)
		// Erai-raws names the torrent after its file; the Nyaa title has no extension.
		const title = isVideoFile(torrent.name) ? path.parse(torrent.name).name : torrent.name
		const internalNames = [path.basename(torrent.contentPath)]
		const { seriesBaseRaw, resolution, matchCandidates } = buildTorrentMatchResult({ title, videoNames: internalNames }, aliases)
		const item: TorrentItem & { internalNames: string[] } = {
			torrentId,
			title,
			viewUrl: `/view/${torrentId}`,
			downloadUrl: `/download/${torrentId}.torrent`,
			page: 0,
			sizeText: torrent.size >= 1024 ** 3 ? `${(torrent.size / 1024 ** 3).toFixed(1)} GiB` : `${(torrent.size / 1024 ** 2).toFixed(1)} MiB`,
			seriesBaseRaw,
			resolution,
			matchCandidates,
			internalNames,
		}
		return [createDecisionRecord(item, 'already_downloaded', 'imported from qBittorrent')]
	})
}

// --- App service: the real qBittorrent, config and history. ---

const filteredListTtlMs = 5 * 60_000
let filteredList: { key: string; fetchedAt: number; torrents: Promise<IndexedTorrent[]> } | undefined

// qBittorrent takes seconds to answer whatever the page size, so a filtered list is fetched whole and kept for a while.
function fetchFilteredTorrents(filter: QbittorrentImportFilter, reload: boolean): Promise<IndexedTorrent[]> {
	const params = new URLSearchParams()
	if (filter.category) {
		params.set('category', filter.category)
	}
	if (filter.tag) {
		params.set('tag', filter.tag)
	}
	// qBittorrent doesn't read "+" as a space.
	const key = params.toString().replace(/\+/g, '%20')
	if (!reload && filteredList?.key === key && Date.now() - filteredList.fetchedAt < filteredListTtlMs) {
		return filteredList.torrents
	}
	const torrents = getQbittorrentJson<QbittorrentInfo[]>(`/api/v2/torrents/info?${key}`, 180_000).then((list) => list.map(toIndexedTorrent))
	const entry = { key, fetchedAt: Date.now(), torrents }
	filteredList = entry
	torrents.catch(() => {
		if (filteredList === entry) {
			filteredList = undefined
		}
	})
	return torrents
}

// Without a filter the local index is enough, even when qBittorrent is off.
async function listTorrents(filter: QbittorrentImportFilter, reload = false): Promise<{ torrents: Iterable<IndexedTorrent>; error?: string }> {
	if (filter.category || filter.tag) {
		return { torrents: await fetchFilteredTorrents(filter, reload) }
	}
	const error = await checkNewQbittorrentTorrents(Date.now(), reload).then(() => undefined, (reason: unknown) => (reason instanceof Error ? reason.message : String(reason)))
	return { torrents: getQbittorrentIndex().torrents.values(), error }
}

const listKnownTorrentIds = () => new Set([...decisionsState, ...pendingState, ...qbittorrentFailuresState].map((entry) => entry.torrentId))

export async function listImportFilters(): Promise<QbittorrentImportFilters> {
	const [categories, tags] = await Promise.all([
		getQbittorrentJson<Record<string, unknown>>('/api/v2/torrents/categories'),
		getQbittorrentJson<string[]>('/api/v2/torrents/tags'),
	])
	return { categories: Object.keys(categories), tags }
}

export async function listImportCandidates(query: QbittorrentImportCandidatesQuery): Promise<QbittorrentImportCandidatesResponse> {
	const { torrents, error } = await listTorrents(query, query.reload)
	const watchRoots = await loadWatchRoots()
	const known = { watchRoots, standaloneTargets: await loadStandaloneTargets(), torrentIds: listKnownTorrentIds() }
	return {
		...buildImportPage(groupTorrentsByRoot(torrents, watchRoots), query, known),
		qbittorrentIndex: getIndexStatus(getQbittorrentIndex()),
		qbittorrentError: error,
	}
}

// Watches the chosen roots and folders, and records their torrents (the ones in the current filter) in the history.
export async function importFromQbittorrent(request: QbittorrentImportRequest): Promise<QbittorrentImportResult> {
	const { torrents } = await listTorrents(request)
	const watchRoots = await loadWatchRoots()
	const groups = groupTorrentsByRoot(torrents, watchRoots)
	const failures: QbittorrentImportResult['failures'] = []
	const isAvailable = (folder: string) => validateWatchRootPath(folder).then(() => true, (reason: unknown) => {
		failures.push({ path: folder, reason: reason instanceof Error ? reason.message : String(reason) })
		return false
	})
	// Only paths found in the list above are accepted, never an arbitrary one from the request.
	const select = async <T extends { path: string }>(paths: string[], find: (key: string) => T | undefined): Promise<T[]> => {
		const found = [...new Set(paths.map((entry) => entry.toLowerCase()))].flatMap((key) => {
			const entry = find(key)
			if (!entry) {
				failures.push({ path: key, reason: 'No torrent of the current list is in this folder' })
			}
			return entry ? [entry] : []
		})
		const available = await Promise.all(found.map((entry) => isAvailable(entry.path)))
		return found.filter((_, index) => available[index])
	}
	const roots = await select(request.roots, (key) => groups.roots.get(key))
	const folders = await select(request.folders, (key) => groups.roots.get(path.dirname(key))?.folders.get(key))

	const trackedRoots = new Set([...watchRoots, ...roots.map((root) => root.path)].map((root) => root.toLowerCase()))
	const standalone = new Set((await loadStandaloneTargets()).map((folder) => folder.toLowerCase()))
	const newRoots = roots.map((root) => root.path).filter((root) => !watchRoots.some((current) => current.toLowerCase() === root.toLowerCase()))
	const newFolders = folders.map((folder) => folder.path).filter((folder) => !trackedRoots.has(path.dirname(folder).toLowerCase()) && !standalone.has(folder.toLowerCase()))
	if (newRoots.length > 0 || newFolders.length > 0) {
		await addWatchFolders(newRoots, newFolders)
		await refreshWatchRoots()
		await refreshWatchTargets()
	}

	const imported = [...roots.flatMap((root) => [...root.folders.values()]), ...folders].flatMap((folder) => folder.torrents)
	const aliases = await loadAliases()
	const decisions = buildImportedDecisions(imported, listKnownTorrentIds(), aliases)
	for (const decision of decisions) {
		decisionsState.push(decision)
	}
	await saveDecisions(decisionsState)
	return { addedRoots: newRoots, addedFolders: newFolders, recorded: decisions.length, failures }
}
