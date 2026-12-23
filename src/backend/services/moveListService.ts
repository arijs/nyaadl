import path from 'node:path'
import type { MovePreviewRow, MovePreviewTorrent } from '@shared/api'
import { normalizeQbittorrentPath, type IndexedTorrent, type QbittorrentInfo } from './qbittorrentIndexService'
import { getRootMatch } from './watchTargetService'

// The pasted list:
//   > <parent folder>                    destination of the lines below
//   <source>                             goes into the parent folder, keeping its name
//   <source> -> <full destination>       own destination, name included
// Any path may be in double quotes; everything inside is literal ("" is one quote, a backslash is a backslash).

export interface ParsedMoveLine {
	line: number
	raw: string
	// The "> ..." line this one is under, to rebuild the text of the refused lines.
	headerRaw?: string
	source?: string
	destination?: string
	error?: string
}

type PathToken = { value: string; rest: string } | { error: string }

// Reads one path from the start of `text`; `rest` is what comes after it, trimmed.
function readPath(text: string): PathToken {
	const input = text.trim()
	if (!input.startsWith('"')) {
		const separator = /\s->(?=\s|$)/.exec(input)
		const value = separator ? input.slice(0, separator.index).trim() : input
		if (value.includes('"')) {
			return { error: 'Quote in the middle of a path: put the whole path in quotes and write the inner quote as ""' }
		}
		return { value, rest: separator ? input.slice(separator.index).trim() : '' }
	}
	let value = ''
	for (let index = 1; index < input.length; index += 1) {
		if (input[index] !== '"') {
			value += input[index]
		} else if (input[index + 1] === '"') {
			value += '"'
			index += 1
		} else {
			return { value, rest: input.slice(index + 1).trim() }
		}
	}
	return { error: 'Unclosed quote' }
}

function trailingTextError(rest: string): string {
	return rest.startsWith('->')
		? 'Ambiguous "->": put the paths in quotes'
		: `Unexpected text after the closing quote: ${rest}`
}

// Absolute and without a trailing separator. On Windows "\folder" depends on the current drive, so it is refused.
function toAbsolutePath(value: string): string | undefined {
	return path.isAbsolute(value) && (path.sep === '/' || path.parse(value).root.length > 1) ? path.resolve(value) : undefined
}

function readLastPath(text: string): { value: string } | { error: string } {
	const token = readPath(text)
	if ('error' in token) {
		return token
	}
	if (token.rest) {
		return { error: trailingTextError(token.rest) }
	}
	const value = toAbsolutePath(token.value)
	return value ? { value } : { error: `Not a full path: ${token.value || '(empty)'}` }
}

export function parseMoveList(text: string): ParsedMoveLine[] {
	const lines: ParsedMoveLine[] = []
	let header: { raw: string; value?: string } | undefined
	for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
		const raw = rawLine.trim()
		const line = index + 1
		if (!raw) {
			continue
		}
		if (raw.startsWith('>')) {
			const parent = readLastPath(raw.slice(1))
			header = { raw, value: 'value' in parent ? parent.value : undefined }
			if ('error' in parent) {
				lines.push({ line, raw, error: parent.error })
			}
			continue
		}
		const base = { line, raw, headerRaw: header?.raw }
		const first = readPath(raw)
		if ('error' in first) {
			lines.push({ ...base, error: first.error })
			continue
		}
		const source = toAbsolutePath(first.value)
		if (!source) {
			lines.push({ ...base, error: `Not a full path: ${first.value || '(empty)'}` })
			continue
		}
		if (first.rest) {
			const own = first.rest.startsWith('->') ? readLastPath(first.rest.slice(2)) : { error: trailingTextError(first.rest) }
			lines.push('value' in own ? { ...base, source, destination: own.value } : { ...base, source, error: own.error })
		} else if (!header) {
			lines.push({ ...base, source, error: 'No destination: add a "> folder" line above or "-> full path" after it' })
		} else if (!header.value) {
			lines.push({ ...base, source, error: 'The "> folder" line above is invalid' })
		} else {
			lines.push({ ...base, source, destination: path.join(header.value, path.basename(source)) })
		}
	}
	return lines
}

// Text with only the refused lines, each still under its "> ..." line.
export function buildRemainingText(lines: ParsedMoveLine[], refusedLines: Set<number>): string {
	const output: string[] = []
	let header: string | undefined
	for (const entry of lines) {
		if (!refusedLines.has(entry.line)) {
			continue
		}
		if (entry.headerRaw && entry.headerRaw !== header) {
			// An invalid header is itself a refused line, already written.
			if (output.at(-1) !== entry.headerRaw) {
				output.push(entry.headerRaw)
			}
			header = entry.headerRaw
		}
		output.push(entry.raw)
	}
	return output.join('\n')
}

const pathKey = (value: string) => normalizeQbittorrentPath(value).replace(/\/$/, '')
export const samePath = (left: string, right: string) => pathKey(left) === pathKey(right)
export const isInsidePath = (child: string, parent: string) => pathKey(child).startsWith(`${pathKey(parent)}/`)

// The save path that takes the torrent from `source` to `destination`. qBittorrent keeps the names inside the
// save path, so when the source is part of the torrent's own content the destination must end with the same names.
export function resolveSavePath(torrent: Pick<QbittorrentInfo, 'save_path'>, source: string, destination: string): string | undefined {
	if (samePath(torrent.save_path, source) || isInsidePath(torrent.save_path, source)) {
		return path.join(destination, path.relative(source, torrent.save_path))
	}
	let savePath = destination
	for (const name of path.relative(torrent.save_path, source).split(path.sep).reverse()) {
		if (path.basename(savePath) !== name) {
			return undefined
		}
		savePath = path.dirname(savePath)
	}
	return savePath
}

export interface TorrentFile {
	name: string
	size: number
	progress: number
	priority: number
}

export interface ResolveDeps {
	findUnder: (folderOrFile: string) => { torrents: IndexedTorrent[]; owners: IndexedTorrent[] }
	checkNewTorrents: () => Promise<unknown>
	fetchLive: (hashes: string[]) => Promise<Map<string, QbittorrentInfo>>
	getFiles: (hash: string) => Promise<TorrentFile[]>
	pathExists: (value: string) => Promise<boolean>
	watchRoots: () => string[]
}

async function listFileKeys(torrent: QbittorrentInfo, deps: ResolveDeps): Promise<Set<string>> {
	return new Set((await deps.getFiles(torrent.hash)).map((file) => pathKey(path.join(torrent.save_path, file.name))))
}

// Torrents may legitimately share a folder; sharing a file means that moving one leaves the other without it.
async function findTorrentSharingFiles(torrent: QbittorrentInfo, deps: ResolveDeps): Promise<QbittorrentInfo | undefined> {
	const candidates = deps.findUnder(torrent.content_path).torrents.filter((other) => other.hash !== torrent.hash && samePath(other.contentPath, torrent.content_path))
	if (candidates.length === 0) {
		return undefined
	}
	const live = [...(await deps.fetchLive(candidates.map((other) => other.hash))).values()].filter((other) => samePath(other.content_path, torrent.content_path))
	const files = live.length > 0 ? await listFileKeys(torrent, deps) : new Set<string>()
	for (const other of live) {
		if ([...(await listFileKeys(other, deps))].some((file) => files.has(file))) {
			return other
		}
	}
	return undefined
}

async function resolveTorrents(source: string, destination: string, takenHashes: Set<string>, deps: ResolveDeps, searchNew: () => Promise<unknown>): Promise<MovePreviewTorrent[]> {
	let found = deps.findUnder(source)
	if (found.torrents.length === 0 && found.owners.length === 0) {
		await searchNew()
		found = deps.findUnder(source)
	}
	if (found.torrents.length === 0 && found.owners.length > 0) {
		const owner = found.owners[0]!
		throw new Error(`This is only part of the torrent "${owner.name}"; use its whole path: ${owner.contentPath}`)
	}
	const live = [...(await deps.fetchLive(found.torrents.map((torrent) => torrent.hash))).values()]
		.filter((torrent) => samePath(torrent.content_path, source) || isInsidePath(torrent.content_path, source))
	if (live.length === 0) {
		throw new Error(await deps.pathExists(source)
			? 'No qBittorrent torrent found for this path. If it was moved recently, rebuild the qBittorrent index'
			: 'No qBittorrent torrent found, and this path does not exist on disk')
	}
	const torrents: MovePreviewTorrent[] = []
	for (const torrent of live) {
		if (takenHashes.has(torrent.hash)) {
			throw new Error(`Torrent already in the queue or in a line above: ${torrent.name}`)
		}
		const toSavePath = resolveSavePath(torrent, source, destination)
		if (!toSavePath) {
			throw new Error(`Renaming the content of a torrent is not supported; the destination must end with the same name: ${path.basename(source)}`)
		}
		const sharing = await findTorrentSharingFiles(torrent, deps)
		if (sharing) {
			throw new Error(`"${torrent.name}" shares its files with another torrent ("${sharing.name}", ${sharing.hash}), which would lose them`)
		}
		torrents.push({ hash: torrent.hash, name: torrent.name, sizeBytes: torrent.size, fromSavePath: torrent.save_path, toSavePath })
	}
	return torrents.sort((left, right) => left.name.localeCompare(right.name))
}

// Finds the torrents of every line. Nothing is moved; what goes wrong in a line stays in that line.
export async function resolveMoveList(lines: ParsedMoveLine[], queuedHashes: Iterable<string>, deps: ResolveDeps): Promise<MovePreviewRow[]> {
	const takenHashes = new Set(queuedHashes)
	const rows: MovePreviewRow[] = []
	let newTorrentsSearch: Promise<unknown> | undefined
	const searchNew = () => (newTorrentsSearch ??= deps.checkNewTorrents())
	for (const { line, raw, source, destination, error } of lines) {
		const row: MovePreviewRow = { line, raw, source, destination, sizeBytes: 0, torrents: [], warnings: [], error }
		rows.push(row)
		if (error || !source || !destination) {
			continue
		}
		if (samePath(source, destination)) {
			row.error = 'Source and destination are the same'
			continue
		}
		if (isInsidePath(destination, source)) {
			row.error = 'The destination is inside the source'
			continue
		}
		try {
			row.torrents = await resolveTorrents(source, destination, takenHashes, deps, searchNew)
		} catch (reason) {
			row.error = reason instanceof Error ? reason.message : String(reason)
			continue
		}
		row.sizeBytes = row.torrents.reduce((total, torrent) => total + torrent.sizeBytes, 0)
		for (const torrent of row.torrents) {
			takenHashes.add(torrent.hash)
		}
		if (!getRootMatch(destination, deps.watchRoots())) {
			row.warnings.push('The destination is outside the watched roots: new episodes will not be matched to it')
		}
	}
	return rows
}
