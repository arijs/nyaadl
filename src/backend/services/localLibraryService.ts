import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import type { WatchTarget } from '@shared/types'

const videoExtensions = new Set(['.mkv', '.mp4', '.avi', '.m4v', '.mov', '.wmv'])
// "Title - 03" or "Title S01E03" (the season is dropped, so both styles of the same episode match).
const reEpisode = /\s-\s(\d{1,4}(?:v\d+)?)\b|\bS\d{1,2}E(\d{1,4}(?:v\d+)?)\b/i
const reEpisodeTag = /\s-\s\d{1,4}(?:v\d+)?\s*(\([^)]+\))/i
const reFileHash = /\[([a-f0-9]{8})\](?=\.[^.]+$|$)/i
const reMultiSubTag = /\[\s*multisub\s*\]/i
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

export interface ReleaseFingerprint {
	episode?: string
	source?: string
	episodeTag?: string
	fileHash?: string
	isMultisub: boolean
}

export interface TorrentVideoFile {
	name: string
	length?: number
	fingerprint: ReleaseFingerprint
}

export interface ExistingLocalMatch {
	status: 'exact' | 'conflict'
	reason: string
	localPath: string
	localName: string
	localSize: number
	episode?: string
	source?: string
	episodeTag?: string
	fileHash?: string
	torrentFileName?: string
	torrentFileSize?: number
}

function normalizeToken(value: string | undefined): string | undefined {
	const normalized = value?.trim().replace(/\s+/g, ' ').toLowerCase()
	return normalized || undefined
}

function extractSource(value: string): string | undefined {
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

export function extractReleaseFingerprint(value: string): ReleaseFingerprint {
	const episodeMatch = reEpisode.exec(value)
	const episode = episodeMatch?.[1] ?? episodeMatch?.[2]
	const source = normalizeToken(extractSource(value))
	const episodeTag = normalizeToken(reEpisodeTag.exec(value)?.[1])
	const fileHash = normalizeToken(reFileHash.exec(value)?.[1])
	const isMultisub = reMultiSubTag.test(value)
	return { episode, source, episodeTag, fileHash, isMultisub }
}

function hasSameOptionalToken(left: string | undefined, right: string | undefined): boolean {
	if (left && right) {
		return left === right
	}
	return Boolean(left) === Boolean(right)
}

function hasSameBooleanToken(left: boolean | undefined, right: boolean | undefined): boolean {
	if (typeof left === 'boolean' && typeof right === 'boolean') {
		return left === right
	}
	return Boolean(left) === Boolean(right)
}

export function isVideoFile(fileName: string): boolean {
	return videoExtensions.has(path.extname(fileName).toLowerCase())
}

const maxSubfolderDepth = 2
const maxLocalVideoFiles = 200

// Video files under the target folder and its subfolders, shallowest first. The default limits are for looking for an
// already downloaded torrent: two levels down (a batch lands in the torrent's root folder) and 200 files.
async function listLocalVideoPaths(folderPath: string, maxDepth = maxSubfolderDepth, maxFiles = maxLocalVideoFiles): Promise<string[]> {
	const videoPaths: string[] = []
	let folders = [folderPath]
	for (let depth = 0; depth <= maxDepth && folders.length > 0; depth++) {
		const subfolders: string[] = []
		for (const folder of folders) {
			for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
				const entryPath = path.join(folder, entry.name)
				if (entry.isDirectory()) {
					subfolders.push(entryPath)
				} else if (entry.isFile() && isVideoFile(entry.name)) {
					videoPaths.push(entryPath)
					if (videoPaths.length >= maxFiles) {
						return videoPaths
					}
				}
			}
		}
		folders = subfolders
	}
	return videoPaths
}

// Every video of the target, as paths relative to its folder: the folder is the target, whatever its files are called.
export async function listTargetVideoFiles(target: WatchTarget): Promise<string[]> {
	return (await listLocalVideoPaths(target.folderPath, Infinity, Infinity)).map((filePath) => path.relative(target.folderPath, filePath))
}

// Each subfolder is a group of its own: it is usually another season, or the extras.
// "Title - 03(1.5) (DVD)": the second number is another numbering of the episode, not a tag that sets a version apart.
// Only for the groups on screen; the check for already downloaded torrents compares the names as they are.
function readVersionFingerprint(fileName: string): ReleaseFingerprint {
	return extractReleaseFingerprint(fileName.replace(/(\s-\s\d{1,4}(?:v\d+)?)\s*\(\d{1,3}(?:\.\d+)?\)/i, '$1'))
}

export function buildTargetFileKey(relativePath: string): string {
	const subfolder = path.dirname(relativePath)
	const comboKey = buildFingerprintComboKey(readVersionFingerprint(path.basename(relativePath)))
	return subfolder === '.' ? comboKey : `${subfolder}|${comboKey}`
}

// Groups files released the same way (source / episode tag / multisub), e.g. "adn|none|true".
export function buildFingerprintComboKey(fingerprint: ReleaseFingerprint): string {
	return `${fingerprint.source ?? 'none'}|${fingerprint.episodeTag ?? 'none'}|${fingerprint.isMultisub}`
}

export interface FingerprintComboBreakdown {
	key: string
	subfolder?: string
	source?: string
	episodeTag?: string
	isMultisub: boolean
	fileCount: number
	count: number
	minEpisode?: string
	maxEpisode?: string
	// Episodes inside this version's range that only another version in the same folder has.
	otherVersionEpisodes?: number[]
}

// Episodes that no version in the folder has, between the first and the last one found.
export interface MissingEpisodes {
	subfolder?: string
	episodes: number[]
}

function extractEpisodeNumber(value: string): number | undefined {
	const match = /^(\d{1,4})/.exec(value)
	if (!match) {
		return undefined
	}
	const parsed = Number.parseInt(match[1]!, 10)
	return Number.isNaN(parsed) ? undefined : parsed
}

// Openings, specials and the like have their own numbering.
const extra = String.raw`(?:(?:NC)?(?:OP|ED)|SP|PV|CM|Menu(?=\s?\d)|Opening|Ending|Special|Extra|Bonus|Omake|Trailer|Teaser|Preview|Promo)s?\d*\b`
const reExtraBefore = new RegExp(String.raw`\b${extra}`, 'i')
const reExtraAfter = new RegExp(String.raw`^[\s-]*${extra}`, 'i')
// Episode in names that extractReleaseFingerprint doesn't read, from the clearest style to the vaguest.
const looseEpisodePatterns = [
	reEpisode, // "Title_-_01_[DVD]", once the underscores are gone
	/\b(?:ep|episode)[\s.]*(\d{1,3}(?:v\d+)?)\b/i, // "Title Ep01"
	/\b\d{1,2}x(\d{2,3})\b/, // "Title 1x01"
	/#(\d{1,3}(?:v\d+)?)\b/, // "Title #01"
	/^(\d{2,3})(?=\s)/, // "01 - Name of the episode"
	/\s(\d{2,3})(?=[-~+&]\d{2,3}(?:\s|$))/, // "Title 01-02"
	/\s(\d{2,3}(?:v\d+)?)(?=\s-\s)/, // "Title 01 - Name of the episode"
	/[\s-](\d{1,3}(?:v\d+)?)$/, // "Title 01"
	/\s(\d{2,3}(?:v\d+(?=[a-z]?\b)|(?=\s)))/i, // "Title 01 Name of the episode"
]

// Episodes in a video's name; a file with several ("Ep01-03", "01 & 02") gives them all. `loose` also reads the styles
// above, which are only good for counting files on screen, not to decide whether a torrent was already downloaded.
export function readEpisodes(fileName: string, loose = true): string[] {
	// "Title 30 sec preview": a duration.
	const name = path.parse(fileName).name.replace(/(?<![a-z\d.])\d+[\s_]*sec(?:onds?)?(?![a-z])/gi, '')
	const title = name
		.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
		.replace(/_|\.(?!\d)|(?<!\d)\./g, ' ')
		.replace(/\s+v\d+\s*$/i, '')
		.trim()
	const strict = extractReleaseFingerprint(name).episode
	for (const pattern of strict ? [reEpisode] : loose ? looseEpisodePatterns : []) {
		const match = pattern.exec(title)
		const first = match?.[1] ?? match?.[2]
		if (!match || !first) {
			continue
		}
		const rest = title.slice(match.index + match[0].length)
		if (!strict && (reExtraBefore.test(title.slice(0, match.index)) || reExtraAfter.test(rest))) {
			continue
		}
		const start = Number.parseInt(first, 10)
		const end = Number.parseInt(/^(?:-|\s?[~&+]\s?)(?:ep?)?(\d{2,3})(?:v\d+)?(?=\s|$)/i.exec(rest)?.[1] ?? '', 10)
		return end > start ? [first, ...Array.from({ length: end - start }, (_, index) => String(start + index + 1).padStart(2, '0'))] : [first]
	}
	return strict ? [strict] : []
}

const isExtrasFolder = (subfolder = '') => reExtraBefore.test(path.basename(subfolder))

// "Ulysses 31 - Episode 01": a number that every file has belongs to the title.
function dropTitleNumbers(names: string[]): string[] {
	const words = names.map((name) => new Set(name.split(/[\s_]+/)))
	const shared = names.length > 2 ? [...words[0]!].filter((word) => /^\d+$/.test(word) && words.every((other) => other.has(word))) : []
	return shared.length === 0 ? names : names.map((name) => extractReleaseFingerprint(name).episode ? name : name.split(/[\s_]+/).filter((word) => !shared.includes(word)).join(' '))
}

function findGaps(numbers: number[]): number[] {
	const first = Math.min(...numbers)
	return Array.from({ length: numbers.length > 0 ? Math.max(...numbers) - first + 1 : 0 }, (_, index) => first + index)
		.filter((number) => !numbers.includes(number))
}

export async function analyzeFingerprintCombos(target: WatchTarget): Promise<{ fingerprintCombos: FingerprintComboBreakdown[]; missingEpisodes: MissingEpisodes[] }> {
	const comboMap = new Map<string, { subfolder?: string; names: string[]; episodes: Set<string>; fingerprint: ReleaseFingerprint }>()

	for (const relativePath of await listTargetVideoFiles(target)) {
		const name = path.basename(relativePath)
		const subfolder = path.dirname(relativePath)
		const comboKey = buildTargetFileKey(relativePath)
		const combo = comboMap.get(comboKey) ?? { subfolder: subfolder === '.' ? undefined : subfolder, names: [], episodes: new Set<string>(), fingerprint: readVersionFingerprint(name) }
		combo.names.push(name)
		comboMap.set(comboKey, combo)
	}
	for (const { subfolder, names, episodes } of comboMap.values()) {
		// A lone file is usually a movie, where the number is part of the title; in a folder of extras, it isn't an episode.
		const loose = names.length > 1 && !isExtrasFolder(subfolder)
		dropTitleNumbers(names).flatMap((name) => readEpisodes(name, loose)).forEach((episode) => episodes.add(episode))
	}

	const numbersByCombo = new Map<string, number[]>()
	// All the versions in a folder together: an episode is only missing when none of them has it.
	const numbersByFolder = new Map<string | undefined, number[]>()
	for (const [key, { subfolder, episodes }] of comboMap) {
		const numbers = [...episodes].map(extractEpisodeNumber).filter((episode) => episode !== undefined)
		numbersByCombo.set(key, numbers)
		if (!isExtrasFolder(subfolder)) {
			numbersByFolder.set(subfolder, [...numbersByFolder.get(subfolder) ?? [], ...numbers])
		}
	}

	const fingerprintCombos = Array.from(comboMap, ([key, item]) => {
		const numbers = numbersByCombo.get(key)!
		const otherVersionEpisodes = findGaps(numbers).filter((episode) => numbersByFolder.get(item.subfolder)?.includes(episode))
		return {
			key,
			subfolder: item.subfolder,
			source: item.fingerprint.source,
			episodeTag: item.fingerprint.episodeTag,
			isMultisub: item.fingerprint.isMultisub,
			fileCount: item.names.length,
			count: item.episodes.size,
			minEpisode: numbers.length > 0 ? Math.min(...numbers).toString() : undefined,
			maxEpisode: numbers.length > 0 ? Math.max(...numbers).toString() : undefined,
			otherVersionEpisodes: otherVersionEpisodes.length > 0 ? otherVersionEpisodes : undefined,
		}
	})
	const missingEpisodes = Array.from(numbersByFolder, ([subfolder, numbers]) => ({ subfolder, episodes: findGaps(numbers) }))
		.filter(({ episodes }) => episodes.length > 0)
	return { fingerprintCombos, missingEpisodes }
}

export function buildTorrentVideoFiles(videoNames: string[], files: Array<{ path: string[]; length?: number }>): TorrentVideoFile[] {
	const lengthsByName = new Map<string, number | undefined>()
	for (const file of files) {
		const baseName = path.basename(file.path.join(path.sep))
		if (baseName) {
			lengthsByName.set(baseName, file.length)
		}
	}

	return videoNames
		.filter((name) => isVideoFile(name))
		.map((name) => ({
			name,
			length: lengthsByName.get(name),
			fingerprint: extractReleaseFingerprint(name),
		}))
}

export async function findExistingLocalMatch(target: WatchTarget, title: string, torrentVideoFiles: TorrentVideoFile[]): Promise<ExistingLocalMatch | undefined> {
	const titleFingerprint = extractReleaseFingerprint(title)
	const candidateFingerprints = torrentVideoFiles
		.map((file) => file.fingerprint)
		.filter((fingerprint) => fingerprint.episode || fingerprint.source)
		.concat(titleFingerprint.episode || titleFingerprint.source ? [titleFingerprint] : [])
	let conflictMatch: ExistingLocalMatch | undefined

	for (const localPath of await listLocalVideoPaths(target.folderPath)) {
		const localName = path.basename(localPath)
		const localStat = await stat(localPath).catch(() => undefined)
		if (!localStat?.isFile()) {
			continue
		}

		const localFingerprint = extractReleaseFingerprint(localName)
		const sameEpisodeAndSource = candidateFingerprints.find((fingerprint) => {
			if (!fingerprint.episode || !localFingerprint.episode || fingerprint.episode !== localFingerprint.episode) {
				return false
			}
			if (fingerprint.source && localFingerprint.source) {
				if (fingerprint.source !== localFingerprint.source) {
					return false
				}
			} else if (Boolean(fingerprint.source) !== Boolean(localFingerprint.source)) {
				return false
			}
			if (!hasSameOptionalToken(fingerprint.episodeTag, localFingerprint.episodeTag)) {
				return false
			}
			if (!hasSameOptionalToken(fingerprint.fileHash, localFingerprint.fileHash)) {
				return false
			}
			if (!hasSameBooleanToken(fingerprint.isMultisub, localFingerprint.isMultisub)) {
				return false
			}
			return true
		})

		if (!sameEpisodeAndSource) {
			continue
		}

		const exactFile = torrentVideoFiles.find((file) => file.name === localName)
		if (exactFile && exactFile.length === localStat.size) {
			return {
				status: 'exact',
				reason: `existing file matches ${localName}`,
				localPath,
				localName,
				localSize: localStat.size,
				episode: localFingerprint.episode,
				source: localFingerprint.source,
				episodeTag: localFingerprint.episodeTag,
				fileHash: localFingerprint.fileHash,
				torrentFileName: exactFile.name,
				torrentFileSize: exactFile.length,
			}
		}

		const expectedFile = torrentVideoFiles.find((file) => file.fingerprint.episode === localFingerprint.episode && file.fingerprint.source === localFingerprint.source)
		conflictMatch ??= {
			status: 'conflict',
			reason: `existing file conflict for episode ${localFingerprint.episode ?? 'unknown'}${localFingerprint.source ? ` / ${localFingerprint.source}` : ''}`,
			localPath,
			localName,
			localSize: localStat.size,
			episode: localFingerprint.episode,
			source: localFingerprint.source,
			episodeTag: localFingerprint.episodeTag,
			fileHash: localFingerprint.fileHash,
			torrentFileName: expectedFile?.name,
			torrentFileSize: expectedFile?.length,
		}
	}

	return conflictMatch
}

// The torrent's own video files, by name. All of them present means the torrent is already downloaded.
export async function findExistingLocalMatchByNames(target: WatchTarget, names: string[]): Promise<ExistingLocalMatch | undefined> {
	const videoNames = names.filter((name) => isVideoFile(name))
	if (videoNames.length === 0) {
		return undefined
	}

	const localPathsByName = new Map((await listLocalVideoPaths(target.folderPath)).map((localPath) => [path.basename(localPath), localPath]))
	const localPaths = videoNames.map((name) => localPathsByName.get(name))
	const fileStats = await Promise.all(localPaths.map((localPath) => localPath ? stat(localPath).catch(() => undefined) : undefined))
	if (!fileStats.every((fileStat) => fileStat?.isFile())) {
		return undefined
	}

	const localName = videoNames[0]!
	return {
		status: 'exact',
		reason: `existing local files found for ${videoNames.length === 1 ? localName : `${videoNames.length} torrent files`}`,
		localPath: localPaths[0]!,
		localName,
		localSize: fileStats[0]!.size,
	}
}

export async function findExistingLocalMatchByTitle(target: WatchTarget, title: string): Promise<ExistingLocalMatch | undefined> {
	const titleFingerprint = extractReleaseFingerprint(title)
	if (!titleFingerprint.episode) {
		return undefined
	}

	for (const localPath of await listLocalVideoPaths(target.folderPath)) {
		const localName = path.basename(localPath)
		const localStat = await stat(localPath).catch(() => undefined)
		if (!localStat?.isFile()) {
			continue
		}

		const localFingerprint = extractReleaseFingerprint(localName)
		if (!localFingerprint.episode || localFingerprint.episode !== titleFingerprint.episode) {
			continue
		}
		if (titleFingerprint.source && localFingerprint.source && titleFingerprint.source !== localFingerprint.source) {
			continue
		}
		if (Boolean(titleFingerprint.source) !== Boolean(localFingerprint.source)) {
			continue
		}
		if (!hasSameOptionalToken(titleFingerprint.episodeTag, localFingerprint.episodeTag)) {
			continue
		}
		if (!hasSameOptionalToken(titleFingerprint.fileHash, localFingerprint.fileHash)) {
			continue
		}
		if (!hasSameBooleanToken(titleFingerprint.isMultisub, localFingerprint.isMultisub)) {
			continue
		}

		return {
			status: 'exact',
			reason: `existing local episode/source found for ${localName}`,
			localPath,
			localName,
			localSize: localStat.size,
			episode: localFingerprint.episode,
			source: localFingerprint.source,
			episodeTag: localFingerprint.episodeTag,
			fileHash: localFingerprint.fileHash,
		}
	}

	return undefined
}