import path from 'node:path'
import { H3, getQuery, readBody } from 'h3'
import { toNodeHandler } from 'h3/node'
import { mkdir, readFile } from 'node:fs/promises'
import { advanceCheckpoint, determineScrapePages } from './services/checkpointService'
import { discoverLastDownloadedCheckpointStep, recordManualDecision, recordQbittorrentRecovery } from './services/bootstrapDiscoveryService'
import { badRequest, conflict, notFound, upstreamError } from './services/apiErrorService'
import { addWatchRoot, loadAliases, removeStandaloneTarget, removeWatchRoot, validateWatchRootPath } from './services/watchlistService'
import { downloadTorrentFile, findDownloadedTorrentFileById } from './services/downloaderService'
import { getQbittorrentRuntimeConfig, updateQbittorrentRuntimeConfig } from './services/qbittorrentService'
import { buildDailyReport } from './services/reportService'
import { EraiRawsAuthError, getEraiRawsStatus, getEraiSeries, saveEraiRawsSession } from './services/eraiRawsService'
import { resolveEraiSeriesSlug } from './services/eraiAnimeListService'
import { getMalDetails } from './services/malService'
import { getAnidbClientStatus, getAnidbDetails, saveAnidbClient } from './services/anidbService'
import { getNyaaDetail, listCachedNyaaDetailIds } from './services/nyaaDetailService'
import { findSeriesImage, isSafeSeriesKey, listSavedSeriesSources } from './storage/seriesStore'
// If nyaaScraperServiceStream fails, you can use the cheerio version below
// import { scrapeNyaaPage } from './services/nyaaScraperService'
import { scrapeNyaaPage } from './services/nyaaScraperServiceStream'
import { inspectAndClassifyTorrent, savePageSnapshot } from './services/nyaaTorrentService'
import { applyTorrentItemBackfill, backfillFromLocalSnapshots } from './services/decisionBackfillService'
import { parseTorrentMetainfo } from './services/torrentMetainfoService'
import { loadBlacklist, saveBlacklist, saveBootstrapDiscovery, saveDecisions, saveLastProcessed, savePending, saveQbittorrentSubmitted } from './services/stateService'
import { buildNormalizedKey, deriveSeriesBase, deriveFolderNameFromTitle, deriveFolderNamesByTitle } from './services/normalizeService'
import { buildSkippedDecisions, forgetDecisions, listDecisionTorrentIds, listPendingTorrentIds, resetTorrentToPending } from './services/stateService'
import { buildTorrentHistoryPage } from './services/torrentHistoryService'
import { buildBlacklistKey, buildBlacklistPage, parseBlacklistEntry, sanitizeBlacklistTags } from './services/blacklistService'
import { buildTorrentMatchResult, isTorrentBlacklisted } from './services/matchingService'
import { buildWatchTargetPage } from './services/watchTargetService'
import { attachQbittorrentTorrents, listWatchTargetFiles } from './services/watchTargetFilesService'
import { getDetailsCrawlerStatus, startDetailsCrawler, stopDetailsCrawler } from './services/detailsCrawlerService'
import { moveQueue } from './services/moveQueueService'
import { importFromQbittorrent, listImportCandidates, listImportFilters } from './services/qbittorrentImportService'
import {
	checkNewQbittorrentTorrents,
	fetchLiveQbittorrentTorrents,
	findIndexedTorrentByPath,
	getIndexStatus,
	getQbittorrentIndex,
	initQbittorrentIndex,
	rebuildQbittorrentIndex,
} from './services/qbittorrentIndexService'
import type { BlacklistAddRequest, MoveListRequest, QbittorrentImportCandidatesQuery, QbittorrentImportRequest, WatchTargetFilesResponse } from '@shared/api'
import type { ReleaseTags } from '@shared/releaseTitle'
import { countMatchingLocalFiles, analyzeFingerprintCombos } from './services/localLibraryService'
import {
	blacklistState,
	bootstrapDiscoveryState,
	decisionsState,
	ensureInitialData,
	lastProcessedState,
	pendingState,
	qbittorrentFailuresState,
	qbittorrentSubmittedState,
	refreshWatchRoots,
	refreshWatchTargets,
	setBootstrapDiscoveryState,
	setLastProcessedState,
	torrentsState,
	watchRootsState,
	watchRootStatusesState,
	watchTargetsState,
} from './services/runtimeStateService'
import {
	createDecisionRecord,
	finalizeSuccessfulTorrent,
	resolveTorrentTarget,
	sanitizeInternalNames,
	submitDownloadedTorrent,
} from './services/decisionWorkflowService'
import type { AppStatus, BlacklistEntry, DecisionRecord, LastProcessed, PendingItem, QbittorrentFailureItem, TorrentDetailsPayload, TorrentFilter,TorrentItem, WatchRootStatus, WatchTarget } from '@shared/types'

const serverPort = 8900


interface ScrapeRunBody {
	pages?: number[]
}

interface SeedWatchlistBody {
	targets?: WatchTarget[]
}

interface WatchRootBody {
	folderPath?: string
}

interface BootstrapDiscoverStepBody {
	page?: number
	itemIndex?: number
	cursorToken?: string
	qbForceResubmit?: boolean
	customQuery?: string
	wholePage?: boolean
}

interface QbittorrentConfigBody {
	baseUrl?: string
	username?: string
	password?: string
}

interface EraiRawsSessionBody {
	cookie?: string
	userAgent?: string
}

interface ApproveBody {
	rootPath?: string
	seriesFolder?: string
}

function rememberDownloadedTorrent(item: TorrentItem): void {
	if (torrentsState.some((torrent) => torrent.torrentId === item.torrentId)) {
		return
	}
	torrentsState.push(item)
}

function hydrateDownloadedTorrents(): void {
	torrentsState.splice(0, torrentsState.length)
	for (const decision of decisionsState) {
		if (decision.status === 'auto_downloaded' || decision.status === 'approved') {
			rememberDownloadedTorrent(decision.item)
		}
	}
}

function listFailedQbittorrentIds(): Set<string> {
	return new Set(qbittorrentFailuresState.map((item) => item.torrentId))
}

function buildWatchRootStatusesWithCounts(): WatchRootStatus[] {
	return watchRootStatusesState.map((status) => {
		const watchTargetsCount = watchTargetsState.filter((target) => target.folderPath.toLowerCase().startsWith(status.path.toLowerCase())).length
		return {
			...status,
			watchTargetsCount,
		}
	})
}

function buildStatus(): AppStatus {
	const plan = determineScrapePages(lastProcessedState)
	return {
		watchTargetsCount: watchTargetsState.length,
		pendingCount: pendingState.length,
		blockedCount: decisionsState.filter((item) => item.status === 'blocked').length,
		autoCount: decisionsState.filter((item) => item.status === 'auto_downloaded').length,
		alreadyDownloadedCount: decisionsState.filter((item) => item.status === 'already_downloaded').length,
		downloadedCount: torrentsState.length,
		qbittorrentFailureCount: qbittorrentFailuresState.length,
		nextPages: plan.pages,
		lastProcessed: lastProcessedState,
		watchRootStatuses: buildWatchRootStatusesWithCounts(),
	}
}

async function approvePendingItemByIndex(pendingIndex: number, approveBody?: ApproveBody): Promise<DecisionRecord> {
	const pendingItem = pendingState[pendingIndex]!
	const aliases = await loadAliases()
	const downloadedTorrent = await downloadTorrentFile(pendingItem.item)
	let resolvedInternalNames = sanitizeInternalNames(pendingItem.internalNames)
	if (resolvedInternalNames.length === 0) {
		const metainfo = await readFile(downloadedTorrent.filePath)
			.then((buffer) => parseTorrentMetainfo(buffer))
			.catch(() => undefined)
		if (metainfo) {
			resolvedInternalNames = sanitizeInternalNames(metainfo.videoNames.length > 0 ? metainfo.videoNames : [metainfo.name])
		}
	}
	if (resolvedInternalNames.length === 0) {
		const filenameCandidate = downloadedTorrent.filename
			.replace(new RegExp(`-${pendingItem.item.torrentId}\\.torrent$`, 'i'), '')
			.replace(/\.torrent$/i, '')
			.trim()
		resolvedInternalNames = sanitizeInternalNames([filenameCandidate])
	}
	let targetFolderPath: string
	const rootPath = approveBody?.rootPath?.trim()
	const seriesFolder = approveBody?.seriesFolder?.trim()
	if (rootPath && seriesFolder) {
		const normalizedRoot = path.resolve(rootPath)
		if (!watchRootsState.some((r) => path.resolve(r) === normalizedRoot)) {
			await addWatchRoot(rootPath)
			await refreshWatchRoots()
		}
		targetFolderPath = path.join(normalizedRoot, seriesFolder)
		await mkdir(targetFolderPath, { recursive: true }).catch(() => undefined)
		await refreshWatchTargets()
	} else {
		targetFolderPath = resolveTorrentTarget(pendingItem.item, resolvedInternalNames, aliases).folderPath
	}
	pendingState.splice(pendingIndex, 1)
	await savePending(pendingState)
	await submitDownloadedTorrent({
		item: pendingItem.item,
		torrentFilePath: downloadedTorrent.filePath,
		torrentFilename: downloadedTorrent.filename,
		targetFolderPath,
		decisionStatus: 'approved',
		decisionReason: `approved manually -> ${downloadedTorrent.filename}`,
		source: 'manual_approve',
		seriesKey: pendingItem.seriesKey ?? pendingItem.item.seriesBaseRaw,
		internalNames: resolvedInternalNames,
	})
	const decision = await finalizeSuccessfulTorrent({
		item: pendingItem.item,
		decisionStatus: 'approved',
		decisionReason: `approved manually -> ${downloadedTorrent.filename}`,
		seriesKey: pendingItem.seriesKey ?? pendingItem.item.seriesBaseRaw,
		internalNames: resolvedInternalNames,
	})
	decisionsState.push(decision)
	await savePending(pendingState)
	await saveDecisions(decisionsState)
	return decision
}

async function runScrapeForPage(page: number, bootstrapMode: LastProcessed['bootstrapMode']): Promise<{ auto: number; alreadyDownloaded: number; blocked: number; pending: number }> {
	const aliases = await loadAliases()
	const { html, items } = await scrapeNyaaPage(page)
	await savePageSnapshot(page, html, items)
	await applyTorrentItemBackfill(items)
	const processedTorrentIds = listDecisionTorrentIds(decisionsState)
	const pendingTorrentIds = listPendingTorrentIds(pendingState)
	const qbittorrentFailedIds = listFailedQbittorrentIds()

	let auto = 0
	let alreadyDownloaded = 0
	let blocked = 0
	let pending = 0

	for (const item of items) {
		if (processedTorrentIds.has(item.torrentId) || pendingTorrentIds.has(item.torrentId) || qbittorrentFailedIds.has(item.torrentId)) {
			continue
		}
		const classified = await inspectAndClassifyTorrent(item, aliases, watchTargetsState, blacklistState)
		if (classified.status === 'pending') {
			const decision = createDecisionRecord(classified, 'pending', classified.reason)
			decisionsState.push(decision)
			processedTorrentIds.add(item.torrentId)
			pendingState.push({
				torrentId: classified.torrentId,
				status: classified.status,
				reason: classified.reason,
				item: classified,
				seriesKey: classified.seriesKey,
				internalNames: classified.internalNames,
			})
			pendingTorrentIds.add(item.torrentId)
			pending++
		}
		if (classified.status === 'blocked') {
			const decision = createDecisionRecord(classified, 'blocked', classified.reason)
			decisionsState.push(decision)
			processedTorrentIds.add(item.torrentId)
			blocked++
		}
		if (classified.status === 'already_downloaded') {
			const decision = createDecisionRecord(classified, 'already_downloaded', classified.reason)
			decisionsState.push(decision)
			processedTorrentIds.add(item.torrentId)
			alreadyDownloaded++
		}
		if (classified.status === 'auto_downloaded') {
			const downloadedTorrent = await downloadTorrentFile(classified)
			const target = classified.matchedTarget ?? resolveTorrentTarget(classified, classified.internalNames ?? [], aliases)
			await submitDownloadedTorrent({
				item: classified,
				torrentFilePath: downloadedTorrent.filePath,
				torrentFilename: downloadedTorrent.filename,
				targetFolderPath: target.folderPath,
				decisionStatus: 'auto_downloaded',
				decisionReason: classified.reason,
				source: 'scrape',
				seriesKey: classified.matchedTarget?.seriesKey ?? classified.seriesKey,
				internalNames: classified.internalNames,
			})
			const decision = await finalizeSuccessfulTorrent({
				item: classified,
				decisionStatus: 'auto_downloaded',
				decisionReason: classified.reason,
				seriesKey: classified.matchedTarget?.seriesKey ?? classified.seriesKey,
				internalNames: classified.internalNames,
			})
			decisionsState.push(decision)
			processedTorrentIds.add(item.torrentId)
			auto++
		}
		setLastProcessedState({
			lastTorrentId: classified.torrentId,
			lastSeenPage: page,
			lastRunAt: new Date().toISOString(),
			bootstrapMode,
		})
	}

	await savePending(pendingState)
	await saveDecisions(decisionsState)
	if (lastProcessedState) {
		await saveLastProcessed(lastProcessedState)
	}

	return { auto, alreadyDownloaded, blocked, pending }
}

async function retryQbittorrentFailureById(torrentId: string): Promise<DecisionRecord> {
	const failure = qbittorrentFailuresState.find((item) => item.torrentId === torrentId)
	if (!failure) {
		throw notFound('Failed qBittorrent submission not found')
	}
	const { responseText } = await submitDownloadedTorrent({
		item: failure.item,
		torrentFilePath: failure.torrentFilePath,
		torrentFilename: failure.torrentFilename,
		targetFolderPath: failure.targetFolderPath,
		decisionStatus: failure.decisionStatus,
		decisionReason: failure.decisionReason,
		source: failure.source,
		seriesKey: failure.seriesKey,
		internalNames: failure.internalNames,
	})
	const decision = await finalizeSuccessfulTorrent({
		item: failure.item,
		decisionStatus: failure.decisionStatus,
		decisionReason: failure.decisionReason,
		seriesKey: failure.seriesKey,
		internalNames: failure.internalNames,
	})
	decisionsState.push(decision)
	await saveDecisions(decisionsState)
	await recordQbittorrentRecovery(decision, responseText)
	return decision
}

async function suppressQbittorrentFailureById(torrentId: string): Promise<DecisionRecord> {
	const failure = qbittorrentFailuresState.find((item) => item.torrentId === torrentId)
	if (!failure) {
		throw notFound('Failed qBittorrent submission not found')
	}
	qbittorrentSubmittedState.add(torrentId)
	await saveQbittorrentSubmitted(qbittorrentSubmittedState)
	const decision = await finalizeSuccessfulTorrent({
		item: failure.item,
		decisionStatus: failure.decisionStatus,
		decisionReason: `${failure.decisionReason} (qBittorrent submission suppressed by user)`,
		seriesKey: failure.seriesKey,
		internalNames: failure.internalNames,
	})
	decisionsState.push(decision)
	await saveDecisions(decisionsState)
	await recordQbittorrentRecovery(decision)
	return decision
}

async function main(): Promise<void> {
	await ensureInitialData()
	await backfillFromLocalSnapshots()
	await refreshWatchRoots()
	await refreshWatchTargets()
	hydrateDownloadedTorrents()
	await initQbittorrentIndex()
	await moveQueue.load()
	// Picks up torrents added to qBittorrent while the app was closed (one sorted page, a few seconds, in the background).
	void checkNewQbittorrentTorrents().catch(() => undefined)

	const app = new H3({
		onError(error, event) {
			console.error('Unhandled h3 error', error)
			if (event) {
				event.res.headers.set('content-type', 'application/json; charset=utf-8')
			}
		},
	})

	app.get('/api/status', async () => {
		await refreshWatchRoots()
		return {
			success: true,
			data: {
				status: buildStatus(),
				queue: pendingState,
				qbittorrentConfig: getQbittorrentRuntimeConfig(),
				qbittorrentFailures: qbittorrentFailuresState,
				eraiRaws: await getEraiRawsStatus(),
				anidb: await getAnidbClientStatus(),
			},
		}
	})

	app.post('/api/erai-raws/session', async (event) => {
		const body = await readBody<EraiRawsSessionBody>(event).catch(() => undefined)
		if (!body?.cookie?.trim()) {
			throw badRequest('Missing erai-raws cookie')
		}
		return { success: true, data: await saveEraiRawsSession({ cookie: body.cookie, userAgent: body.userAgent ?? '' }) }
	})

	app.post('/api/anidb/client', async (event) => {
		const body = await readBody<{ client?: string; clientver?: string }>(event).catch(() => undefined)
		try {
			return { success: true, data: await saveAnidbClient(body ?? {}) }
		} catch (error) {
			throw upstreamError(error, 400)
		}
	})

	// Torrent/series details: never fetched up front, only when the details modal (or one of its tabs) is opened.
	app.get('/api/details/cached', async () => ({ success: true, data: await listCachedNyaaDetailIds() }))

	app.get('/api/torrents/:id/details', async (event) => {
		const torrentId = event.context.params?.id ?? ''
		if (!/^\d+$/.test(torrentId)) {
			throw badRequest('Invalid torrent id')
		}
		try {
			const nyaa = await getNyaaDetail(torrentId, {
				refresh: getQuery(event).refresh === '1',
				processedAtUtc: decisionsState.find((decision) => decision.torrentId === torrentId)?.createdAtUtc,
			})
			// The series page from the "Information" link, or by title in erai-raws' Anime List (older releases link
			// only to the home page). A failed list lookup (e.g. no erai session) just leaves the series tabs off.
			const seriesSlug = await resolveEraiSeriesSlug(nyaa).catch(() => undefined)
			const savedSources = seriesSlug ? await listSavedSeriesSources(seriesSlug, ['erai', 'mal', 'anidb'] as const) : undefined
			return { success: true, data: { nyaa, seriesSlug, savedSources } satisfies TorrentDetailsPayload }
		} catch (error) {
			throw upstreamError(error)
		}
	})

	app.get('/api/series/:slug/images/:site', async (event) => {
		const { slug, site } = event.context.params ?? {}
		if (!isSafeSeriesKey(slug) || !isSafeSeriesKey(site)) {
			throw badRequest('Invalid series image')
		}
		const image = await findSeriesImage(slug, site)
		if (!image) {
			throw notFound('Image not saved')
		}
		return new Response(await readFile(image.filePath), { headers: { 'content-type': image.contentType } })
	})

	app.get('/api/series/:slug/:source', async (event) => {
		const { slug, source } = event.context.params ?? {}
		if (!isSafeSeriesKey(slug)) {
			throw badRequest('Invalid series slug')
		}
		const refresh = getQuery(event).refresh === '1'
		try {
			const data = source === 'erai' ? await getEraiSeries(slug, refresh)
				: source === 'mal' ? await getMalDetails(slug, refresh)
					: source === 'anidb' ? await getAnidbDetails(slug, refresh)
						: undefined
			if (data === undefined) {
				throw badRequest(`Unknown source: ${source}`)
			}
			return { success: true, data: { data, reason: data ? undefined : `The erai-raws page has no ${source === 'mal' ? 'MyAnimeList' : 'AniDB'} link` } }
		} catch (error) {
			if (error instanceof Error && 'statusCode' in error) {
				throw error
			}
			throw upstreamError(error, error instanceof EraiRawsAuthError ? 401 : 502)
		}
	})

	app.post('/api/qbittorrent/config', async (event) => {
		const body = await readBody<QbittorrentConfigBody>(event).catch(() => undefined)
		const config = updateQbittorrentRuntimeConfig({
			baseUrl: body?.baseUrl,
			username: body?.username,
			password: body?.password,
		})
		return { success: true, data: config }
	})

	app.post('/api/qbittorrent/failures/:id/retry', async (event) => {
		const torrentId = event.context.params?.id
		if (!torrentId) {
			throw badRequest('Missing torrent id')
		}
		const decision = await retryQbittorrentFailureById(torrentId)
		return { success: true, data: { decision, status: buildStatus(), qbittorrentFailures: qbittorrentFailuresState } }
	})

	app.post('/api/qbittorrent/failures/:id/suppress', async (event) => {
		const torrentId = event.context.params?.id
		if (!torrentId) {
			throw badRequest('Missing torrent id')
		}
		const decision = await suppressQbittorrentFailureById(torrentId)
		return { success: true, data: { decision, status: buildStatus(), qbittorrentFailures: qbittorrentFailuresState } }
	})

	app.post('/api/watchlist/folders/refresh', async () => {
		await refreshWatchRoots()
		await refreshWatchTargets()
		return { success: true, data: { watchRoots: watchRootsState, watchRootStatuses: watchRootStatusesState, status: buildStatus() } }
	})

	app.get('/api/watchlist/folders', () => ({ success: true, data: watchRootsState }))

	app.post('/api/watchlist/folders', async (event) => {
		const body = await readBody<WatchRootBody>(event).catch(() => undefined)
		const folderPath = body?.folderPath?.trim()
		if (!folderPath) {
			throw badRequest('Missing folder path')
		}
		let normalizedRoot: string
		try {
			normalizedRoot = await validateWatchRootPath(folderPath)
		} catch (error) {
			throw badRequest(error instanceof Error ? error.message : 'Invalid folder path')
		}
		const roots = await addWatchRoot(normalizedRoot)
		await refreshWatchRoots()
		const targets = await refreshWatchTargets()
		return { success: true, data: { watchRoots: roots, watchRootStatuses: watchRootStatusesState, watchTargets: targets, status: buildStatus() } }
	})

	app.delete('/api/watchlist/folders', async (event) => {
		const body = await readBody<WatchRootBody>(event).catch(() => undefined)
		const folderPath = body?.folderPath?.trim()
		if (!folderPath) {
			throw badRequest('Missing folder path')
		}
		const roots = await removeWatchRoot(folderPath)
		await refreshWatchRoots()
		const targets = await refreshWatchTargets()
		return { success: true, data: { watchRoots: roots, watchRootStatuses: watchRootStatusesState, watchTargets: targets, status: buildStatus() } }
	})

	app.post('/api/scrape/run', async (event) => {
		const body = await readBody<ScrapeRunBody>(event).catch(() => undefined)
		const plan = determineScrapePages(lastProcessedState, body?.pages)
		const summaries: Array<{ page: number; auto: number; alreadyDownloaded: number; blocked: number; pending: number }> = []
		for (const page of plan.pages) {
			const summary = await runScrapeForPage(page, plan.bootstrapMode)
			summaries.push({ page, ...summary })
		}
		return { success: true, data: { summaries, status: buildStatus() } }
	})

	app.post('/api/bootstrap/discover-last-downloaded', async (event) => {
		const body = await readBody<BootstrapDiscoverStepBody>(event).catch(() => undefined)
		const result = await discoverLastDownloadedCheckpointStep(body)
		return { success: true, data: { result, status: buildStatus() } }
	})

	app.get('/api/bootstrap/discover-last-downloaded', async () => ({ success: true, data: { result: bootstrapDiscoveryState } }))

	app.post('/api/bootstrap/discovery/clear', async () => {
		setBootstrapDiscoveryState(undefined)
		await saveBootstrapDiscovery(undefined)
		return { success: true, data: { status: buildStatus() } }
	})

	app.get('/api/watchlist', () => ({ success: true, data: watchTargetsState }))
	app.get('/api/pending', () => ({ success: true, data: pendingState }))
	app.post('/api/watchlist/target-files', async (event) => {
		const body = await readBody<{ folderPath?: string; comboKey?: string }>(event).catch(() => undefined)
		// Only folders of known watch targets are listed, never an arbitrary path from the request.
		const target = watchTargetsState.find((entry) => entry.folderPath === body?.folderPath)
		if (!target) {
			throw notFound('Watch target not found')
		}
		const files = await listWatchTargetFiles(target, decisionsState, body?.comboKey)
		const qbittorrentError = await attachQbittorrentTorrents(files, target.folderPath, {
			findByPath: (filePath) => findIndexedTorrentByPath(getQbittorrentIndex(), filePath),
			checkNewTorrents: () => checkNewQbittorrentTorrents(),
			fetchLive: fetchLiveQbittorrentTorrents,
		})
		const data: WatchTargetFilesResponse = { files, qbittorrentIndex: getIndexStatus(getQbittorrentIndex()), qbittorrentError }
		return { success: true, data }
	})
	// Details downloader: started and stopped by hand; the report is polled while it runs.
	app.get('/api/details-crawler', () => ({ success: true, data: getDetailsCrawlerStatus() }))
	app.post('/api/details-crawler/start', async () => ({ success: true, data: await startDetailsCrawler() }))
	app.post('/api/details-crawler/stop', () => ({ success: true, data: stopDetailsCrawler() }))
	// Manual only: downloads qBittorrent's whole torrent list and replaces the local index.
	app.post('/api/qbittorrent/index/rebuild', async () => {
		try {
			return { success: true, data: await rebuildQbittorrentIndex() }
		} catch (error) {
			throw upstreamError(error)
		}
	})
	// Import from qBittorrent: watch the folders of torrents added outside nyaadl.
	app.get('/api/qbittorrent/import/filters', async () => {
		try {
			return { success: true, data: await listImportFilters() }
		} catch (error) {
			throw upstreamError(error)
		}
	})
	app.post('/api/qbittorrent/import/candidates', async (event) => {
		const body = await readBody<QbittorrentImportCandidatesQuery>(event).catch(() => undefined)
		try {
			return { success: true, data: await listImportCandidates(body ?? {}) }
		} catch (error) {
			throw upstreamError(error)
		}
	})
	app.post('/api/qbittorrent/import', async (event) => {
		const body = await readBody<Partial<QbittorrentImportRequest>>(event).catch(() => undefined)
		const isPathList = (value: unknown): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === 'string')
		const roots = body?.roots ?? []
		const folders = body?.folders ?? []
		if (!isPathList(roots) || !isPathList(folders) || roots.length + folders.length === 0) {
			throw badRequest('Missing the roots or folders to import')
		}
		try {
			return { success: true, data: await importFromQbittorrent({ category: body?.category, tag: body?.tag, roots, folders }) }
		} catch (error) {
			throw upstreamError(error)
		}
	})
	app.get('/api/moves', () => ({ success: true, data: moveQueue.status }))
	app.post('/api/moves/preview', async (event) => {
		const body = await readBody<MoveListRequest>(event)
		if (typeof body?.text !== 'string' || !body.text.trim()) {
			throw badRequest('Missing the list of paths')
		}
		return { success: true, data: await moveQueue.preview(body.text) }
	})
	app.post('/api/moves', async (event) => {
		const body = await readBody<MoveListRequest>(event)
		if (typeof body?.text !== 'string' || !body.text.trim()) {
			throw badRequest('Missing the list of paths')
		}
		return { success: true, data: await moveQueue.enqueue(body.text, body.recheck === true) }
	})
	app.post('/api/moves/start', () => ({ success: true, data: moveQueue.start() }))
	app.post('/api/moves/stop', () => ({ success: true, data: moveQueue.stop() }))
	app.post('/api/moves/clear-finished', async () => ({ success: true, data: await moveQueue.clearFinished() }))
	app.post('/api/moves/:id/retry', async (event) => {
		if (!await moveQueue.retry(event.context.params?.id ?? '')) {
			throw notFound('No failed transfer with this id')
		}
		return { success: true, data: moveQueue.status }
	})
	app.delete('/api/moves/:id', async (event) => {
		if (!await moveQueue.remove(event.context.params?.id ?? '')) {
			throw conflict('Transfer not found, or already in progress')
		}
		return { success: true, data: moveQueue.status }
	})
	app.post('/api/watchlist/targets', async (event) => {
		const body = await readBody<{
			page?: number
			pageSize?: number
			query?: string
			resolutionFilter?: string
			rootFilter?: string
		}>(event).catch(() => undefined)
		const page = buildWatchTargetPage(watchTargetsState, watchRootsState, {
			page: body?.page,
			pageSize: body?.pageSize,
			query: body?.query,
			resolutionFilter: body?.resolutionFilter,
			rootFilter: body?.rootFilter,
		})
		page.items = await Promise.all(
			page.items.map(async (row) => ({
				...row,
				matchingFilesCount: await countMatchingLocalFiles(row.target),
				fingerprintCombos: await analyzeFingerprintCombos(row.target),
			})),
		)
		return { success: true, data: page }
	})
	// Only for folders watched on their own; the others stop being watched with their root.
	app.delete('/api/watchlist/targets', async (event) => {
		const body = await readBody<WatchRootBody>(event).catch(() => undefined)
		const folderPath = body?.folderPath?.trim()
		if (!folderPath) {
			throw badRequest('Missing folder path')
		}
		if (!await removeStandaloneTarget(folderPath)) {
			throw notFound('This folder is not watched on its own')
		}
		await refreshWatchTargets()
		return { success: true, data: { status: buildStatus() } }
	})
	app.post('/api/torrents/history', async (event) => {
		const body = await readBody<{
			page?: number
			pageSize?: number
			filter?: TorrentFilter
			fromDate?: string
			toDate?: string
			titleQuery?: string
			excludeTitleQuery?: string
			resolutionFilter?: string
		}>(event).catch(() => undefined)
		const page = buildTorrentHistoryPage(decisionsState, {
			page: body?.page,
			pageSize: body?.pageSize,
			filter: body?.filter,
			fromDate: body?.fromDate,
			toDate: body?.toDate,
			titleQuery: body?.titleQuery,
			excludeTitleQuery: body?.excludeTitleQuery,
			resolutionFilter: body?.resolutionFilter,
		})
		return { success: true, data: page }
	})
	app.post('/api/torrents/:id/reset-pending', async (event) => {
		const torrentId = event.context.params?.id
		if (!torrentId) {
			throw badRequest('Missing torrent id')
		}
		const result = resetTorrentToPending(decisionsState, pendingState, torrentId)
		if (!result) {
			throw notFound('No decision history for torrent id')
		}
		forgetDecisions(result.removed)
		hydrateDownloadedTorrents()
		await savePending(pendingState)
		await saveDecisions(decisionsState)
		return { success: true, data: result.decision }
	})
	app.get('/api/blacklist', async (event) => {
		const persistedItems = await loadBlacklist()
		blacklistState.splice(0, blacklistState.length, ...persistedItems)
		const query = getQuery(event)
		const page = buildBlacklistPage(blacklistState, {
			page: typeof query.page === 'string' ? Number(query.page) : undefined,
			pageSize: typeof query.pageSize === 'string' ? Number(query.pageSize) : undefined,
			query: typeof query.query === 'string' ? query.query : undefined,
			resolutionFilter: typeof query.resolutionFilter === 'string' ? query.resolutionFilter : undefined,
		})
		return { success: true, data: page }
	})

	app.post('/api/blacklist', async (event) => {
		const body = await readBody<BlacklistAddRequest>(event).catch(() => undefined)
		const aliases = await loadAliases()

		let series: string | undefined
		let resolution: string | undefined
		if (body?.torrentId) {
			const decision = decisionsState.findLast((entry) => entry.torrentId === body.torrentId)
			if (!decision) {
				throw notFound('No decision history for torrent id')
			}
			// Same series key the classification computes for this title.
			const match = buildTorrentMatchResult({ title: decision.item.title, videoNames: [] }, aliases)
			series = match.seriesKey
			resolution = match.resolution
		} else {
			series = body?.series?.trim() && deriveSeriesBase(body.series)
			resolution = body?.resolution
		}
		resolution = resolution?.trim()
		if (!series || !resolution) {
			throw badRequest('Missing series or resolution')
		}

		const blacklistKey = buildBlacklistKey(series, resolution, sanitizeBlacklistTags(body?.tags))
		if (!blacklistState.includes(blacklistKey)) {
			blacklistState.push(blacklistKey)
		}

		// Retroactive sweep (R3): pending items the new entry blocks are dropped from the
		// queue and recorded as blocked. Already-downloaded/approved records are left as-is.
		let removedPending = 0
		for (let index = pendingState.length - 1; index >= 0; index -= 1) {
			const pendingItem = pendingState[index]!
			const pendingMatch = buildTorrentMatchResult({ title: pendingItem.item.title, videoNames: pendingItem.internalNames ?? [] }, aliases)
			if (!isTorrentBlacklisted(pendingMatch, [blacklistKey])) {
				continue
			}
			pendingState.splice(index, 1)
			decisionsState.push({
				torrentId: pendingItem.torrentId,
				status: 'blocked',
				reason: 'series+resolution blacklisted by user',
				createdAtUtc: new Date().toISOString(),
				item: pendingItem.item,
			})
			removedPending += 1
		}

		await saveBlacklist(blacklistState)
		if (removedPending > 0) {
			await savePending(pendingState)
			await saveDecisions(decisionsState)
		}
		return { success: true, data: { key: blacklistKey, removedPending, items: blacklistState.map(parseBlacklistEntry) } }
	})

	app.delete('/api/blacklist', async (event) => {
		const body = await readBody<{ key?: string }>(event).catch(() => undefined)
		const key = body?.key?.trim()
		if (!key) {
			throw badRequest('Missing blacklist key')
		}

		const index = blacklistState.findIndex((item) => item === key)
		if (index < 0) {
			throw notFound('Blacklist item not found')
		}

		blacklistState.splice(index, 1)
		await saveBlacklist(blacklistState)
		return { success: true, data: { removed: key, items: blacklistState.map(parseBlacklistEntry) } }
	})

	app.get('/api/pending/:id/folder-options', async (event) => {
		const torrentId = event.context.params?.id
		if (!torrentId) {
			throw badRequest('Missing torrent id')
		}
		const pendingItem = pendingState.find((item) => item.torrentId === torrentId)
		if (!pendingItem) {
			throw notFound('Pending item not found')
		}
		const fromTitle = deriveFolderNameFromTitle(pendingItem.item.title)
		let resolvedInternalNames = sanitizeInternalNames(pendingItem.internalNames)
		if (resolvedInternalNames.length === 0) {
			const existing = await findDownloadedTorrentFileById(torrentId)
			const filePath = existing?.filePath
			if (filePath) {
				const metainfo = await readFile(filePath).then((buf) => parseTorrentMetainfo(buf)).catch(() => undefined)
				if (metainfo) {
					resolvedInternalNames = sanitizeInternalNames(metainfo.videoNames.length > 0 ? metainfo.videoNames : [metainfo.name])
				}
			}
		}
		if (resolvedInternalNames.length === 0) {
			const downloaded = await downloadTorrentFile(pendingItem.item).catch(() => undefined)
			if (downloaded) {
				const metainfo = await readFile(downloaded.filePath).then((buf) => parseTorrentMetainfo(buf)).catch(() => undefined)
				if (metainfo) {
					resolvedInternalNames = sanitizeInternalNames(metainfo.videoNames.length > 0 ? metainfo.videoNames : [metainfo.name])
				}
			}
		}
		const firstInternalName = resolvedInternalNames[0]
		const fromFilename = firstInternalName ? deriveFolderNameFromTitle(firstInternalName) : fromTitle
		const byTitle = deriveFolderNamesByTitle(pendingItem.item.title)
		return {
			success: true,
			data: {
				fromTitle,
				fromFilename,
				fromRomaji: byTitle.romaji,
				fromEnglish: byTitle.english,
				watchRoots: watchRootStatusesState,
			},
		}
	})

	app.post('/api/pending/:id/approve', async (event) => {
		const torrentId = event.context.params?.id
		if (!torrentId) {
			throw badRequest('Missing torrent id')
		}
		const pendingIndex = pendingState.findIndex((item) => item.torrentId === torrentId)
		if (pendingIndex < 0) {
			throw notFound('Pending item not found')
		}
		const body = await readBody<ApproveBody>(event).catch(() => ({})) as ApproveBody
		const decision = await approvePendingItemByIndex(pendingIndex, body)
		await recordManualDecision([torrentId], decision.status)
		return { success: true, data: decision }
	})

	app.post('/api/pending/skip-all', async () => {
		const skipped = buildSkippedDecisions(pendingState.splice(0))
		decisionsState.push(...skipped)
		await savePending(pendingState)
		await saveDecisions(decisionsState)
		await recordManualDecision(skipped.map((decision) => decision.torrentId), 'skipped')
		return { success: true, data: { skipped, count: skipped.length, status: buildStatus() } }
	})

	app.post('/api/pending/:id/blacklist', async (event) => {
		const torrentId = event.context.params?.id
		if (!torrentId) {
			throw badRequest('Missing torrent id')
		}
		const pendingIndex = pendingState.findIndex((item) => item.torrentId === torrentId)
		if (pendingIndex < 0) {
			throw notFound('Pending item not found')
		}
		const pendingItem = pendingState[pendingIndex]!
		const body = await readBody<{ tags?: ReleaseTags }>(event).catch(() => undefined)
		const match = buildTorrentMatchResult({ title: pendingItem.item.title, videoNames: [] }, await loadAliases())
		const blacklistKey = buildBlacklistKey(match.seriesKey, match.resolution, sanitizeBlacklistTags(body?.tags))
		if (!blacklistState.includes(blacklistKey)) {
			blacklistState.push(blacklistKey)
		}
		pendingState.splice(pendingIndex, 1)
		const decision: DecisionRecord = {
			torrentId,
			status: 'blocked',
			reason: 'series+resolution blacklisted by user',
			createdAtUtc: new Date().toISOString(),
			item: pendingItem.item,
		}
		decisionsState.push(decision)
		await saveBlacklist(blacklistState)
		await savePending(pendingState)
		await saveDecisions(decisionsState)
		await recordManualDecision([torrentId], 'blocked')
		return { success: true, data: decision }
	})

	app.post('/api/pending/:id/skip', async (event) => {
		const torrentId = event.context.params?.id
		if (!torrentId) {
			throw badRequest('Missing torrent id')
		}
		const pendingItem = pendingState.find((item) => item.torrentId === torrentId)
		if (pendingItem) {
			const index = pendingState.findIndex((item) => item.torrentId === torrentId)
			pendingState.splice(index, 1)
			const decision: DecisionRecord = {
				torrentId,
				status: 'skipped',
				reason: 'skipped by user',
				createdAtUtc: new Date().toISOString(),
				item: pendingItem.item,
			}
			decisionsState.push(decision)
			await savePending(pendingState)
			await saveDecisions(decisionsState)
			await recordManualDecision([torrentId], 'skipped')
			return { success: true, data: decision }
		}
		return { success: true, data: null }
	})

	app.post('/api/bootstrap/next-page', async (event) => {
		const body = await readBody<{ next?: boolean }>(event).catch(() => ({ next: false }))
		const shouldAdvance = Boolean(body?.next)
		if (shouldAdvance) {
			const nextPage = Math.max(1, (lastProcessedState?.lastSeenPage ?? 1) - 1)
			setLastProcessedState(advanceCheckpoint(lastProcessedState, lastProcessedState?.lastTorrentId ?? 'bootstrap', nextPage, lastProcessedState?.bootstrapMode ?? 'assisted'))
			if (lastProcessedState) {
				await saveLastProcessed(lastProcessedState)
			}
			return { success: true, data: { next: true, page: nextPage, checkpoint: lastProcessedState } }
		}
		return { success: true, data: { next: false, checkpoint: lastProcessedState ?? null } }
	})

	app.post('/api/watchlist/seed', async (event) => {
		const body = await readBody<SeedWatchlistBody>(event).catch(() => undefined)
		const targets = body?.targets
		if (Array.isArray(targets)) {
			watchTargetsState.splice(0, watchTargetsState.length, ...targets)
		}
		return { success: true, data: watchTargetsState }
	})

	app.get('/api/reports/:date', (event) => {
		const date = event.context.params?.date ?? new Date().toISOString().slice(0, 10)
		const report = buildDailyReport(date, decisionsState)
		return { success: true, data: report }
	})

	app.get('/api/health', () => ({ success: true, data: { ok: true } }))

	const listener = toNodeHandler(app)
	const { createServer } = await import('node:http')
	createServer(listener).listen(serverPort, () => {
		console.log(`NYAADL backend listening on http://127.0.0.1:${serverPort}`)
	})
}

void main().catch((error) => {
	console.error(error)
	process.exitCode = 1
})
