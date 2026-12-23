import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import type { WatchTarget } from '@shared/types'
import { buildWatchRootPage, buildWatchTargetPage, countTargetsByRoot, getRootMatch } from './watchTargetService.js'

function target(overrides: Partial<WatchTarget> & Pick<WatchTarget, 'folderName' | 'folderPath' | 'seriesKey' | 'resolution' | 'normalizedKey'>): WatchTarget {
	return {
		folderName: overrides.folderName,
		folderPath: overrides.folderPath,
		seriesKey: overrides.seriesKey,
		resolution: overrides.resolution,
		normalizedKey: overrides.normalizedKey,
		matchCandidates: overrides.matchCandidates ?? [],
	}
}

test('buildWatchTargetPage filters, counts, and paginates watch targets in the backend', () => {
	const page = buildWatchTargetPage([
		target({ folderName: 'Alpha', folderPath: 'Q:/Alpha', seriesKey: 'alpha', resolution: '1080p', normalizedKey: 'alpha::1080p' }),
		target({ folderName: 'Beta', folderPath: 'Q:/Beta', seriesKey: 'beta', resolution: '720p', normalizedKey: 'beta::720p' }),
		target({ folderName: 'Gamma', folderPath: 'Q:/Gamma', seriesKey: 'gamma', resolution: '1080p', normalizedKey: 'gamma::1080p' }),
	], ['Q:/'], {
		page: 1,
		pageSize: 1,
		query: 'a',
		resolutionFilter: '1080p',
	})

	assert.equal(page.totalItems, 2)
	assert.equal(page.totalPages, 2)
	assert.deepEqual(page.resolutionCounts, {
		'1080p': 2,
		'720p': 1,
	})
	assert.deepEqual(page.resolutionOptions, ['all', '1080p', '720p'])
	assert.equal(page.items.length, 1)
	assert.equal(page.items[0]?.target.folderName, 'Alpha')
	assert.equal(page.items[0]?.rootPath, 'Q:/')
})

test('buildWatchTargetPage gives the parent folder as the root of a standalone target', () => {
	const page = buildWatchTargetPage([
		{ ...target({ folderName: 'Foo', folderPath: path.resolve('/Season/Foo'), seriesKey: 'foo', resolution: '720p', normalizedKey: 'foo::720p' }), standalone: true },
		{ ...target({ folderName: 'Bar', folderPath: path.resolve('/Bar'), seriesKey: 'bar', resolution: '720p', normalizedKey: 'bar::720p' }), standalone: true },
	], [])
	assert.deepEqual(page.items.map((row) => row.rootPath), [path.resolve('/Season'), path.resolve('/')])
})

test('getRootMatch finds the deepest root and does not mistake a sibling with the same prefix for it', () => {
	const season = path.resolve('/2022.3 Verao')
	const drive = path.resolve('/')
	assert.equal(getRootMatch(path.join(season, 'Foo', 'Extras'), [drive, season]), season)
	assert.equal(getRootMatch(path.join(season.toUpperCase(), 'Foo'), [season]), season)
	assert.equal(getRootMatch(path.resolve('/2022.3 Verao 2/Foo'), [season]), undefined)
	assert.equal(getRootMatch(path.resolve('/2022.3 Verao 2/Foo'), [season, drive]), drive)
})

test('countTargetsByRoot counts the targets directly under each root', () => {
	const season = path.resolve('/Season')
	const nested = path.join(season, 'Nested')
	const at = (folderPath: string) => target({ folderName: path.basename(folderPath), folderPath, seriesKey: 'x', resolution: '720p', normalizedKey: 'x::720p' })
	const counts = countTargetsByRoot([
		at(path.join(season, 'Foo')),
		at(nested),
		at(path.join(nested, 'Bar')),
		at(path.resolve('/Season 2/Baz')),
		at(path.resolve('/Alone/Qux')),
	], [season, nested, path.resolve('/Empty')])
	assert.deepEqual([...counts.values()], [2, 1, 0])
})

test('buildWatchRootPage filters by path and status, counts and paginates', () => {
	const root = (name: string, exists = true, isDirectory = exists) => ({ path: path.resolve(`/${name}`), exists, isDirectory, watchTargetsCount: 0 })
	const statuses = [root('2022.1 Inverno'), root('2022.2 Primavera'), root('2022.3 Verao', false), root('2023.1 Inverno'), root('2023.2 Primavera', true, false)]
	const targets = [target({ folderName: 'Foo', folderPath: path.resolve('/2023.1 Inverno/Foo'), seriesKey: 'foo', resolution: '720p', normalizedKey: 'foo::720p' })]
	const names = (page: ReturnType<typeof buildWatchRootPage>) => page.items.map((item) => path.basename(item.path))

	const second = buildWatchRootPage(statuses, targets, { page: 2, pageSize: 3 })
	assert.deepEqual(names(second), ['2023.1 Inverno', '2023.2 Primavera'])
	assert.equal(second.items[0]?.watchTargetsCount, 1)
	assert.deepEqual([second.currentPage, second.totalPages, second.totalItems], [2, 2, 5])
	// A page past the end answers with the last one.
	assert.equal(buildWatchRootPage(statuses, targets, { page: Number.MAX_SAFE_INTEGER, pageSize: 3 }).currentPage, 2)

	const search = buildWatchRootPage(statuses, targets, { query: ' PRIMAVERA ', statusFilter: 'available' })
	assert.deepEqual(names(search), ['2022.2 Primavera'])
	assert.deepEqual(search.statusCounts, { all: 2, available: 1, missing: 1 })
	assert.deepEqual([search.totalRoots, search.missingRoots], [5, 2])

	assert.deepEqual(names(buildWatchRootPage(statuses, targets, { statusFilter: 'missing' })), ['2022.3 Verao', '2023.2 Primavera'])
	const none = buildWatchRootPage(statuses, targets, { query: 'nothing' })
	assert.deepEqual([none.items.length, none.currentPage, none.totalPages, none.totalRoots], [0, 1, 1, 5])
})

test('buildWatchTargetPage tells apart roots with the same name in different places', () => {
	const roots = [path.resolve('/disk1/2022.3 Verao'), path.resolve('/disk2/2022.3 Verao')]
	const targets = roots.map((root, index) => target({ folderName: `Foo ${index}`, folderPath: path.join(root, `Foo ${index}`), seriesKey: 'foo', resolution: '720p', normalizedKey: 'foo::720p' }))
	const all = buildWatchTargetPage(targets, roots)
	assert.deepEqual(all.rootOptions, ['all', ...roots])
	assert.deepEqual(all.rootCounts, { [roots[0]!]: 1, [roots[1]!]: 1 })
	assert.deepEqual(buildWatchTargetPage(targets, roots, { rootFilter: roots[1] }).items.map((row) => row.target.folderName), ['Foo 1'])
	assert.deepEqual(buildWatchTargetPage(targets, roots, { query: 'disk1' }).items.map((row) => row.target.folderName), ['Foo 0'])
})
