import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { WatchRootQuery } from '@shared/api'

// End to end over the real config file and real folders: what the watched roots list shows as folders come and go.
test('watched roots are added, listed by page, flagged when their folder is gone, and removed', async (t) => {
	const base = await mkdtemp(path.join(os.tmpdir(), 'nyaadl-roots-e2e-'))
	// The app keeps its data under the current folder: must change before the services are loaded.
	const previousFolder = process.cwd()
	process.chdir(base)
	t.after(async () => {
		process.chdir(previousFolder)
		await rm(base, { recursive: true, force: true })
	})
	const { addWatchRoot, removeWatchRoot } = await import('./watchlistService')
	const state = await import('./runtimeStateService')
	const { buildWatchRootPage } = await import('./watchTargetService')
	await state.ensureInitialData()
	const list = async (query: WatchRootQuery) => {
		await state.refreshWatchRoots()
		await state.refreshWatchTargets()
		return buildWatchRootPage(state.watchRootStatusesState, state.watchTargetsState, query)
	}

	const seasons = Array.from({ length: 12 }, (_, index) => path.join(base, `Season ${index + 1}`))
	for (const season of seasons) {
		await mkdir(path.join(season, 'Foo [720p]'), { recursive: true })
		await addWatchRoot(season)
	}
	const last = await list({ page: Number.MAX_SAFE_INTEGER })
	assert.deepEqual(last.items.map((item) => [item.path, item.watchTargetsCount]), [[seasons[10], 1], [seasons[11], 1]])
	assert.deepEqual([last.currentPage, last.totalPages, last.totalRoots, last.missingRoots], [2, 2, 12, 0])

	await rm(seasons[3]!, { recursive: true })
	const missing = await list({ statusFilter: 'missing' })
	assert.deepEqual(missing.items.map((item) => [item.path, item.issue]), [[seasons[3], 'Folder does not exist']])

	await removeWatchRoot(seasons[3]!)
	const after = await list({ query: 'season 1' })
	assert.deepEqual(after.items.map((item) => item.path), [seasons[0], seasons[9], seasons[10], seasons[11]])
	assert.deepEqual([after.totalRoots, after.missingRoots], [11, 0])
})
