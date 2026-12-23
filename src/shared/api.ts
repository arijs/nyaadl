import type { AnidbClientStatus, AppStatus, BlacklistEntry,EraiRawsStatus,BootstrapDiscoveryResult, DailyReport, DecisionStatus, PendingItem, QbittorrentFailureItem, QbittorrentRuntimeConfig, TorrentFilter, TorrentHistoryItem, TorrentItem, WatchRootStatus, WatchTarget } from './types'
import type { ReleaseTags } from './releaseTitle'

export interface ApiEnvelope<T> {
	success: boolean
	data: T
}

export interface StatusPayload {
	status: AppStatus
	queue: PendingItem[]
	qbittorrentConfig: QbittorrentRuntimeConfig
	qbittorrentFailures: QbittorrentFailureItem[]
	eraiRaws: EraiRawsStatus
	anidb: AnidbClientStatus
}

export type StatusResponse = ApiEnvelope<StatusPayload>

export interface BootstrapDiscoveryPayload {
	result?: BootstrapDiscoveryResult
}

export type BootstrapDiscoveryResponse = ApiEnvelope<BootstrapDiscoveryPayload>

export interface TorrentHistoryQuery {
	page?: number
	pageSize?: number
	filter?: TorrentFilter
	fromDate?: string
	toDate?: string
	titleQuery?: string
	excludeTitleQuery?: string
	resolutionFilter?: string
}

export interface TorrentHistoryResponse {
	items: TorrentHistoryItem[]
	currentPage: number
	pageSize: number
	totalItems: number
	totalPages: number
	counts: Record<TorrentFilter, number>
	resolutionOptions: string[]
}

export type TorrentHistoryListResponse = ApiEnvelope<TorrentHistoryResponse>

export interface FingerprintComboBreakdown {
	key: string
	// Relative to the target folder; absent for the files right inside it.
	subfolder?: string
	source?: string
	episodeTag?: string
	isMultisub: boolean
	fileCount: number
	// Distinct episode numbers found in the file names.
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

// A local video file of a watch target, with the torrent it came from when the decision history knows it.
export interface WatchTargetFile {
	// Relative to the target folder: files in subfolders carry their path.
	name: string
	comboKey: string
	episode?: string
	sizeBytes?: number
	torrent?: {
		torrentId: string
		status: DecisionStatus
		item: TorrentItem
	}
	// Only for files the decision history doesn't know: the qBittorrent torrent whose content is this file.
	qbittorrent?: QbittorrentTorrentSummary
}

export interface QbittorrentTorrentSummary {
	hash: string
	name: string
	// false when qBittorrent didn't answer: only what the local index keeps (no state, progress, ratio or swarm).
	live: boolean
	state?: string
	progress?: number
	sizeBytes: number
	addedOn?: number
	completionOn?: number
	ratio?: number
	numComplete?: number
	numIncomplete?: number
	tags?: string
	category?: string
	// From the torrent comment ("https://nyaa.si/view/<id>") when it came from Nyaa.
	nyaaTorrentId?: string
}

// The local copy of qBittorrent's torrent list (data/qbittorrent-index.jsonl.gz); rebuilt only on request.
export interface QbittorrentIndexStatus {
	torrents: number
	fullSyncAt?: string
	newTorrentsCheckedAt?: string
}

export interface WatchTargetFilesResponse {
	files: WatchTargetFile[]
	qbittorrentIndex: QbittorrentIndexStatus
	// Set when qBittorrent couldn't be reached; files are still listed with what the history and the index know.
	qbittorrentError?: string
}

// Import from qBittorrent: watch the folders of torrents added outside nyaadl.
export interface QbittorrentImportFilters {
	categories: string[]
	tags: string[]
}

// qBittorrent filters by one category and one tag at a time.
export interface QbittorrentImportFilter {
	category?: string
	tag?: string
}

export interface QbittorrentImportCandidatesQuery extends QbittorrentImportFilter {
	query?: string
	// Lists the series folders of this root instead of the roots.
	rootPath?: string
	page?: number
	reload?: boolean
}

// A root (parent of series folders) or one series folder.
export interface QbittorrentImportRow {
	path: string
	folders: number
	torrents: number
	// Torrents from Nyaa that the decision history doesn't have.
	notInHistory: number
	tracked: boolean
}

export interface QbittorrentImportCandidatesResponse {
	items: QbittorrentImportRow[]
	currentPage: number
	pageSize: number
	totalItems: number
	totalPages: number
	// Torrents left out because they have no series folder.
	ungrouped: number
	qbittorrentIndex: QbittorrentIndexStatus
	// Set when qBittorrent couldn't be reached and the list came from the local index alone.
	qbittorrentError?: string
}

export interface QbittorrentImportRequest extends QbittorrentImportFilter {
	roots: string[]
	folders: string[]
}

export interface QbittorrentImportResult {
	addedRoots: string[]
	addedFolders: string[]
	// New "already_downloaded" records in the history.
	recorded: number
	failures: Array<{ path: string; reason: string }>
}

// Details downloader: walks the watch targets and saves Nyaa (first file), Erai, MAL and AniDB data.
export type DetailsCrawlerSource = 'nyaa' | 'erai' | 'mal' | 'anidb'
export type DetailsCrawlerStepResult = 'cached' | 'fetched' | 'no-link' | 'no-torrent' | 'skipped' | 'error'

export interface DetailsCrawlerEntry {
	folderName: string
	rootName: string
	torrentId?: string
	slug?: string
	steps: Record<DetailsCrawlerSource, DetailsCrawlerStepResult>
	error?: string
	atUtc: string
}

export interface DetailsCrawlerStatus {
	state: 'idle' | 'running' | 'stopping' | 'stopped' | 'finished'
	startedAtUtc?: string
	finishedAtUtc?: string
	stopReason?: string
	total: number
	position: number
	current?: { folderName: string; rootName: string }
	counts: Record<DetailsCrawlerSource, Record<DetailsCrawlerStepResult, number>>
	// Newest first, capped.
	recent: DetailsCrawlerEntry[]
}

// Move queue: torrents moved to another folder by qBittorrent, one at a time, and checked when each one ends.
export interface MovePreviewTorrent {
	hash: string
	name: string
	sizeBytes: number
	fromSavePath: string
	toSavePath: string
}

// One line of the pasted list, already interpreted. A line with an error is never queued.
export interface MovePreviewRow {
	line: number
	raw: string
	source?: string
	destination?: string
	sizeBytes: number
	torrents: MovePreviewTorrent[]
	warnings: string[]
	error?: string
}

export type MoveItemState = 'pending' | 'moving' | 'verifying' | 'rechecking' | 'done' | 'failed'

export interface MoveQueueItem extends MovePreviewTorrent {
	id: string
	// Path typed by the user; every torrent found under it is one queue item.
	source: string
	destination: string
	recheck: boolean
	state: MoveItemState
	// Progress in qBittorrent before moving; the torrent must not end below it.
	progressBefore?: number
	copiedFiles?: number
	totalFiles?: number
	copiedBytes?: number
	recheckProgress?: number
	// What is going on right now that isn't a failure (e.g. qBittorrent stopped answering).
	note?: string
	warning?: string
	error?: string
	startedAtUtc?: string
	finishedAtUtc?: string
}

export interface MoveQueueStatus {
	state: 'idle' | 'running' | 'stopping' | 'paused'
	pauseReason?: string
	items: MoveQueueItem[]
}

export interface MoveListRequest {
	text?: string
	recheck?: boolean
}

export interface MoveEnqueueResult {
	queue: MoveQueueStatus
	rows: MovePreviewRow[]
	// The lines that were refused (with their "> destination" line), to be fixed and sent again.
	remainingText: string
}

export interface WatchTargetRow {
	target: WatchTarget
	// Full path: many roots have the same folder name on different disks.
	rootPath: string
	fingerprintCombos?: FingerprintComboBreakdown[]
	missingEpisodes?: MissingEpisodes[]
}

export interface WatchTargetQuery {
	page?: number
	pageSize?: number
	query?: string
	resolutionFilter?: string
	rootFilter?: string
}

export interface WatchTargetResponse {
	items: WatchTargetRow[]
	currentPage: number
	pageSize: number
	totalItems: number
	totalPages: number
	resolutionCounts: Record<string, number>
	resolutionOptions: string[]
	rootCounts: Record<string, number>
	rootOptions: string[]
}

export type WatchRootStatusFilter = 'all' | 'available' | 'missing'

export interface WatchRootQuery {
	page?: number
	pageSize?: number
	query?: string
	statusFilter?: WatchRootStatusFilter
}

export interface WatchRootResponse {
	items: WatchRootStatus[]
	currentPage: number
	pageSize: number
	totalItems: number
	totalPages: number
	// Roots that match the search, by status.
	statusCounts: Record<WatchRootStatusFilter, number>
	// All the configured roots, whatever the filters.
	totalRoots: number
	missingRoots: number
}

export type WatchTargetListResponse = ApiEnvelope<WatchTargetResponse>

export interface BlacklistQuery {
	page?: number
	pageSize?: number
	query?: string
	resolutionFilter?: string
}

export interface BlacklistResponse {
	items: BlacklistEntry[]
	currentPage: number
	pageSize: number
	totalItems: number
	totalPages: number
	resolutionCounts: Record<string, number>
	resolutionOptions: string[]
}

export type BlacklistListResponse = ApiEnvelope<BlacklistResponse>

export interface BlacklistAddRequest {
	series?: string
	resolution?: string
	torrentId?: string
	tags?: ReleaseTags
}

export interface BlacklistAddResult {
	key: string
	removedPending: number
	items: BlacklistEntry[]
}

export type BlacklistAddResponse = ApiEnvelope<BlacklistAddResult>

export type ListResponse<T> = ApiEnvelope<T>

export type ReportResponse = ApiEnvelope<DailyReport>

export interface FolderTitleVariations {
	fullMeta: string
	onlyRes: string
}

export type FolderTitleVariationKey = keyof FolderTitleVariations

export interface FolderOptionsData {
	fromTitle: FolderTitleVariations
	fromFilename: FolderTitleVariations
	// Folder names from each title of the release, for the groups releaseTitle.ts knows.
	fromRomaji?: FolderTitleVariations
	fromEnglish?: FolderTitleVariations
	watchRoots: WatchRootStatus[]
}

export type FolderOptionsResponse = ApiEnvelope<FolderOptionsData>

export interface ApiErrorBody {
	success: false
	error: string
	details?: unknown
}