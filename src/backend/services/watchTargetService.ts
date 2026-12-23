import path from 'node:path'
import type { WatchTarget } from '@shared/types'
import type { WatchTargetQuery, WatchTargetResponse as WatchTargetPage, WatchTargetRow } from '@shared/api'

function normalizeQuery(value: string | undefined): string {
	return value?.trim().toLowerCase() ?? ''
}

// Finds the deepest root that is the folder or contains it, by walking up its parents: with hundreds of roots
// and thousands of targets, comparing each one with every root takes half a second.
export function createRootMatcher(roots: string[]): (folderPath: string) => string | undefined {
	const byKey = new Map(roots.map((root) => [root.toLowerCase(), root]))
	return (folderPath) => {
		for (let current = folderPath; ; current = path.dirname(current)) {
			const root = byKey.get(current.toLowerCase())
			if (root !== undefined || path.dirname(current) === current) {
				return root
			}
		}
	}
}

export function getRootMatch(folderPath: string, roots: string[]): string | undefined {
	return createRootMatcher(roots)(folderPath)
}

// Watch targets directly under each root (a target that is itself a root counts for its parent).
export function countTargetsByRoot(targets: WatchTarget[], roots: string[]): Map<string, number> {
	const findRoot = createRootMatcher(roots)
	const counts = new Map(roots.map((root) => [root, 0]))
	for (const target of targets) {
		const root = findRoot(path.dirname(target.folderPath))
		if (root !== undefined) {
			counts.set(root, counts.get(root)! + 1)
		}
	}
	return counts
}

function toRow(target: WatchTarget, findRoot: (folderPath: string) => string | undefined): WatchTargetRow {
	const rootPath = findRoot(target.folderPath)
	if (!rootPath && target.standalone) {
		const parentPath = path.dirname(target.folderPath)
		return { target, rootName: path.basename(parentPath) || parentPath }
	}
	return {
		target,
		rootPath,
		rootName: rootPath ? path.basename(rootPath) || rootPath : 'Unknown root',
	}
}

export function buildWatchTargetPage(targets: WatchTarget[], roots: string[], query: WatchTargetQuery = {}): WatchTargetPage {
	const pageSize = Math.max(1, Math.floor(query.pageSize ?? 10))
	const selectedResolution = query.resolutionFilter?.trim() ?? 'all'
	const selectedRoot = query.rootFilter?.trim() ?? 'all'
	const searchQuery = normalizeQuery(query.query)
	const findRoot = createRootMatcher(roots)
	const rows = targets.map((target) => toRow(target, findRoot))
	const searchFiltered = rows.filter((row) => {
		if (!searchQuery) {
			return true
		}
		const haystack = `${row.target.folderName} ${row.target.normalizedKey} ${row.rootName}`.toLowerCase()
		return haystack.includes(searchQuery)
	})
	const rootFiltered = selectedRoot === 'all'
		? searchFiltered
		: searchFiltered.filter((row) => row.rootName === selectedRoot)
	const filtered = selectedResolution === 'all'
		? rootFiltered
		: rootFiltered.filter((row) => row.target.resolution === selectedResolution)

	const rootCounts = searchFiltered.reduce<Record<string, number>>((acc, row) => {
		acc[row.rootName] = (acc[row.rootName] ?? 0) + 1
		return acc
	}, {})
	const rootOptions = ['all', ...Array.from(new Set(searchFiltered.map((row) => row.rootName))).sort((left, right) => left.localeCompare(right))]
	const resolutionCounts = rootFiltered.reduce<Record<string, number>>((acc, row) => {
		acc[row.target.resolution] = (acc[row.target.resolution] ?? 0) + 1
		return acc
	}, {})
	const resolutionOptions = ['all', ...Array.from(new Set(rootFiltered.map((row) => row.target.resolution))).sort((left, right) => left.localeCompare(right))]
	const totalItems = filtered.length
	const totalPages = Math.max(1, Math.ceil(totalItems / pageSize))
	const currentPage = Math.min(Math.max(1, Math.floor(query.page ?? 1)), totalPages)
	const start = (currentPage - 1) * pageSize

	return {
		items: filtered.slice(start, start + pageSize),
		currentPage,
		pageSize,
		totalItems,
		totalPages,
		resolutionCounts,
		resolutionOptions,
		rootCounts,
		rootOptions,
	}
}