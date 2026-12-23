import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

// End to end, from the pasted text to the finished queue, through the real HTTP client, index and disk code.
// The other end is an HTTP server that answers like qBittorrent and really moves the files.
test('a pasted list is found in qBittorrent, moved and checked', async (t) => {
	const root = await mkdtemp(path.join(os.tmpdir(), 'nyaadl-move-e2e-'))
	// The app keeps its data under the current folder: must change before the services are loaded.
	const previousFolder = process.cwd()
	process.chdir(root)
	t.after(() => process.chdir(previousFolder))
	const { updateQbittorrentRuntimeConfig } = await import('./qbittorrentService')
	const { rebuildQbittorrentIndex, findIndexedTorrentByPath, getQbittorrentIndex } = await import('./qbittorrentIndexService')
	const { appMoveDeps, appResolveDeps, createMoveQueue } = await import('./moveQueueService')

	const from = path.join(root, 'from', 'Série [720p]')
	const to = path.join(root, 'to', 'Série & cia [720p]')
	await mkdir(from, { recursive: true })
	const torrents = await Promise.all(['01', '02'].map(async (episode) => {
		const name = `Ep ${episode}.mkv`
		await writeFile(path.join(from, name), 'video')
		return { hash: episode.repeat(20), name, save_path: from, content_path: path.join(from, name), state: 'stalledUP', progress: 1, size: 5, added_on: Number(episode) }
	}))

	const calls: string[] = []
	let filesRequests = 0
	const server = createServer((request, response) => {
		const chunks: Buffer[] = []
		request.on('data', (chunk: Buffer) => chunks.push(chunk))
		request.on('end', () => {
			const url = new URL(request.url ?? '', 'http://localhost')
			const form = new URLSearchParams(Buffer.concat(chunks).toString())
			const find = (hash: string | null) => torrents.find((torrent) => torrent.hash === hash)!
			if (url.pathname === '/api/v2/auth/login') {
				response.setHeader('set-cookie', 'SID=ok; HttpOnly')
				response.end('Ok.')
			} else if (request.headers.cookie !== 'SID=ok') {
				response.writeHead(403).end('Forbidden')
			} else if (url.pathname === '/api/v2/torrents/info') {
				const hashes = url.searchParams.get('hashes')?.split('|')
				response.end(JSON.stringify(torrents.filter((torrent) => !hashes || hashes.includes(torrent.hash))))
			} else if (url.pathname === '/api/v2/torrents/files') {
				filesRequests += 1
				response.end(JSON.stringify([{ name: find(url.searchParams.get('hash')).name, size: 5, progress: 1, priority: 1 }]))
			} else if (url.pathname === '/api/v2/torrents/setLocation' && request.method === 'POST') {
				const torrent = find(form.get('hashes'))
				const location = form.get('location')!
				calls.push(`move ${torrent.name}`)
				torrent.state = 'moving'
				setTimeout(() => void (async () => {
					await mkdir(location, { recursive: true })
					await rename(torrent.content_path, path.join(location, torrent.name))
					Object.assign(torrent, { save_path: location, content_path: path.join(location, torrent.name), state: 'stalledUP' })
				})(), 60)
				response.end()
			} else if (url.pathname === '/api/v2/torrents/recheck' && request.method === 'POST') {
				const torrent = find(form.get('hashes'))
				calls.push(`recheck ${torrent.name}`)
				Object.assign(torrent, { state: 'checkingUP', progress: 0 })
				setTimeout(() => Object.assign(torrent, { state: 'stalledUP', progress: 1 }), 60)
				response.end()
			} else {
				response.writeHead(404).end()
			}
		})
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	t.after(() => {
		server.closeAllConnections()
		server.close()
	})
	updateQbittorrentRuntimeConfig({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, password: 'secret' })
	await rebuildQbittorrentIndex()

	const queue = createMoveQueue(path.join(root, 'queue.json'), { ...appMoveDeps, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms / 100)) }, appResolveDeps)
	const text = `"${from}" -> "${to}"`
	assert.deepEqual((await queue.preview(text)).map((row) => [row.error, row.torrents.length]), [[undefined, 2]])
	assert.deepEqual(calls, [])

	await queue.enqueue(text, true)
	await queue.whenStopped()
	assert.deepEqual(queue.status.items.map((item) => [item.name, item.state, item.error]), [['Ep 01.mkv', 'done', undefined], ['Ep 02.mkv', 'done', undefined]])
	assert.deepEqual(calls, ['move Ep 01.mkv', 'recheck Ep 01.mkv', 'move Ep 02.mkv', 'recheck Ep 02.mkv'])
	assert.equal(filesRequests, 0)
	assert.deepEqual((await readdir(to)).sort(), ['Ep 01.mkv', 'Ep 02.mkv'])
	assert.equal(await stat(from).then(() => true, () => false), false)
	// The local index follows the move, so a second search finds the torrent in its new place.
	assert.equal(findIndexedTorrentByPath(getQbittorrentIndex(), path.join(to, 'Ep 01.mkv'))?.name, 'Ep 01.mkv')
})
