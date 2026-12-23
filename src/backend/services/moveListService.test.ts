import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { buildRemainingText, parseMoveList, resolveMoveList, resolveSavePath, type ResolveDeps, type TorrentFile } from './moveListService'
import { createQbittorrentIndex, findIndexedTorrentsUnder, toIndexedTorrent, upsertTorrent, type QbittorrentInfo } from './qbittorrentIndexService'

const parseOne = (text: string) => parseMoveList(text)[0]!

test('sources go into the "> folder" above them, and "->" gives one its own destination', () => {
	const lines = parseMoveList([
		'> L:\\2025.1 Inverno\\',
		'Q:\\2025.1 Inverno\\Foo [720p]\\',
		'',
		'Q:\\2025.1 Inverno\\Bar -> M:\\x\\Bar [720p]',
		'> K:\\2018',
		'Q:\\2018\\Baz',
	].join('\r\n'))
	assert.deepEqual(lines.map(({ line, source, destination, error }) => ({ line, source, destination, error })), [
		{ line: 2, source: 'Q:\\2025.1 Inverno\\Foo [720p]', destination: 'L:\\2025.1 Inverno\\Foo [720p]', error: undefined },
		{ line: 4, source: 'Q:\\2025.1 Inverno\\Bar', destination: 'M:\\x\\Bar [720p]', error: undefined },
		{ line: 6, source: 'Q:\\2018\\Baz', destination: 'K:\\2018\\Baz', error: undefined },
	])
})

test('everything inside double quotes is literal, in any of the three positions', () => {
	const [first, second] = parseMoveList('> "L:\\in -> out"\n"Q:\\A -> B"\n"Q:\\> C -> D" -> "L:\\E -> F"')
	assert.equal(first?.source, 'Q:\\A -> B')
	assert.equal(first?.destination, 'L:\\in -> out\\A -> B')
	assert.equal(second?.source, 'Q:\\> C -> D')
	assert.equal(second?.destination, 'L:\\E -> F')
	// "" is one quote; a backslash before the closing quote is just the end of the folder.
	assert.equal(parseOne('"Q:\\say ""hi""" -> L:\\x').source, 'Q:\\say "hi"')
	assert.equal(parseOne('"Q:\\folder\\" -> "L:\\folder\\"').source, 'Q:\\folder')
	// An arrow without spaces around it is part of the path.
	assert.equal(parseOne('Q:\\a->b -> L:\\x').source, 'Q:\\a->b')
})

test('lines that cannot be read safely are refused instead of guessed', () => {
	const errorOf = (text: string) => parseOne(text).error ?? ''
	assert.match(errorOf('Q:\\a -> L:\\b -> c'), /Ambiguous/)
	assert.match(errorOf('> L:\\a -> b'), /Ambiguous/)
	assert.match(errorOf('"Q:\\a -> L:\\b'), /Unclosed quote/)
	assert.match(errorOf('"Q:\\a" L:\\b'), /Unexpected text/)
	assert.match(errorOf('Q:\\a "b" -> L:\\b'), /Quote in the middle/)
	assert.match(errorOf('Q:\\a'), /No destination/)
	assert.match(errorOf('Q:\\a ->'), /Not a full path/)
	assert.match(errorOf('folder\\a -> L:\\b'), /Not a full path/)
	assert.match(errorOf('\\a -> L:\\b'), /Not a full path/)
	assert.match(errorOf('Q:a -> L:\\b'), /Not a full path/)
	assert.match(parseMoveList('> nope\nQ:\\a')[1]?.error ?? '', /line above is invalid/)
})

test('the remaining text keeps each refused line under its destination', () => {
	const lines = parseMoveList('> L:\\one\nQ:\\a\nQ:\\b\n> L:\\two\nQ:\\c\n> bad\nQ:\\d')
	assert.equal(buildRemainingText(lines, new Set([3, 5, 6, 7])), '> L:\\one\nQ:\\b\n> L:\\two\nQ:\\c\n> bad\nQ:\\d')
	assert.equal(buildRemainingText(lines, new Set()), '')
})

test('the new save path keeps the names inside the torrent', () => {
	const inSeries = { save_path: 'Q:\\s\\Foo' }
	assert.equal(resolveSavePath(inSeries, 'Q:\\s\\Foo', 'L:\\s\\Foo renamed'), 'L:\\s\\Foo renamed')
	assert.equal(resolveSavePath(inSeries, 'Q:\\s', 'L:\\t'), 'L:\\t\\Foo')
	assert.equal(resolveSavePath(inSeries, 'Q:\\s\\Foo\\ep.mkv', 'L:\\s\\ep.mkv'), 'L:\\s')
	assert.equal(resolveSavePath(inSeries, 'Q:\\s\\Foo\\ep.mkv', 'L:\\s\\other.mkv'), undefined)
	assert.equal(resolveSavePath(inSeries, 'Q:\\s\\Foo\\Batch\\ep.mkv', 'L:\\s\\Batch\\ep.mkv'), 'L:\\s')
})

function torrent(hash: string, savePath: string, name: string): QbittorrentInfo {
	return { hash, name, save_path: savePath, content_path: path.join(savePath, name), state: 'stalledUP', progress: 1, size: 100, added_on: 1 }
}

// `known` is what the index starts with; `live` is what qBittorrent has.
function resolver(live: QbittorrentInfo[], options: { known?: QbittorrentInfo[]; files?: Record<string, string[]>; exists?: boolean } = {}) {
	const index = createQbittorrentIndex()
	for (const info of options.known ?? live) {
		upsertTorrent(index, toIndexedTorrent(info))
	}
	const calls = { checks: 0 }
	const deps: ResolveDeps = {
		findUnder: (value) => findIndexedTorrentsUnder(index, value),
		checkNewTorrents: async () => {
			calls.checks += 1
			for (const info of live) {
				upsertTorrent(index, toIndexedTorrent(info))
			}
		},
		fetchLive: async (hashes) => new Map(live.filter((info) => hashes.includes(info.hash)).map((info) => [info.hash, info])),
		getFiles: async (hash) => (options.files?.[hash] ?? [live.find((info) => info.hash === hash)!.name]).map((name): TorrentFile => ({ name, size: 1, progress: 1, priority: 1 })),
		pathExists: async () => options.exists ?? true,
		watchRoots: () => ['L:\\s'],
	}
	return { calls, resolve: (text: string, queued: string[] = []) => resolveMoveList(parseMoveList(text), queued, deps) }
}

test('a series folder resolves to all its torrents, a file or a batch folder to one', async () => {
	const { resolve } = resolver([torrent('b', 'Q:\\s\\Foo', 'Foo - 02.mkv'), torrent('a', 'Q:\\s\\Foo', 'Foo - 01.mkv'), torrent('c', 'Q:\\s', 'Foobar batch')])
	const [series, batch] = await resolve('> L:\\s\nq:/S/foo\nQ:\\s\\Foobar batch')
	assert.deepEqual(series?.torrents.map((item) => [item.hash, item.toSavePath]), [['a', 'L:\\s\\foo'], ['b', 'L:\\s\\foo']])
	assert.equal(series?.sizeBytes, 200)
	assert.deepEqual(series?.warnings, [])
	assert.deepEqual(batch?.torrents.map((item) => [item.hash, item.toSavePath]), [['c', 'L:\\s']])
	const [file] = await resolve('Q:\\s\\Foo\\Foo - 01.mkv -> M:\\z\\Foo - 01.mkv')
	assert.deepEqual(file?.torrents.map((item) => [item.hash, item.toSavePath]), [['a', 'M:\\z']])
	assert.match(file?.warnings[0] ?? '', /outside the watched roots/)
})

test('a path without torrents is reported, after looking once for new ones in qBittorrent', async () => {
	const added = torrent('n', 'Q:\\s\\New', 'New - 01.mkv')
	const { resolve, calls } = resolver([added], { known: [] })
	const rows = await resolve('> L:\\s\nQ:\\s\\New\nQ:\\s\\Nothing')
	assert.equal(rows[0]?.torrents[0]?.hash, 'n')
	assert.match(rows[1]?.error ?? '', /No qBittorrent torrent found/)
	assert.equal(calls.checks, 1)
	const [missing] = await resolver([], { exists: false }).resolve('Q:\\typo -> L:\\s\\typo')
	assert.match(missing?.error ?? '', /does not exist on disk/)
})

test('a torrent the index still has in the source but qBittorrent already moved is not found there', async () => {
	const { resolve } = resolver([torrent('a', 'K:\\elsewhere', 'Foo.mkv')], { known: [torrent('a', 'Q:\\s', 'Foo.mkv')] })
	assert.match((await resolve('Q:\\s\\Foo.mkv -> L:\\s\\Foo.mkv'))[0]?.error ?? '', /rebuild the qBittorrent index/)
})

test('unsafe lines are refused with the reason', async () => {
	const batch = torrent('a', 'Q:\\s', 'Batch')
	const { resolve } = resolver([batch])
	const errorOf = async (text: string, queued?: string[]) => (await resolve(text, queued)).at(-1)?.error ?? ''
	assert.match(await errorOf('Q:\\s\\Batch\\ep.mkv -> L:\\s\\ep.mkv'), /only part of the torrent "Batch".*Q:\\s\\Batch/)
	assert.match(await errorOf('Q:\\s\\Batch -> L:\\s\\Renamed'), /Renaming the content/)
	assert.match(await errorOf('Q:\\s\\Batch -> q:\\s\\batch'), /are the same/)
	assert.match(await errorOf('Q:\\s\\Batch -> Q:\\s\\Batch\\x'), /inside the source/)
	assert.match(await errorOf('> L:\\s\nQ:\\s\\Batch\nQ:\\s\\Batch'), /already in the queue or in a line above/)
	assert.match(await errorOf('Q:\\s\\Batch -> L:\\s\\Batch', ['a']), /already in the queue/)
})

test('torrents in one content folder are refused only when they share a file', async () => {
	const pair = [torrent('a', 'H:\\s', 'Earl'), torrent('b', 'H:\\s', 'Earl')]
	const text = 'H:\\s\\Earl -> L:\\s\\Earl'
	const [shared] = await resolver(pair, { files: { a: ['Earl\\1.mkv'], b: ['Earl/1.mkv', 'Earl/2.mkv'] } }).resolve(text)
	assert.match(shared?.error ?? '', /shares its files/)
	const [separate] = await resolver(pair, { files: { a: ['Earl/1.mkv'], b: ['Earl/2.mkv'] } }).resolve(text)
	assert.equal(separate?.error, undefined)
	assert.equal(separate?.torrents.length, 2)
})
