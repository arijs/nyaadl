import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildImportedDecisions, buildImportPage, groupTorrentsByRoot, type ImportGroups } from './qbittorrentImportService'
import type { IndexedTorrent } from './qbittorrentIndexService'

let nextId = 0
const torrent = (contentPath: string, nyaaTorrentId?: string): IndexedTorrent => {
	nextId += 1
	return { hash: `hash${nextId}`, contentPath, name: contentPath.split('\\').at(-1)!, nyaaTorrentId, addedOn: nextId, size: 1024 ** 2 }
}
const summarize = (groups: ImportGroups) => Object.fromEntries([...groups.roots.values()].map((root) => [root.path, [...root.folders.values()].map((folder) => `${folder.path} (${folder.torrents.length})`)]))

test('a single file belongs to its folder, whose parent is the root', () => {
	const groups = groupTorrentsByRoot([
		torrent('L:\\2023.2 Primavera\\Foo [720p]\\Foo - 01.mkv'),
		torrent('l:\\2023.2 primavera\\foo [720p]\\Foo - 02.mkv'),
	], [])
	assert.deepEqual(summarize(groups), { 'L:\\2023.2 Primavera': ['L:\\2023.2 Primavera\\Foo [720p] (2)'] })
})

test('a batch is the series folder, or is inside it when the grandparent is a known root', () => {
	const groups = groupTorrentsByRoot([
		torrent('Q:\\2022.3 Verão\\Bar [720p]\\Bar - 01 ~ 12 [720p]'),
		torrent('Q:\\2022.3 Verão\\Baz - 01 ~ 12 [720p]'),
		torrent('Q:\\2022.3 Verão\\Foo [720p]\\Foo - 01.mkv'),
	], [])
	assert.deepEqual(summarize(groups), { 'Q:\\2022.3 Verão': ['Q:\\2022.3 Verão\\Foo [720p] (1)', 'Q:\\2022.3 Verão\\Bar [720p] (1)', 'Q:\\2022.3 Verão\\Baz - 01 ~ 12 [720p] (1)'] })
})

test("a drive's root found through a file does not turn season folders into series folders", () => {
	const groups = groupTorrentsByRoot([
		torrent('O:\\Movie\\Movie.mkv'),
		torrent('O:\\1997.4 Outono\\Battle Athletes'),
	], [])
	assert.deepEqual(summarize(groups), { 'O:\\': ['O:\\Movie (1)'], 'O:\\1997.4 Outono': ['O:\\1997.4 Outono\\Battle Athletes (1)'] })
})

test('inside a watch root the folder is always the first level below it', () => {
	const groups = groupTorrentsByRoot([
		torrent('Q:\\Season\\Foo [720p]\\Extras\\Foo - NCOP.mkv'),
		torrent('Q:\\Season\\Foo [720p]\\Foo - 01 ~ 12'),
		torrent('Q:\\Season 2\\Bar [720p]\\Bar - 01.mkv'),
	], ['Q:\\Season'])
	assert.deepEqual(summarize(groups), { 'Q:\\Season': ['Q:\\Season\\Foo [720p] (2)'], 'Q:\\Season 2': ['Q:\\Season 2\\Bar [720p] (1)'] })
})

test('videos without a series folder are only counted', () => {
	const groups = groupTorrentsByRoot([torrent('J:\\Loose.mkv'), torrent('Q:\\Season\\Loose.mkv')], ['Q:\\Season'])
	assert.equal(groups.roots.size, 0)
	assert.equal(groups.ungrouped, 2)
})

test('buildImportPage counts, searches, sorts and paginates roots and folders', () => {
	const many = Array.from({ length: 25 }, (_, index) => torrent(`M:\\Root ${String(index).padStart(2, '0')}\\Series\\ep.mkv`))
	const groups = groupTorrentsByRoot([
		...many,
		torrent('L:\\Season\\Foo\\Foo - 01.mkv', '1'),
		torrent('L:\\Season\\Foo\\Foo - 02.mkv', '2'),
		torrent('L:\\Season\\Bar\\Bar - 01.mkv'),
	], [])
	const known = { watchRoots: ['M:\\Root 00'], standaloneTargets: ['L:\\Season\\foo'], torrentIds: new Set(['1']) }

	const first = buildImportPage(groups, {}, known)
	assert.deepEqual([first.totalItems, first.totalPages, first.items.length], [26, 2, 20])
	assert.deepEqual(first.items[0], { path: 'L:\\Season', folders: 2, torrents: 3, notInHistory: 1, tracked: false })
	assert.equal(first.items[1]?.tracked, true)
	assert.equal(buildImportPage(groups, { page: 99 }, known).items.length, 6)
	assert.deepEqual(buildImportPage(groups, { query: 'bar' }, known).items.map((row) => row.path), ['L:\\Season'])

	const folders = buildImportPage(groups, { rootPath: 'l:\\season' }, known)
	assert.deepEqual(folders.items.map((row) => [row.path, row.torrents, row.tracked]), [['L:\\Season\\Foo', 2, true], ['L:\\Season\\Bar', 1, false]])
})

test('buildImportedDecisions records each unknown Nyaa torrent once', () => {
	const name = '[Erai-raws] Foo - 02 [720p][MultiSub]'
	const decisions = buildImportedDecisions([
		torrent('L:\\S\\Foo\\known.mkv', '1'),
		torrent(`L:\\S\\Foo\\${name}.mkv`, '2'),
		torrent(`O:\\S\\Foo\\${name}.mkv`, '2'),
		torrent('L:\\S\\Foo\\not from nyaa.mkv'),
	], new Set(['1']), {})
	assert.equal(decisions.length, 1)
	const { status, reason, item } = decisions[0]!
	assert.deepEqual([status, reason], ['already_downloaded', 'imported from qBittorrent'])
	assert.deepEqual([item.torrentId, item.title, item.page, item.resolution, item.viewUrl, item.sizeText], ['2', name, 0, '720p', '/view/2', '1.0 MiB'])
	assert.deepEqual((item as typeof item & { internalNames: string[] }).internalNames, [`${name}.mkv`])
})
