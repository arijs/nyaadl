import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { BootstrapAutoDecisionSummary } from '@shared/types'

// End to end through the real HTTP client, index, config and history files, against an HTTP server that answers like qBittorrent.
test('folders of torrents already in qBittorrent are listed, imported and replayed', async (t) => {
	const root = await mkdtemp(path.join(os.tmpdir(), 'nyaadl-import-e2e-'))
	// The app keeps its data under the current folder: must change before the services are loaded.
	const previousFolder = process.cwd()
	process.chdir(root)
	t.after(() => process.chdir(previousFolder))
	const { updateQbittorrentRuntimeConfig } = await import('./qbittorrentService')
	const { rebuildQbittorrentIndex } = await import('./qbittorrentIndexService')
	const { importFromQbittorrent, listImportCandidates, listImportFilters } = await import('./qbittorrentImportService')
	const { addWatchRoot, loadStandaloneTargets, loadWatchRoots, removeStandaloneTarget, removeWatchRoot } = await import('./watchlistService')
	const { decisionsState, ensureInitialData, refreshWatchTargets, watchTargetsState } = await import('./runtimeStateService')
	const { loadDecisions } = await import('./stateService')
	const { processReplayedDecision } = await import('./bootstrapDiscoveryService')

	const season = path.join(root, '2023.2 Primavera')
	const mixed = path.join(root, 'Downloads')
	const foo = path.join(season, '[Erai-raws] Foo [720p]')
	const batch = path.join(season, '[Erai-raws] Bar - 01 ~ 12 [720p]')
	const baz = path.join(mixed, '[Erai-raws] Baz [1080p]')
	const other = path.join(mixed, 'Other')
	const gone = path.join(mixed, 'Gone')
	for (const folder of [foo, batch, baz, other]) {
		await mkdir(folder, { recursive: true })
	}
	const torrents = [
		{ content_path: path.join(foo, '[Erai-raws] Foo - 01 [720p].mkv'), id: '101', tags: 'Anime Raw' },
		{ content_path: batch, id: '102', tags: 'Anime Raw' },
		{ content_path: path.join(baz, '[Erai-raws] Baz - 01 [1080p].mkv'), id: '103', tags: '' },
		{ content_path: path.join(other, 'Other - 01.mkv'), id: undefined, tags: '' },
		{ content_path: path.join(gone, 'Gone - 01.mkv'), id: '104', tags: '' },
	].map(({ content_path, id, tags }, index) => ({
		hash: String(index + 1).repeat(40), name: path.basename(content_path), content_path, save_path: path.dirname(content_path),
		comment: id ? `https://nyaa.si/view/${id}` : '', state: 'stalledUP', progress: 1, size: 5, added_on: index + 1, tags,
	}))

	const infoQueries: string[] = []
	const posts: string[] = []
	const server = createServer((request, response) => {
		const url = new URL(request.url ?? '', 'http://localhost')
		request.resume()
		if (request.method === 'POST') {
			posts.push(url.pathname)
		}
		if (url.pathname === '/api/v2/torrents/info') {
			infoQueries.push(url.search)
			// qBittorrent takes "+" literally.
			const tag = /[?&]tag=([^&]*)/.exec(url.search)?.[1]
			const hashes = url.searchParams.get('hashes')?.split('|')
			response.end(JSON.stringify(torrents.filter((torrent) => (tag === undefined || torrent.tags === decodeURIComponent(tag)) && (!hashes || hashes.includes(torrent.hash)))))
		} else if (url.pathname === '/api/v2/torrents/categories') {
			response.end('{}')
		} else if (url.pathname === '/api/v2/torrents/tags') {
			response.end('["Anime Raw"]')
		} else {
			response.writeHead(404).end()
		}
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	t.after(() => {
		server.closeAllConnections()
		server.close()
	})
	updateQbittorrentRuntimeConfig({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })
	await ensureInitialData()
	await rebuildQbittorrentIndex()

	// Listing.
	assert.deepEqual(await listImportFilters(), { categories: [], tags: ['Anime Raw'] })
	assert.deepEqual((await listImportCandidates({})).items.map((row) => [row.path, row.folders, row.notInHistory]), [[mixed, 3, 2], [season, 2, 2]])
	infoQueries.length = 0
	assert.deepEqual((await listImportCandidates({ tag: 'Anime Raw' })).items.map((row) => row.path), [season])
	assert.deepEqual((await listImportCandidates({ tag: 'Anime Raw', rootPath: season })).items.map((row) => row.path).sort(), [batch, foo].sort())
	assert.deepEqual(infoQueries, ['?tag=Anime%20Raw'])

	// A whole root through the filter; then one folder, a folder missing on disk and a path no torrent is in.
	assert.deepEqual(await importFromQbittorrent({ tag: 'Anime Raw', roots: [season], folders: [] }), { addedRoots: [season], addedFolders: [], recorded: 2, failures: [] })
	const second = await importFromQbittorrent({ roots: [], folders: [baz, gone, path.join(root, 'elsewhere')] })
	assert.deepEqual([second.addedRoots, second.addedFolders, second.recorded, second.failures.length], [[], [baz], 1, 2])
	assert.deepEqual(await loadWatchRoots(), [season])
	assert.deepEqual(await loadStandaloneTargets(), [baz])
	assert.deepEqual(watchTargetsState.map((target) => [target.folderPath, target.standalone]).sort(), [[batch, undefined], [foo, undefined], [baz, true]].sort())
	assert.deepEqual(decisionsState.map((decision) => decision.torrentId).sort(), ['101', '102', '103'])
	assert.equal((await loadDecisions()).length, 3)

	// Importing again changes nothing.
	assert.deepEqual(await importFromQbittorrent({ roots: [season], folders: [baz] }), { addedRoots: [], addedFolders: [], recorded: 0, failures: [] })

	// Root edits keep the standalone targets.
	await addWatchRoot(other)
	await removeWatchRoot(other)
	assert.deepEqual(JSON.parse(await readFile(path.join(root, 'data', 'folders-config.json'), 'utf8')), { folders: [season], targets: [baz] })

	// Replaying the imported batch (its files are not recognized on disk) must not send it to qBittorrent again...
	const decision = decisionsState.find((entry) => entry.torrentId === '102')!
	const replay = async () => {
		const alreadyDownloaded: BootstrapAutoDecisionSummary[] = []
		await processReplayedDecision(decision, decision.item, 0, {}, false, [], [], alreadyDownloaded, [], [])
		return alreadyDownloaded.map((entry) => entry.reason)
	}
	assert.match((await replay())[0]!, /still in qBittorrent/)
	// ...nor fail when it left qBittorrent and its folder is no longer watched.
	torrents.splice(1, 1)
	await removeWatchRoot(season)
	assert.equal(await removeStandaloneTarget(baz), true)
	assert.equal(await removeStandaloneTarget(baz), false)
	await refreshWatchTargets()
	assert.equal(watchTargetsState.length, 0)
	await mkdir(path.join(root, 'torrents'))
	await writeFile(path.join(root, 'torrents', 'Bar-102.torrent'), 'not a torrent')
	assert.match((await replay())[0]!, /no watch target/)
	assert.deepEqual(posts, [])
})
