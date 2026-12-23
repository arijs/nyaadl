import { randomUUID } from 'node:crypto'
import { readdir, rmdir, stat, statfs } from 'node:fs/promises'
import path from 'node:path'
import type { MoveEnqueueResult, MovePreviewRow, MoveQueueItem, MoveQueueStatus } from '@shared/api'
import { dataRoot, readJsonFile, writeJsonFileAtomic } from '../storage/jsonStore'
import { buildRemainingText, parseMoveList, resolveMoveList, samePath, type ResolveDeps, type TorrentFile } from './moveListService'
import { checkNewQbittorrentTorrents, fetchLiveQbittorrentInfo, findIndexedTorrentsUnder, getQbittorrentIndex, type QbittorrentInfo } from './qbittorrentIndexService'
import { getQbittorrentJson, postQbittorrentForm, QbittorrentRequestError } from './qbittorrentService'
import { refreshWatchTargets, watchRootsState, watchTargetsState } from './runtimeStateService'

export const movePollMs = 2000
// Readings in a row before "it didn't move" or "it isn't right" is believed: qBittorrent updates its state asynchronously.
const settleReads = 3
const recheckStartReads = 5

export interface MoveDeps {
	getTorrent: (hash: string) => Promise<QbittorrentInfo | undefined>
	getFiles: (torrent: QbittorrentInfo) => Promise<TorrentFile[]>
	setLocation: (hash: string, savePath: string) => Promise<void>
	recheck: (hash: string) => Promise<void>
	// qBittorrent's log message about a move of this torrent that failed after `sinceMs`.
	findMoveError: (name: string, sinceMs: number) => Promise<string | undefined>
	// Free bytes for a move between two folders, or undefined when both are on the same volume (nothing is copied).
	freeSpaceForMove: (fromSavePath: string, toSavePath: string) => Promise<number | undefined>
	// The last torrent of a source path is done; returns a warning, if any.
	onSourceDone: (source: string) => Promise<string | undefined>
	sleep: (ms: number) => Promise<void>
	now: () => number
}

// The user asked to stop while qBittorrent wasn't answering: the item keeps its state and resumes on the next start.
class MoveInterrupted extends Error {}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const fileSize = (filePath: string) => stat(filePath).then((info) => info.size, () => undefined)
const isBroken = (torrent: QbittorrentInfo) => torrent.state === 'error' || torrent.state === 'missingFiles'
const isChecking = (torrent: QbittorrentInfo) => torrent.state.startsWith('checking')
const isComplete = (file: TorrentFile) => file.progress === 1 && file.priority > 0 && file.size > 0

// qBittorrent can freeze for longer than the request timeout and still carry out the request; the readings that
// follow tell whether it did.
async function sendUnlessTimeout(request: Promise<void>): Promise<void> {
	await request.catch((error: unknown) => {
		if (!(error instanceof QbittorrentRequestError && error.kind === 'timeout')) {
			throw error
		}
	})
}

// Moves one torrent and checks it. Starts from what qBittorrent says now, not from item.state, so an item
// interrupted by a restart goes on from where it is. Throws when the move or the check fails.
export async function runMoveItem(item: MoveQueueItem, deps: MoveDeps, options: { save: () => Promise<void>; isStopping: () => boolean }): Promise<void> {
	const setState = async (state: MoveQueueItem['state']) => {
		item.state = state
		await options.save()
	}
	const requireTorrent = (torrent: QbittorrentInfo | undefined) => {
		if (!torrent) {
			throw new Error('The torrent is no longer in qBittorrent')
		}
		return torrent
	}
	// While something is in progress, qBittorrent not answering is not a failure: keep asking.
	const readTorrent = async (): Promise<QbittorrentInfo> => {
		for (;;) {
			const answer = await deps.getTorrent(item.hash).then((torrent) => ({ torrent }), (error: unknown) => ({ error }))
			if ('torrent' in answer) {
				item.note = undefined
				return requireTorrent(answer.torrent)
			}
			item.note = `qBittorrent is not answering: ${message(answer.error)}`
			if (options.isStopping()) {
				throw new MoveInterrupted()
			}
			await deps.sleep(movePollMs)
		}
	}

	const initial = requireTorrent(await deps.getTorrent(item.hash))
	const files = await deps.getFiles(initial)
	const source = (file: TorrentFile) => path.join(item.fromSavePath, file.name)
	const destination = (file: TorrentFile) => path.join(item.toSavePath, file.name)
	const updateProgress = async () => {
		const sizes = await Promise.all(files.map((file) => fileSize(destination(file))))
		item.totalFiles = files.length
		item.copiedFiles = files.filter((file, index) => (sizes[index] ?? -1) >= file.size).length
		item.copiedBytes = sizes.reduce<number>((total, size, index) => total + Math.min(size ?? 0, files[index]!.size), 0)
	}

	item.startedAtUtc ??= new Date(deps.now()).toISOString()
	item.progressBefore ??= initial.progress

	if (initial.state !== 'moving' && !samePath(initial.save_path, item.toSavePath)) {
		if (!samePath(initial.save_path, item.fromSavePath)) {
			throw new Error(`The torrent was moved elsewhere after being queued: ${initial.save_path}`)
		}
		let bytesToCopy = 0
		for (const file of files) {
			// qBittorrent keeps a file that already exists in the destination instead of copying over it.
			if (await fileSize(destination(file)) !== undefined) {
				throw new Error(`The file already exists in the destination: ${destination(file)}`)
			}
			const size = await fileSize(source(file))
			if (size === undefined && isComplete(file)) {
				throw new Error(`The file is missing in the source: ${source(file)}`)
			}
			bytesToCopy += size ?? 0
		}
		const free = await deps.freeSpaceForMove(item.fromSavePath, item.toSavePath)
		if (free !== undefined && free < bytesToCopy) {
			throw new Error(`Not enough free space in the destination: ${bytesToCopy} bytes needed, ${free} free`)
		}
		await setState('moving')
		await sendUnlessTimeout(deps.setLocation(item.hash, item.toSavePath))
	} else {
		await setState('moving')
	}

	for (let staleReads = 0; ;) {
		const torrent = await readTorrent()
		await updateProgress()
		if (torrent.state === 'moving') {
			staleReads = 0
		} else if (samePath(torrent.save_path, item.toSavePath)) {
			break
		} else {
			staleReads += 1
			if (staleReads >= settleReads) {
				const reason = await deps.findMoveError(item.name, Date.parse(item.startedAtUtc)).catch(() => undefined)
				throw new Error(reason ?? `qBittorrent did not move the torrent; it is still in ${torrent.save_path}`)
			}
		}
		await deps.sleep(movePollMs)
	}

	const progressBefore = item.progressBefore
	const findTorrentProblem = (torrent: QbittorrentInfo) => {
		if (isBroken(torrent)) {
			return `qBittorrent reports the torrent as "${torrent.state}"`
		}
		return torrent.progress < progressBefore ? `The progress dropped from ${(progressBefore * 100).toFixed(1)}% to ${(torrent.progress * 100).toFixed(1)}%` : undefined
	}
	const findFileProblem = async () => {
		for (const file of files.filter(isComplete)) {
			const size = await fileSize(destination(file))
			if (size !== file.size) {
				return size === undefined ? `Missing in the destination: ${destination(file)}` : `Wrong size in the destination (${size} of ${file.size} bytes): ${destination(file)}`
			}
			if (await fileSize(source(file)) !== undefined) {
				return `Still in the source: ${source(file)}`
			}
		}
		return undefined
	}

	await setState('verifying')
	for (let reads = 1; ;) {
		const torrent = await readTorrent()
		if (!isChecking(torrent)) {
			const problem = findTorrentProblem(torrent) ?? await findFileProblem()
			if (!problem) {
				break
			}
			if (reads >= settleReads) {
				throw new Error(problem)
			}
			reads += 1
		}
		await deps.sleep(movePollMs)
	}

	if (item.recheck) {
		await setState('rechecking')
		await sendUnlessTimeout(deps.recheck(item.hash))
		let started = false
		for (let reads = 1; ; reads += 1) {
			await deps.sleep(movePollMs)
			const torrent = await readTorrent()
			if (isChecking(torrent)) {
				started = true
				item.recheckProgress = torrent.progress
			} else if (started || reads >= recheckStartReads) {
				// Not seen checking after several reads: a small torrent is checked between two of them.
				const problem = findTorrentProblem(torrent)
				if (problem) {
					throw new Error(`After the recheck: ${problem}`)
				}
				break
			}
		}
	}
}

// Removes a source folder left empty by the moves. Anything still in it is reported and left alone.
export async function cleanSourceFolder(source: string, watchRoots: string[]): Promise<string | undefined> {
	const entries = await readdir(source).catch(() => undefined)
	if (!entries) {
		return undefined
	}
	if (entries.length > 0) {
		return `Left in the source folder (not part of the moved torrents): ${entries.slice(0, 5).join(', ')}${entries.length > 5 ? ` and ${entries.length - 5} more` : ''}`
	}
	if (watchRoots.some((root) => samePath(root, source))) {
		return undefined
	}
	return rmdir(source).then(() => undefined, (error: unknown) => `Could not remove the empty source folder: ${message(error)}`)
}

const isActive = (item: MoveQueueItem) => item.state === 'moving' || item.state === 'verifying' || item.state === 'rechecking'
const isFinished = (item: MoveQueueItem) => item.state === 'done' || item.state === 'failed'

interface MoveQueueFile {
	items: MoveQueueItem[]
}

function isMoveQueueFile(value: unknown): value is MoveQueueFile {
	const items = (value as { items?: unknown } | null)?.items
	return Array.isArray(items) && items.every((item) => typeof item === 'object' && item !== null
		&& ['id', 'hash', 'name', 'source', 'fromSavePath', 'toSavePath', 'state'].every((key) => typeof (item as Record<string, unknown>)[key] === 'string'))
}

export function createMoveQueue(filePath: string, deps: MoveDeps, resolveDeps: ResolveDeps) {
	const status: MoveQueueStatus = { state: 'idle', items: [] }
	let writes: Promise<unknown> = Promise.resolve()
	let loop: Promise<void> | undefined

	// One write at a time: they all go through the same temporary file.
	const save = (): Promise<void> => {
		const write = writes.then(() => writeJsonFileAtomic<MoveQueueFile>(filePath, { items: status.items }))
		writes = write.catch(() => undefined)
		return write
	}
	const pause = (reason: string) => {
		status.state = 'paused'
		status.pauseReason = reason
	}
	const queuedHashes = () => status.items.filter((item) => item.state !== 'done').map((item) => item.hash)

	async function runLoop(): Promise<void> {
		for (;;) {
			const item = status.items.find(isActive) ?? status.items.find((candidate) => candidate.state === 'pending')
			if (!item) {
				status.state = 'idle'
				return
			}
			if (status.state === 'stopping') {
				pause('Stopped by the user')
				return
			}
			try {
				await runMoveItem(item, deps, { save, isStopping: () => status.state === 'stopping' })
				item.state = 'done'
			} catch (error) {
				if (error instanceof MoveInterrupted) {
					pause('Stopped by the user while qBittorrent was not answering')
					return
				}
				item.state = 'failed'
				item.error = message(error)
				pause(`Failed: ${item.name}`)
			}
			item.note = undefined
			item.finishedAtUtc = new Date(deps.now()).toISOString()
			if (item.state === 'done' && status.items.every((other) => other.source !== item.source || other.state === 'done')) {
				item.warning = await deps.onSourceDone(item.source).catch(message)
			}
			await save()
			if (item.state === 'failed') {
				return
			}
		}
	}

	function start(): MoveQueueStatus {
		if (loop) {
			// Cancels a stop that hasn't taken effect yet.
			if (status.state === 'stopping') {
				status.state = 'running'
			}
			return status
		}
		status.state = 'running'
		status.pauseReason = undefined
		loop = runLoop()
			.catch((error: unknown) => pause(message(error)))
			.finally(() => {
				loop = undefined
			})
		return status
	}

	const preview = async (text: string): Promise<MovePreviewRow[]> => resolveMoveList(parseMoveList(text), queuedHashes(), resolveDeps)

	return {
		status,
		preview,
		start,
		// The queue never starts by itself after a restart: the disks or qBittorrent may not be there yet.
		async load(): Promise<void> {
			status.items = (await readJsonFile<MoveQueueFile>(filePath, { items: [] }, isMoveQueueFile)).items
			if (status.items.some((item) => !isFinished(item))) {
				pause('The backend was restarted')
			}
		},
		stop(): MoveQueueStatus {
			if (status.state === 'running') {
				status.state = 'stopping'
			}
			return status
		},
		// Queues the valid lines. A queue paused by a failure or by the user stays paused.
		async enqueue(text: string, recheck: boolean): Promise<MoveEnqueueResult> {
			const lines = parseMoveList(text)
			const rows = await resolveMoveList(lines, queuedHashes(), resolveDeps)
			// Another request may have queued the same torrents while this one was looking them up.
			const taken = new Set(queuedHashes())
			for (const row of rows) {
				if (!row.error && row.torrents.some((torrent) => taken.has(torrent.hash))) {
					row.error = 'Torrent already in the queue'
				}
				if (row.error) {
					continue
				}
				status.items.push(...row.torrents.map((torrent): MoveQueueItem => ({
					...torrent,
					id: randomUUID(),
					source: row.source!,
					destination: row.destination!,
					recheck,
					state: 'pending',
				})))
			}
			await save()
			if (status.state === 'idle' && status.items.some((item) => item.state === 'pending')) {
				start()
			}
			return { queue: status, rows, remainingText: buildRemainingText(lines, new Set(rows.filter((row) => row.error).map((row) => row.line))) }
		},
		async retry(id: string): Promise<boolean> {
			const item = status.items.find((candidate) => candidate.id === id && candidate.state === 'failed')
			if (!item) {
				return false
			}
			item.state = 'pending'
			item.error = item.startedAtUtc = item.finishedAtUtc = item.recheckProgress = undefined
			await save()
			start()
			return true
		},
		async remove(id: string): Promise<boolean> {
			const index = status.items.findIndex((item) => item.id === id && !isActive(item))
			if (index < 0) {
				return false
			}
			status.items.splice(index, 1)
			await save()
			return true
		},
		async clearFinished(): Promise<MoveQueueStatus> {
			status.items = status.items.filter((item) => item.state !== 'done')
			await save()
			return status
		},
		// Resolves when the queue is no longer running.
		whenStopped: (): Promise<void> => loop ?? Promise.resolve(),
	}
}

// --- App service: the real qBittorrent and disks. ---

async function nearestExistingFolder(folder: string): Promise<string> {
	for (let current = folder; ; current = path.dirname(current)) {
		if (await stat(current).then(() => true, () => false)) {
			return current
		}
		if (path.dirname(current) === current) {
			throw new Error(`The destination drive is not available: ${current}`)
		}
	}
}

export async function freeSpaceForMove(fromSavePath: string, toSavePath: string): Promise<number | undefined> {
	const target = await nearestExistingFolder(toSavePath)
	if ((await stat(fromSavePath)).dev === (await stat(target)).dev) {
		return undefined
	}
	const volume = await statfs(target)
	return volume.bavail * volume.bsize
}

// With many torrents, torrents/files freezes the whole qBittorrent (23s to over 60s measured with 28k), so it is
// given time to finish and avoided when possible.
const getFiles = (hash: string) => getQbittorrentJson<TorrentFile[]>(`/api/v2/torrents/files?hash=${hash}`, 300_000)

// The content path is a file only when the torrent has a single file: torrents/info already says all about it.
export async function getTorrentFiles(torrent: QbittorrentInfo, fetchFiles = getFiles): Promise<TorrentFile[]> {
	const content = await stat(torrent.content_path).catch(() => undefined)
	return content?.isFile()
		? [{ name: path.relative(torrent.save_path, torrent.content_path), size: torrent.size, progress: torrent.progress, priority: 1 }]
		: fetchFiles(torrent.hash)
}

export const appMoveDeps: MoveDeps = {
	getTorrent: async (hash) => (await fetchLiveQbittorrentInfo([hash])).get(hash),
	getFiles: (torrent) => getTorrentFiles(torrent),
	setLocation: (hash, location) => postQbittorrentForm('/api/v2/torrents/setLocation', { hashes: hash, location }),
	recheck: (hash) => postQbittorrentForm('/api/v2/torrents/recheck', { hashes: hash }),
	findMoveError: async (name, sinceMs) => {
		const entries = await getQbittorrentJson<Array<{ message: string; timestamp: number }>>('/api/v2/log/main?normal=false&info=false&warning=true&critical=true&last_known_id=-1')
		// Log timestamps are in whole seconds.
		return entries.filter((entry) => entry.timestamp >= Math.floor(sinceMs / 1000) && entry.message.includes(name)).at(-1)?.message
	},
	freeSpaceForMove,
	onSourceDone: async (source) => {
		const warning = await cleanSourceFolder(source, watchRootsState)
		// Later episodes must be matched to the new folder.
		await refreshWatchTargets()
		return warning
	},
	sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	now: () => Date.now(),
}

export const appResolveDeps: ResolveDeps = {
	findUnder: (folderOrFile) => findIndexedTorrentsUnder(getQbittorrentIndex(), folderOrFile),
	checkNewTorrents: () => checkNewQbittorrentTorrents(Date.now(), true),
	fetchLive: fetchLiveQbittorrentInfo,
	getFiles,
	pathExists: (value) => stat(value).then(() => true, () => false),
	// A folder watched on its own also receives new episodes.
	watchRoots: () => [...watchRootsState, ...watchTargetsState.filter((target) => target.standalone).map((target) => target.folderPath)],
}

export const moveQueue = createMoveQueue(path.join(dataRoot, 'move-queue.json'), appMoveDeps, appResolveDeps)
