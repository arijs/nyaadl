import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { WatchTargetFile } from '@shared/api'
import type { DecisionRecord, TorrentItem, WatchTarget } from '@shared/types'
import { analyzeFingerprintCombos } from './localLibraryService'
import { buildMatchCandidates } from './normalizeService'
import type { IndexedTorrent } from './qbittorrentIndexService'
import { attachQbittorrentTorrents, buildLocalFileTorrentIndex, listWatchTargetFiles, type QbittorrentLookup } from './watchTargetFilesService'

function decision(torrentId: string, title: string, status: DecisionRecord['status'], internalNames?: string[]): DecisionRecord {
	const item = { torrentId, title, page: 1, seriesBaseRaw: 'aiomodarkelf', resolution: '480p', matchCandidates: ['aiomodarkelf'] } as TorrentItem
	return { torrentId, status, reason: '', createdAtUtc: '', item, ...(internalNames ? { internalNames } : {}) } as DecisionRecord
}

const adn01 = '[Erai-raws] aiomodarkelf - 01 [480p ADN WEB-DL AVC AAC][MultiSub][F1600001].mkv'
const adn02 = '[Erai-raws] aiomodarkelf - 02 [480p ADN WEB-DL AVC AAC][MultiSub][F1600002].mkv'
const hidive01 = '[Erai-raws] aiomodarkelf - 01 [480p HIDIVE WEB-DL AVC AAC][3C062332].mkv'
const hidive02 = '[Erai-raws] aiomodarkelf - 02 [480p HIDIVE WEB-DL AVC AAC][B7A0581A].mkv'

test('buildLocalFileTorrentIndex matches by internal name, by title and by CRC32 hash, latest decision first', () => {
	const find = buildLocalFileTorrentIndex([
		decision('1', 'batch title', 'approved', [adn01]),
		decision('2', adn02.replace(/\.mkv$/, ''), 'pending'),
		decision('2', adn02.replace(/\.mkv$/, ''), 'approved'),
		decision('3', 'Dr. Stone renamed release [3C062332]', 'auto_downloaded'),
	])
	assert.equal(find(adn01)?.torrentId, '1')
	assert.equal(find(adn02)?.status, 'approved')
	assert.equal(find(hidive01)?.torrentId, '3')
	assert.equal(find(hidive02), undefined)
})

test('listWatchTargetFiles lists only the requested combo, sorted by episode, with the torrent when known', async () => {
	const folderPath = await mkdtemp(path.join(os.tmpdir(), 'nyaadl-target-'))
	for (const name of [adn02, hidive01, adn01, hidive02, 'notes.txt']) {
		await writeFile(path.join(folderPath, name), 'x')
	}
	const target: WatchTarget = { folderName: 'aiomodarkelf [480p]', folderPath, seriesKey: 'aiomodarkelf', resolution: '480p', normalizedKey: 'aiomodarkelf::480p', matchCandidates: ['aiomodarkelf'] }
	const decisions = [decision('2', adn02.replace(/\.mkv$/, ''), 'approved')]

	const { fingerprintCombos: combos } = await analyzeFingerprintCombos(target)
	assert.deepEqual(combos.map((combo) => combo.key).sort(), ['adn|none|true', 'hidive|none|false'])

	const adnFiles = await listWatchTargetFiles(target, decisions, 'adn|none|true')
	assert.deepEqual(adnFiles.map((file) => file.name), [adn01, adn02])
	assert.equal(adnFiles[0]?.torrent, undefined)
	assert.equal(adnFiles[1]?.torrent?.torrentId, '2')
	assert.equal(adnFiles[1]?.sizeBytes, 1)

	const allFiles = await listWatchTargetFiles(target, decisions)
	assert.equal(allFiles.length, 4)
})

function filesForAttach(): WatchTargetFile[] {
	return [
		{ name: adn01, comboKey: 'adn|none|true', torrent: { torrentId: '1', status: 'approved', item: decision('1', 't', 'approved').item } },
		{ name: hidive01, comboKey: 'hidive|none|false' },
		{ name: hidive02, comboKey: 'hidive|none|false' },
	]
}

const indexedHidive01: IndexedTorrent = { hash: 'h1', contentPath: path.join('Q:\\target', hidive01), name: hidive01, nyaaTorrentId: '1956750', addedOn: 1744312862, size: 88696821 }

function lookup(overrides: Partial<QbittorrentLookup> = {}): QbittorrentLookup & { calls: string[] } {
	const calls: string[] = []
	return {
		calls,
		findByPath: (filePath) => (filePath === indexedHidive01.contentPath ? indexedHidive01 : undefined),
		checkNewTorrents: async () => {
			calls.push('checkNew')
		},
		fetchLive: async (hashes) => {
			calls.push(`live:${hashes.join(',')}`)
			return new Map([['h1', { hash: 'h1', name: hidive01, live: true, state: 'stalledUP', progress: 1, sizeBytes: 88696821, nyaaTorrentId: '1956750' }]])
		},
		...overrides,
	}
}

test('attachQbittorrentTorrents uses the index and live data only for files the history does not know', async () => {
	const files = filesForAttach()
	const fake = lookup()
	assert.equal(await attachQbittorrentTorrents(files, 'Q:\\target', fake), undefined)
	// hidive02 isn't indexed, so new torrents are checked first; only the indexed hash goes to qBittorrent.
	assert.deepEqual(fake.calls, ['checkNew', 'live:h1'])
	assert.equal(files[0]?.qbittorrent, undefined)
	assert.equal(files[1]?.qbittorrent?.state, 'stalledUP')
	assert.equal(files[2]?.qbittorrent, undefined)
})

test('attachQbittorrentTorrents falls back to the index data when qBittorrent is offline', async () => {
	const files = filesForAttach()
	const offline = new Error('Could not reach qBittorrent Web UI.')
	const error = await attachQbittorrentTorrents(files, 'Q:\\target', lookup({
		checkNewTorrents: () => Promise.reject(offline),
		fetchLive: () => Promise.reject(offline),
	}))
	assert.equal(error, offline.message)
	assert.deepEqual(files[1]?.qbittorrent, { hash: 'h1', name: hidive01, live: false, sizeBytes: 88696821, addedOn: 1744312862, nyaaTorrentId: '1956750' })
})

test('attachQbittorrentTorrents drops a torrent qBittorrent no longer has', async () => {
	const files = filesForAttach()
	await attachQbittorrentTorrents(files, 'Q:\\target', lookup({ fetchLive: async () => new Map() }))
	assert.equal(files[1]?.qbittorrent, undefined)
})

test('attachQbittorrentTorrents finds the batch whose content is the target folder', async () => {
	const files = filesForAttach()
	const batch: IndexedTorrent = { hash: 'b1', contentPath: 'Q:\\target', name: 'Batch', nyaaTorrentId: '826022', addedOn: 1, size: 5 }
	const fake = lookup({
		findByPath: (filePath) => [indexedHidive01, batch].find((torrent) => torrent.contentPath === filePath),
		fetchLive: async (hashes) => new Map(hashes.map((hash) => [hash, { hash, name: hash, live: true, sizeBytes: 5 }])),
	})
	await attachQbittorrentTorrents(files, 'Q:\\target', fake)
	// The file's own torrent wins over the batch, and nothing is left to look for in qBittorrent.
	assert.deepEqual(files.map((file) => file.qbittorrent?.hash), [undefined, 'h1', 'b1'])
	assert.deepEqual(fake.calls, [])
})

test('analyzeFingerprintCombos counts files and reads episodes from other naming styles', async () => {
	const analyze = async (names: string[]) => {
		const folderPath = await mkdtemp(path.join(os.tmpdir(), 'nyaadl-target-'))
		for (const name of names) {
			await writeFile(path.join(folderPath, name), 'x')
		}
		const target: WatchTarget = { folderName: 'Foo', folderPath, seriesKey: 'foo', resolution: '720p', normalizedKey: 'foo::720p', matchCandidates: names.flatMap((name) => buildMatchCandidates(name, [name])) }
		return (await analyzeFingerprintCombos(target)).fingerprintCombos.map((combo) => [combo.fileCount, combo.count, combo.minEpisode, combo.maxEpisode])
	}
	assert.deepEqual(await analyze(["[-__-'] Foo 01 [BD 720p FLAC] [2418A016].mkv", "[-__-'] Foo 02 [BD 720p FLAC] [3D8E311E].mkv"]), [[2, 2, '1', '2']])
	assert.deepEqual(await analyze(['[X]_Foo_-_01_[DVD][C4BCBD93].mkv', '[X]_Foo_-_02_[DVD][6F8F490D].mkv', '[X]_Foo_-_NCOP_-_11_[DVD][E0571F7F].mkv']), [[3, 2, '1', '2']])
	assert.deepEqual(await analyze(['[X]_Foo_Ep01v2_(78A9E8AC).mkv', '[X]_Foo_Ep02_(78A9E8AD).mkv']), [[2, 2, '1', '2']])
	// A movie: the number belongs to the title.
	assert.deepEqual(await analyze(['[X] Foo Movie 2 [BD 720p].mkv']), [[1, 0, undefined, undefined]])
})

test('an episode is missing only when no version in the folder has it', async () => {
	const analyze = async (names: string[]) => {
		const folderPath = await mkdtemp(path.join(os.tmpdir(), 'nyaadl-target-'))
		for (const name of names) {
			await mkdir(path.dirname(path.join(folderPath, name)), { recursive: true })
			await writeFile(path.join(folderPath, name), 'x')
		}
		const target: WatchTarget = { folderName: 'Foo', folderPath, seriesKey: 'foo', resolution: '720p', normalizedKey: 'foo::720p', matchCandidates: ['foo'] }
		const { fingerprintCombos, missingEpisodes } = await analyzeFingerprintCombos(target)
		return {
			missing: missingEpisodes.map(({ subfolder, episodes }) => [subfolder, episodes]),
			notes: Object.fromEntries(fingerprintCombos.map((combo) => [combo.key, combo.otherVersionEpisodes])),
		}
	}
	const files = (source: string, episodes: number[], folder = '') => episodes.map((episode) => path.join(folder, `[X] Foo - ${String(episode).padStart(2, '0')} [720p ${source} WEB-DL AVC AAC].mkv`))

	// AMZN fills episode 4 of HIDIVE; nobody has the 6. The note is only for the version with the gap.
	assert.deepEqual(await analyze([...files('HIDIVE', [1, 2, 3, 5, 7]), ...files('AMZN', [3, 4, 5])]), {
		missing: [[undefined, [6]]],
		notes: { 'hidive|none|false': [4], 'amzn|none|false': undefined },
	})
	// The gap is between the versions.
	assert.deepEqual(await analyze([...files('HIDIVE', [1, 2]), ...files('AMZN', [5])]), {
		missing: [[undefined, [3, 4]]],
		notes: { 'hidive|none|false': undefined, 'amzn|none|false': undefined },
	})
	// A season doesn't fill the gap of another one.
	assert.deepEqual((await analyze([...files('HIDIVE', [1, 3], 'S1'), ...files('AMZN', [1, 2, 3], 'S2')])).missing, [['S1', [2]]])
})

test('a second episode numbering in parentheses does not split the version into one group per file', async () => {
	const folderPath = await mkdtemp(path.join(os.tmpdir(), 'nyaadl-target-'))
	const episodes = ['01(1)', '02(2)', '03(1.5)', '04 (3)'].map((episode) => `[Orphan] Smash Hit! - ${episode} (DVD) [17586302].mkv`)
	for (const name of [...episodes, '[Orphan] Smash Hit! 15 sec preview (DVD) [FB527156].mkv', '[Orphan] Smash Hit! 30 sec preview (DVD) [3794B080].mkv']) {
		await writeFile(path.join(folderPath, name), 'x')
	}
	const target: WatchTarget = { folderName: 'Smash Hit', folderPath, seriesKey: 'smash hit', resolution: 'unknown', normalizedKey: 'smash hit::unknown', matchCandidates: ['smash hit'] }

	const { fingerprintCombos, missingEpisodes } = await analyzeFingerprintCombos(target)
	assert.deepEqual(fingerprintCombos.map((combo) => [combo.key, combo.fileCount, combo.count, combo.minEpisode, combo.maxEpisode]), [
		['none|(dvd)|false', 4, 4, '1', '4'],
		['none|none|false', 2, 0, undefined, undefined],
	])
	assert.deepEqual(missingEpisodes, [])
	assert.deepEqual((await listWatchTargetFiles(target, [], 'none|(dvd)|false')).map((file) => file.name), episodes)
})

test('videos in subfolders are listed, each subfolder as its own group, with the torrent of the file or of its folder', async () => {
	const folderPath = await mkdtemp(path.join(os.tmpdir(), 'nyaadl-target-'))
	const season1 = 'Season 1'
	const season2 = path.join('Season 2', '[X] Foo S2 [BD]')
	const names = [
		'[X] Foo Movie [BD].mkv',
		path.join(season1, '[X] Foo - 01 [BD].mkv'),
		path.join(season1, '[X] Foo - 02 [BD].mkv'),
		path.join(season2, '[X] Foo - 01 [BD].mkv'),
		path.join(season2, '[X] Foo - 03 [BD].mkv'),
		path.join(season2, 'Extras', '[X] Foo - 01 [BD].mkv'),
		path.join(season2, 'Extras', '[X] Foo - 09 [BD].mkv'),
	]
	for (const name of names) {
		await mkdir(path.dirname(path.join(folderPath, name)), { recursive: true })
		await writeFile(path.join(folderPath, name), 'x')
	}
	const target: WatchTarget = { folderName: 'Foo', folderPath, seriesKey: 'foo', resolution: 'unknown', normalizedKey: 'foo::unknown', matchCandidates: ['foo'] }

	const { fingerprintCombos: combos, missingEpisodes } = await analyzeFingerprintCombos(target)
	assert.deepEqual(missingEpisodes, [{ subfolder: season2, episodes: [2] }])
	assert.deepEqual(combos.map((combo) => [combo.subfolder, combo.fileCount, combo.count]), [
		[undefined, 1, 0],
		[season1, 2, 2],
		[season2, 2, 2],
		[path.join(season2, 'Extras'), 2, 2],
	])

	const files = await listWatchTargetFiles(target, [], combos[2]!.key)
	assert.deepEqual(files.map((file) => file.name), [names[3], names[4]])
	assert.deepEqual((await listWatchTargetFiles(target, [])).map((file) => file.name)[0], names[0])

	const batch: IndexedTorrent = { hash: 's2', contentPath: path.join(folderPath, season2), name: 'Foo S2', addedOn: 1, size: 5 }
	const asked: string[] = []
	const fake = lookup({
		findByPath: (filePath) => {
			asked.push(filePath)
			return filePath === batch.contentPath ? batch : undefined
		},
		fetchLive: async (hashes) => new Map(hashes.map((hash) => [hash, { hash, name: hash, live: true, sizeBytes: 5 }])),
	})
	const all = await listWatchTargetFiles(target, [])
	await attachQbittorrentTorrents(all, folderPath, fake)
	assert.deepEqual(all.filter((file) => file.qbittorrent?.hash === 's2').map((file) => file.name).sort(), names.slice(3).sort())
	// A torrent whose content is a folder above the target is not the target's.
	assert.ok(asked.every((filePath) => filePath.startsWith(folderPath)))
})
