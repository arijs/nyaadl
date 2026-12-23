import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { WatchTarget } from '@shared/types'
import { analyzeFingerprintCombos, buildTorrentVideoFiles, extractReleaseFingerprint, findExistingLocalMatch, findExistingLocalMatchByNames, readEpisodes } from './localLibraryService.js'
import { buildWatchTargetMatchCandidates } from './watchlistService.js'

const repoRoot = path.resolve(process.cwd())
const torrentsDir = path.join(repoRoot, 'torrents')

async function listSnapshotFiles(dirPath: string): Promise<string[]> {
	const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => [])
	const files: string[] = []

	for (const entry of entries) {
		const fullPath = path.join(dirPath, entry.name)
		if (entry.isDirectory()) {
			files.push(...await listSnapshotFiles(fullPath))
			continue
		}
		if (entry.isFile() && entry.name === 'snapshot.json') {
			files.push(fullPath)
		}
	}

	return files
}

async function readTitlesFromSnapshot(filePath: string): Promise<string[]> {
	const raw = await readFile(filePath, 'utf8')
	const parsed = JSON.parse(raw) as unknown
	if (!Array.isArray(parsed)) {
		return []
	}

	return parsed
		.map((item) => {
			if (!item || typeof item !== 'object') {
				return undefined
			}
			const record = item as Record<string, unknown>
			return typeof record.title === 'string' ? record.title : undefined
		})
		.filter((title): title is string => Boolean(title && title.trim()))
}

const providerMatchers: Array<{ pattern: RegExp; value: string }> = [
	{ pattern: /\bhidive\b/i, value: 'hidive' },
	{ pattern: /\badn\b/i, value: 'adn' },
	{ pattern: /\bcr\b|\bcrunchyroll\b/i, value: 'cr' },
	{ pattern: /\bnf\b|\bnetflix\b/i, value: 'nf' },
	{ pattern: /\bamzn\b|\bamazon\b/i, value: 'amzn' },
	{ pattern: /\bdsnp\b|\bdisney\+?\b/i, value: 'dsnp' },
	{ pattern: /\babema\b/i, value: 'abema' },
	{ pattern: /\bbglobal\b/i, value: 'bglobal' },
	{ pattern: /\baniplus\b/i, value: 'aniplus' },
	{ pattern: /\bbahamut\b|\bbaha\b/i, value: 'bahamut' },
	{ pattern: /\bunext\b|\bu-next\b/i, value: 'unext' },
]

function extractExpectedSource(value: string): string | undefined {
	const bracketContents = Array.from(value.matchAll(/\[([^\]]+)\]/g), (match) => match[1] ?? '')
	for (const segment of bracketContents) {
		for (const provider of providerMatchers) {
			if (provider.pattern.test(segment)) {
				return provider.value
			}
		}
	}

	for (const provider of providerMatchers) {
		if (provider.pattern.test(value)) {
			return provider.value
		}
	}

	return undefined
}

function extractExpectedEpisodeTag(value: string): string | undefined {
	const episodeTag = /\s-\s\d{1,4}(?:v\d+)?\s*(\([^)]+\))/i.exec(value)?.[1]
	return episodeTag?.trim().replace(/\s+/g, ' ').toLowerCase() || undefined
}

function extractExpectedIsMultisub(value: string): boolean {
	return /\[\s*multisub\s*\]/i.test(value)
}

function toComboKey(title: string): string {
	const fingerprint = extractReleaseFingerprint(title)
	return `${fingerprint.source ?? 'none'}|${fingerprint.episodeTag ?? 'none'}|${fingerprint.isMultisub ? 'multi' : 'mono'}`
}

test('extractReleaseFingerprint differentiates MultiSub from mono-sub releases', () => {
	const monoTitle = '[Erai-raws] Meitantei Precure - 01 [480p CR WEB-DL AVC AAC][A936C40F].mkv'
	const multiTitle = '[Erai-raws] Meitantei Precure - 01 [480p CR WEB-DL AVC AAC][MultiSub][C1E5CAC5].mkv'
	const revisionTitle = '[Erai-raws] Fate Strange Fake - 04v2 [480p CR WEB-DL AVC AAC][MultiSub][6C1B061D].mkv'

	const mono = extractReleaseFingerprint(monoTitle)
	const multi = extractReleaseFingerprint(multiTitle)
	const revision = extractReleaseFingerprint(revisionTitle)

	assert.equal(mono.source, 'cr')
	assert.equal(multi.source, 'cr')
	assert.equal(revision.source, 'cr')
	assert.equal(mono.episodeTag, undefined)
	assert.equal(multi.episodeTag, undefined)
	assert.equal(revision.episodeTag, undefined)
	assert.equal(mono.isMultisub, false)
	assert.equal(multi.isMultisub, true)
	assert.equal(revision.isMultisub, true)
	assert.equal(revision.episode, '04v2')
})

test('extractReleaseFingerprint reads the episode from an SxxExx token', () => {
	const fingerprint = extractReleaseFingerprint('[ToonsHub] Even the Student Council Has Its Holes S01E03 REPACK 1080p UNCENSORED ADN WEB-DL AAC2.0 H.264 (Seitokai ni mo Ana wa Aru!, Multi-Subs)')
	assert.equal(fingerprint.episode, '03')
	assert.equal(extractReleaseFingerprint('Some Show S02E12v2 1080p.mkv').episode, '12v2')
	assert.equal(extractReleaseFingerprint('[Erai-raws] Some Show - 07 [1080p CR WEB-DL AVC AAC].mkv').episode, '07')
})

test('analyzeFingerprintCombos reports missing episode numbers for a gap in the range', async () => {
	const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'nyaadl-jingai-'))
	const folderName = '[Erai-raws] Jingai Kyoushitsu no Ningengirai Kyoushi [480p]'
	const targetFolder = path.join(tempRoot, folderName)
	const seriesKey = 'jingai kyoushitsu no ningengirai kyoushi'

	try {
		await mkdir(targetFolder, { recursive: true })

		for (const episode of ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '13']) {
			const fileName = `[Erai-raws] Jingai Kyoushitsu no Ningengirai Kyoushi - ${episode} [480p CR WEB-DL AVC AAC][MultiSub][FD972D85].mkv`
			await writeFile(path.join(targetFolder, fileName), '')
		}

		const watchTarget: WatchTarget = {
			folderName,
			folderPath: targetFolder,
			seriesKey,
			resolution: '480p',
			normalizedKey: `${seriesKey}::480p`,
			matchCandidates: buildWatchTargetMatchCandidates(folderName, seriesKey, seriesKey, {}),
		}

		const { fingerprintCombos: combos, missingEpisodes } = await analyzeFingerprintCombos(watchTarget)
		assert.equal(combos.length, 1)
		assert.equal(combos[0]?.count, 12)
		assert.deepEqual(missingEpisodes, [{ subfolder: undefined, episodes: [12] }])
		assert.equal(combos[0]?.minEpisode, '1')
		assert.equal(combos[0]?.maxEpisode, '13')
	} finally {
		await rm(tempRoot, { recursive: true, force: true })
	}
})

test('analyzeFingerprintCombos counts episode revisions like 04v2 as distinct entries', async () => {
	const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'nyaadl-fate-strange-fake-v2-'))
	const folderName = '[Erai-raws] Fate-Strange Fake [480p]'
	const targetFolder = path.join(tempRoot, folderName)
	const seriesKey = 'fate-strange fake'

	try {
		await mkdir(targetFolder, { recursive: true })

		for (const episode of ['01', '02', '03', '04', '04v2', '05', '06', '07', '08', '09', '10', '11']) {
			const hash = episode === '04v2' ? '6C1B061D' : 'FD972D85'
			const fileName = `[Erai-raws] Fate Strange Fake - ${episode} [480p CR WEB-DL AVC AAC][MultiSub][${hash}].mkv`
			await writeFile(path.join(targetFolder, fileName), '')
		}

		const watchTarget: WatchTarget = {
			folderName,
			folderPath: targetFolder,
			seriesKey,
			resolution: '480p',
			normalizedKey: `${seriesKey}::480p`,
			matchCandidates: buildWatchTargetMatchCandidates(folderName, seriesKey, seriesKey, {}),
		}

		const { fingerprintCombos: combos } = await analyzeFingerprintCombos(watchTarget)
		assert.equal(combos.length, 1)
		assert.equal(combos[0]?.count, 12)
		assert.equal(combos[0]?.minEpisode, '1')
		assert.equal(combos[0]?.maxEpisode, '11')
	} finally {
		await rm(tempRoot, { recursive: true, force: true })
	}
})

test('findExistingLocalMatchByNames and findExistingLocalMatch find a batch saved in the torrent root folder', async () => {
	const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'nyaadl-batch-'))
	const folderName = '[Erai-raws] Watashi no Shiawase na Kekkon Special [720p]'
	const targetFolder = path.join(tempRoot, folderName)
	const batchFolder = path.join(targetFolder, '[Erai-raws] Watashi no Shiawase na Kekkon Special - 01 ~ 03 [720p NF WEB-DL AVC AAC][MultiSub]')
	const seriesKey = 'watashi no shiawase na kekkon special'
	const names = [['01', 'AB37FB46'], ['02', '1C7BE105'], ['03', '84EEB960']]
		.map(([episode, hash]) => `[Erai-raws] Watashi no Shiawase na Kekkon Special - ${episode} [720p NF WEB-DL AVC AAC][MultiSub][${hash}].mkv`)

	try {
		await mkdir(batchFolder, { recursive: true })
		for (const name of names) {
			await writeFile(path.join(batchFolder, name), 'x')
		}

		const watchTarget: WatchTarget = {
			folderName,
			folderPath: targetFolder,
			seriesKey,
			resolution: '720p',
			normalizedKey: `${seriesKey}::720p`,
			matchCandidates: buildWatchTargetMatchCandidates(folderName, seriesKey, seriesKey, {}),
		}

		const match = await findExistingLocalMatchByNames(watchTarget, names)
		assert.equal(match?.status, 'exact')
		assert.equal(match?.localPath, path.join(batchFolder, names[0]!))

		// Not seen before (downloaded outside nyaadl): matched by the torrent's file names and sizes.
		const title = '[Erai-raws] Watashi no Shiawase na Kekkon Special - 01 ~ 03 [720p NF WEB-DL AVC AAC][MultiSub] [BATCH]'
		const torrentFiles = buildTorrentVideoFiles(names, names.map((name) => ({ path: [path.basename(batchFolder), name], length: 1 })))
		const fresh = await findExistingLocalMatch(watchTarget, title, torrentFiles)
		assert.equal(fresh?.status, 'exact')
		assert.equal(fresh?.localPath, path.join(batchFolder, names[0]!))

		await rm(path.join(batchFolder, names[2]!))
		assert.equal(await findExistingLocalMatchByNames(watchTarget, names), undefined)
	} finally {
		await rm(tempRoot, { recursive: true, force: true })
	}
})

test('local file lookup stops at two subfolder levels and 200 video files', async () => {
	const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'nyaadl-limits-'))
	const seriesKey = 'limits'
	const watchTarget: WatchTarget = {
		folderName: 'Limits [720p]',
		folderPath: tempRoot,
		seriesKey,
		resolution: '720p',
		normalizedKey: `${seriesKey}::720p`,
		matchCandidates: [seriesKey],
	}
	const name = 'Limits - 01 [720p].mkv'

	try {
		await mkdir(path.join(tempRoot, 'a', 'b', 'c'), { recursive: true })
		await writeFile(path.join(tempRoot, 'a', 'b', 'c', name), 'x')
		assert.equal(await findExistingLocalMatchByNames(watchTarget, [name]), undefined, 'three levels down is out of reach')

		await writeFile(path.join(tempRoot, 'a', 'b', name), 'x')
		assert.equal((await findExistingLocalMatchByNames(watchTarget, [name]))?.localPath, path.join(tempRoot, 'a', 'b', name))

		for (let index = 0; index < 200; index++) {
			await writeFile(path.join(tempRoot, `Other - ${index} [720p].mkv`), '')
		}
		assert.equal(await findExistingLocalMatchByNames(watchTarget, [name]), undefined, '200 shallower files fill the limit')
	} finally {
		await rm(tempRoot, { recursive: true, force: true })
	}
})

test('extractReleaseFingerprint covers all existing source/tag/multisub combinations from snapshot.json titles', async () => {
	const snapshotFiles = await listSnapshotFiles(torrentsDir)
	assert.ok(snapshotFiles.length > 0, 'expected at least one snapshot.json file in torrents/')

	const firstTitleByCombo = new Map<string, string>()
	for (const filePath of snapshotFiles) {
		const titles = await readTitlesFromSnapshot(filePath)
		for (const title of titles) {
			const comboKey = toComboKey(title)
			if (!firstTitleByCombo.has(comboKey)) {
				firstTitleByCombo.set(comboKey, title)
			}
		}
	}

	assert.ok(firstTitleByCombo.size > 0, 'expected at least one title combination from snapshot.json files')

	for (const [comboKey, title] of firstTitleByCombo) {
		const fingerprint = extractReleaseFingerprint(title)
		assert.equal(fingerprint.source, extractExpectedSource(title), `source mismatch for ${comboKey}: ${title}`)
		assert.equal(fingerprint.episodeTag, extractExpectedEpisodeTag(title), `episodeTag mismatch for ${comboKey}: ${title}`)
		assert.equal(fingerprint.isMultisub, extractExpectedIsMultisub(title), `isMultisub mismatch for ${comboKey}: ${title}`)
	}
})

test('readEpisodes reads the naming styles found in real folders, and files with several episodes', () => {
	const cases: Array<[string, string[]]> = [
		['[a-e]_Tenshi_na_Konamaiki_36_[DVD]_v2.avi', ['36']],
		['[a-e]_Tenshi_na_Konamaiki_50_Final_Episode_[DVD]_[CB9C5B6C].avi', ['50']],
		['[Jumonji-Giri]_[A-Flux]_Tenshi_no_Shippo_Chu_Ep01-03_(865f86c4).mkv', ['01', '02', '03']],
		['[Nishi-Taku] One Off OVA - 01 & 02 [BD-Hi10][720p-AAC][E6A834F1].mkv', ['01', '02']],
		['[Vivid] Mushishi Zoku Shou - 11-12 - Odoro no Michi [473403E4].mkv', ['11', '12']],
		['[A-E]_Yakitate_Japan_11-12_[A27F3B15].avi', ['11', '12']],
		['[A-E]_Yakitate_Japan_53_-_Takitate_Gohan_01_[2D703281].avi', ['53']],
		['[a-s]_mahoromatic_-_11_-_a_person_special_to_me__rs2_[F7D1FC95].mkv', ['11']],
		['06 - Business Special - The Rise Of Earth.mkv', ['06']],
		['Onegai.Teacher.-.Please.Teacher!.-.01.-.1080p.BluRay.x264.DHD.mkv', ['01']],
		// The numbers of a title are not a range.
		['[Erai-raws] 2-5 Jigen no Ririsa - 02 [480p][Multiple Subtitle][AD624A2D].mkv', ['02']],
		['[HorribleSubs] PSYCHO-PASS 2 - 03 [720p].mkv', ['03']],
		['[Chihiro]_Aho_Girl_-_NCOP_-_11_[Blu-ray_720p_Hi10P_FLAC][E0571F7F].mkv', []],
		['999.Ending.1.mkv', []],
		// Trailers, previews and their durations.
		['[ReDone] Touka Gettan 104 sec Trailer [E51F1EC5].mkv', []],
		['[Orphan] Smash Hit! 15 sec preview (DVD) [FB527156].mkv', []],
		['Tenchi Muyo GXP - 30 Sec Promo (DVDRip 720x480p x265 HEVC FLAC 2.0)[sxales].mkv', []],
		['[DmonHiro] Anne Happy - Preview 1 [12A4F492].mkv', []],
		['[Erai-raws] Kidou Senshi Gundam 00 Second Season - 01 [480p CR WEB-DL AVC AAC][MultiSub][60CF9CA7].mkv', ['01']],
		// Two numberings: the first one is the order of the files.
		['[Orphan] Smash Hit! - 03(1.5) (DVD) [632E4274].mkv', ['03']],
	]
	for (const [name, episodes] of cases) {
		assert.deepEqual(readEpisodes(name), episodes, name)
	}
	assert.deepEqual(readEpisodes('Foo 01 [BD].mkv', false), [])
})

test('analyzeFingerprintCombos counts every video of the folder, whatever its name or resolution', async () => {
	const analyze = async (names: string[]) => {
		const folderPath = await mkdtemp(path.join(os.tmpdir(), 'nyaadl-all-videos-'))
		try {
			for (const name of names) {
				await writeFile(path.join(folderPath, name), '')
			}
			const target: WatchTarget = { folderName: 'Gin no Saji', folderPath, seriesKey: 'gin no saji', resolution: 'unknown', normalizedKey: 'gin no saji::unknown', matchCandidates: ['gin no saji'] }
			const { fingerprintCombos, missingEpisodes } = await analyzeFingerprintCombos(target)
			return [...fingerprintCombos.map((combo) => [combo.fileCount, combo.count, combo.minEpisode, combo.maxEpisode]), missingEpisodes]
		} finally {
			await rm(folderPath, { recursive: true, force: true })
		}
	}
	assert.deepEqual(await analyze(['[HorribleSubs] Gin no Saji - 01 [720p].mkv', '[Other]_Silver_Spoon_02-03_[3B873A3F].avi', 'notes.txt']), [[2, 3, '1', '3'], []])
	// "31" is in every name: it is part of the title, not episode 31.
	assert.deepEqual(await analyze(['Ulysses 31 Pilot Edit.mp4', 'Ulysses 31 Restored - Episode 01.mp4', 'Ulysses 31 Restored - Episode 02.mp4']), [[3, 2, '1', '2'], []])
})
