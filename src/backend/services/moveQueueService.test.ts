import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { MoveQueueItem } from '@shared/api'
import type { ResolveDeps, TorrentFile } from './moveListService'
import { cleanSourceFolder, createMoveQueue, getTorrentFiles, runMoveItem, type MoveDeps } from './moveQueueService'
import type { QbittorrentInfo } from './qbittorrentIndexService'
import { QbittorrentRequestError } from './qbittorrentService'

const exists = (value: string) => stat(value).then(() => true, () => false)

// A qBittorrent whose torrents are single files in a temporary folder. A move stays in "moving" for two reads.
async function fakeQbittorrent(names: string[]) {
	const root = await mkdtemp(path.join(os.tmpdir(), 'nyaadl-move-'))
	const from = path.join(root, 'from', 'Series')
	const to = path.join(root, 'to', 'Series')
	await mkdir(from, { recursive: true })
	const torrents = new Map<string, QbittorrentInfo>()
	const log: string[] = []
	const pendingMoves = new Map<string, { location: string; reads: number }>()
	for (const name of names) {
		await writeFile(path.join(from, name), 'data')
		torrents.set(name, { hash: name, name, save_path: from, content_path: path.join(from, name), state: 'stalledUP', progress: 1, size: 4, added_on: 1 })
	}
	const finishMove = async (torrent: QbittorrentInfo, location: string) => {
		await mkdir(location, { recursive: true })
		await rename(path.join(torrent.save_path, torrent.name), path.join(location, torrent.name))
		Object.assign(torrent, { save_path: location, content_path: path.join(location, torrent.name), state: 'stalledUP' })
	}
	const deps: MoveDeps = {
		getTorrent: async (hash) => {
			const torrent = torrents.get(hash)
			const move = pendingMoves.get(hash)
			if (torrent && move && (move.reads -= 1) < 0) {
				pendingMoves.delete(hash)
				await finishMove(torrent, move.location)
			}
			return torrent && { ...torrent }
		},
		getFiles: async (torrent): Promise<TorrentFile[]> => [{ name: torrent.name, size: 4, progress: 1, priority: 1 }],
		setLocation: async (hash, location) => {
			log.push(`move ${hash}`)
			assert.equal([...torrents.values()].filter((torrent) => torrent.state === 'moving').length, 0, 'only one move at a time')
			torrents.get(hash)!.state = 'moving'
			pendingMoves.set(hash, { location, reads: 2 })
		},
		recheck: async (hash) => {
			log.push(`recheck ${hash}`)
		},
		findMoveError: async () => undefined,
		freeSpaceForMove: async () => undefined,
		onSourceDone: async (source) => cleanSourceFolder(source, []),
		sleep: () => new Promise((resolve) => setImmediate(resolve)),
		now: () => Date.now(),
	}
	const item = (name: string, fields: Partial<MoveQueueItem> = {}): MoveQueueItem => ({
		id: name, hash: name, name, sizeBytes: 4, source: from, destination: to, fromSavePath: from, toSavePath: to, recheck: false, state: 'pending', ...fields,
	})
	return { root, from, to, torrents, deps, log, item }
}

const run = (item: MoveQueueItem, deps: MoveDeps, isStopping = () => false) => runMoveItem(item, deps, { save: async () => undefined, isStopping })

test('an item is moved, followed until qBittorrent finishes, and checked', async () => {
	const qb = await fakeQbittorrent(['a.mkv'])
	const item = qb.item('a.mkv')
	const states: string[] = []
	await runMoveItem(item, qb.deps, { save: async () => void states.push(item.state), isStopping: () => false })
	assert.deepEqual(states, ['moving', 'verifying'])
	assert.equal(await readFile(path.join(qb.to, 'a.mkv'), 'utf8'), 'data')
	assert.deepEqual([item.copiedFiles, item.totalFiles, item.copiedBytes], [1, 1, 4])
})

test('an interrupted item goes on from what qBittorrent says, without asking for the move again', async () => {
	const qb = await fakeQbittorrent(['a.mkv'])
	await qb.deps.setLocation('a.mkv', qb.to)
	await run(qb.item('a.mkv', { state: 'moving' }), qb.deps)
	// Already there: only checked.
	await run(qb.item('a.mkv', { state: 'verifying' }), qb.deps)
	assert.deepEqual(qb.log, ['move a.mkv'])
})

test('nothing is moved when the destination has the file, the source lacks it, or there is no space', async () => {
	const qb = await fakeQbittorrent(['a.mkv', 'b.mkv'])
	await mkdir(qb.to, { recursive: true })
	await writeFile(path.join(qb.to, 'a.mkv'), 'other')
	await assert.rejects(run(qb.item('a.mkv'), qb.deps), /already exists in the destination/)
	await assert.rejects(run(qb.item('b.mkv'), { ...qb.deps, freeSpaceForMove: async () => 3 }), /Not enough free space.*4 bytes needed, 3 free/)
	await rename(path.join(qb.from, 'b.mkv'), path.join(qb.root, 'gone.mkv'))
	await assert.rejects(run(qb.item('b.mkv'), qb.deps), /missing in the source/)
	assert.deepEqual(qb.log, [])
	assert.equal(await readFile(path.join(qb.to, 'a.mkv'), 'utf8'), 'other')
})

test('a move qBittorrent gives up on fails with the reason from its log', async () => {
	const qb = await fakeQbittorrent(['a.mkv'])
	const refusing: MoveDeps = { ...qb.deps, setLocation: async () => undefined }
	await assert.rejects(run(qb.item('a.mkv'), refusing), /did not move the torrent/)
	await assert.rejects(run(qb.item('a.mkv'), { ...refusing, findMoveError: async () => 'Failed to move: disk full' }), /disk full/)
})

test('the check fails on a broken torrent, a lost or truncated file, and lower progress', async () => {
	const moved = async (change: (qb: Awaited<ReturnType<typeof fakeQbittorrent>>) => unknown) => {
		const qb = await fakeQbittorrent(['a.mkv'])
		await mkdir(qb.to, { recursive: true })
		await rename(path.join(qb.from, 'a.mkv'), path.join(qb.to, 'a.mkv'))
		qb.torrents.get('a.mkv')!.save_path = qb.to
		await change(qb)
		return run(qb.item('a.mkv', { state: 'moving', progressBefore: 1 }), qb.deps)
	}
	await assert.rejects(moved((qb) => { qb.torrents.get('a.mkv')!.state = 'missingFiles' }), /"missingFiles"/)
	await assert.rejects(moved((qb) => { qb.torrents.get('a.mkv')!.progress = 0.5 }), /dropped from 100.0% to 50.0%/)
	await assert.rejects(moved((qb) => writeFile(path.join(qb.to, 'a.mkv'), 'da')), /Wrong size/)
	await assert.rejects(moved((qb) => rename(path.join(qb.to, 'a.mkv'), path.join(qb.root, 'x'))), /Missing in the destination/)
	await assert.rejects(moved((qb) => writeFile(path.join(qb.from, 'a.mkv'), 'data')), /Still in the source/)
})

test('a forced recheck waits for the check and fails if pieces are lost', async () => {
	for (const result of [1, 0.9]) {
		const qb = await fakeQbittorrent(['a.mkv'])
		const reads = [{ state: 'checkingUP', progress: 0.3 }, { state: 'checkingUP', progress: 0.8 }, { state: 'stalledUP', progress: result }]
		let checking = false
		const deps: MoveDeps = {
			...qb.deps,
			recheck: async () => { checking = true },
			getTorrent: async (hash) => {
				const torrent = await qb.deps.getTorrent(hash)
				return checking && torrent ? { ...torrent, ...(reads.length > 1 ? reads.shift()! : reads[0]!) } : torrent
			},
		}
		const item = qb.item('a.mkv', { recheck: true })
		if (result === 1) {
			await run(item, deps)
			assert.equal(item.recheckProgress, 0.8)
		} else {
			await assert.rejects(run(item, deps), /After the recheck: The progress dropped from 100.0% to 90.0%/)
		}
	}
})

test('qBittorrent not answering during a move is waited out, unless the user stops the queue', async () => {
	const qb = await fakeQbittorrent(['a.mkv'])
	const item = qb.item('a.mkv')
	let reads = 0
	const notes: Array<string | undefined> = []
	const flaky: MoveDeps = {
		...qb.deps,
		getTorrent: async (hash) => {
			reads += 1
			if (reads === 2 || reads === 3) {
				throw new Error('timeout')
			}
			notes.push(item.note)
			return qb.deps.getTorrent(hash)
		},
	}
	await run(item, flaky)
	assert.equal(notes[1], 'qBittorrent is not answering: timeout')
	assert.equal(item.note, undefined)

	const other = await fakeQbittorrent(['a.mkv'])
	let answered = false
	const dead: MoveDeps = { ...other.deps, getTorrent: async (hash) => {
		if (answered) {
			throw new Error('timeout')
		}
		answered = true
		return other.deps.getTorrent(hash)
	} }
	const stopped = other.item('a.mkv')
	await assert.rejects(run(stopped, dead, () => true))
	assert.equal(stopped.state, 'moving')
})

// Regression: torrents/files freezes a qBittorrent with many torrents for up to a minute, and every item failed with a timeout.
test('the files of a single-file torrent are known without torrents/files; only a folder needs it', async () => {
	const qb = await fakeQbittorrent(['a.mkv'])
	const torrent = qb.torrents.get('a.mkv')!
	const asked: string[] = []
	const fetchFiles = async (hash: string): Promise<TorrentFile[]> => {
		asked.push(hash)
		return []
	}
	assert.deepEqual(await getTorrentFiles({ ...torrent, save_path: path.dirname(qb.from) }, fetchFiles), [{ name: path.join('Series', 'a.mkv'), size: 4, progress: 1, priority: 1 }])
	assert.deepEqual(asked, [])
	await getTorrentFiles({ ...torrent, content_path: qb.from }, fetchFiles)
	await getTorrentFiles({ ...torrent, content_path: path.join(qb.from, 'missing.mkv') }, fetchFiles)
	assert.deepEqual(asked, ['a.mkv', 'a.mkv'])
})

test('a request that times out may have been carried out, so the move is followed; other errors fail the item', async () => {
	const qb = await fakeQbittorrent(['a.mkv', 'b.mkv'])
	const failing = (kind: 'timeout' | 'http'): MoveDeps => ({
		...qb.deps,
		setLocation: async (hash, location) => {
			if (kind === 'timeout') {
				await qb.deps.setLocation(hash, location)
			}
			throw new QbittorrentRequestError(kind, kind)
		},
	})
	await run(qb.item('a.mkv'), failing('timeout'))
	assert.equal(await exists(path.join(qb.to, 'a.mkv')), true)
	await assert.rejects(run(qb.item('b.mkv'), failing('http')), /http/)
})

test('the source folder is removed only when empty and not a watched root', async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), 'nyaadl-clean-'))
	const folder = path.join(root, 'Series')
	await mkdir(folder)
	await writeFile(path.join(folder, 'notes.txt'), '')
	assert.match(await cleanSourceFolder(folder, []) ?? '', /Left in the source folder.*notes\.txt/)
	assert.equal(await exists(path.join(folder, 'notes.txt')), true)
	const empty = path.join(root, 'Empty')
	await mkdir(empty)
	await cleanSourceFolder(empty, [empty])
	assert.equal(await exists(empty), true)
	assert.equal(await cleanSourceFolder(empty, []), undefined)
	assert.equal(await exists(empty), false)
})

function resolveDepsFor(qb: Awaited<ReturnType<typeof fakeQbittorrent>>): ResolveDeps {
	return {
		findUnder: (value) => ({
			torrents: [...qb.torrents.values()].filter((torrent) => torrent.content_path.startsWith(value)).map((torrent) => ({ hash: torrent.hash, name: torrent.name, contentPath: torrent.content_path, addedOn: 1, size: 4 })),
			owners: [],
		}),
		checkNewTorrents: async () => undefined,
		fetchLive: async (hashes) => new Map(hashes.flatMap((hash) => (qb.torrents.has(hash) ? [[hash, qb.torrents.get(hash)!] as const] : []))),
		getFiles: (hash) => qb.deps.getFiles(qb.torrents.get(hash)!),
		pathExists: async () => false,
		watchRoots: () => [],
	}
}

test('the queue moves a folder torrent by torrent, removes the emptied source and returns the refused lines', async () => {
	const qb = await fakeQbittorrent(['b.mkv', 'a.mkv', 'c.mkv'])
	const filePath = path.join(qb.root, 'queue.json')
	const queue = createMoveQueue(filePath, qb.deps, resolveDepsFor(qb))
	const result = await queue.enqueue(`> ${path.dirname(qb.to)}\n${qb.from}\nZ:\\nothing`, false)
	assert.equal(result.remainingText, `> ${path.dirname(qb.to)}\nZ:\\nothing`)
	await queue.whenStopped()
	assert.equal(queue.status.state, 'idle')
	assert.deepEqual(qb.log, ['move a.mkv', 'move b.mkv', 'move c.mkv'])
	assert.deepEqual((await readdir(qb.to)).sort(), ['a.mkv', 'b.mkv', 'c.mkv'])
	assert.equal(await exists(qb.from), false)
	await queue.clearFinished()
	assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), { items: [] })
})

test('a failure pauses the queue; retrying resumes it', async () => {
	const qb = await fakeQbittorrent(['a.mkv', 'b.mkv'])
	await mkdir(qb.to, { recursive: true })
	await writeFile(path.join(qb.to, 'a.mkv'), 'other')
	const queue = createMoveQueue(path.join(qb.root, 'queue.json'), qb.deps, resolveDepsFor(qb))
	await queue.enqueue(`${qb.from} -> ${qb.to}`, false)
	await queue.whenStopped()
	assert.equal(queue.status.state, 'paused')
	assert.deepEqual(queue.status.items.map((item) => item.state), ['failed', 'pending'])
	assert.deepEqual(qb.log, [])

	await rename(path.join(qb.to, 'a.mkv'), path.join(qb.root, 'other.mkv'))
	assert.equal(await queue.retry(queue.status.items[0]!.id), true)
	await queue.whenStopped()
	assert.equal(queue.status.state, 'idle')
	assert.deepEqual(queue.status.items.map((item) => [item.state, item.error]), [['done', undefined], ['done', undefined]])
})

test('stopping waits for the current item, and the queue comes back paused after a restart', async () => {
	const qb = await fakeQbittorrent(['a.mkv', 'b.mkv'])
	const filePath = path.join(qb.root, 'queue.json')
	const queue = createMoveQueue(filePath, qb.deps, resolveDepsFor(qb))
	await queue.enqueue(`${qb.from} -> ${qb.to}`, false)
	queue.stop()
	await queue.whenStopped()
	assert.equal(queue.status.state, 'paused')
	assert.deepEqual(queue.status.items.map((item) => item.state), ['done', 'pending'])

	const restarted = createMoveQueue(filePath, qb.deps, resolveDepsFor(qb))
	await restarted.load()
	assert.equal(restarted.status.state, 'paused')
	assert.deepEqual(qb.log, ['move a.mkv'])
	restarted.start()
	await restarted.whenStopped()
	assert.deepEqual(qb.log, ['move a.mkv', 'move b.mkv'])
	assert.equal(restarted.status.state, 'idle')
})
