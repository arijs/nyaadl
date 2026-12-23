import { batch, createResource, createSignal } from 'solid-js'
import type { WatchRootQuery, WatchRootResponse, WatchRootStatusFilter } from '../../shared/api'
import { postJsonBody, requestJson } from '../lib/httpClient'

async function fetchWatchRoots(query: WatchRootQuery): Promise<WatchRootResponse> {
	return (await postJsonBody<WatchRootResponse>('/api/watchlist/roots', query)).data
}

interface UseWatchRootsOptions {
	// Everything a change in the watched folders affects: status, roots, watch targets and history.
	refetchAll: () => Promise<unknown>
}

export function useWatchRoots(options: UseWatchRootsOptions) {
	const [newRootPath, setNewRootPath] = createSignal('')
	const [rootMessage, setRootMessage] = createSignal('')
	const [targetMessage, setTargetMessage] = createSignal('')

	const [rootsQuery, setRootsQuery] = createSignal('')
	const [statusFilter, setStatusFilter] = createSignal<WatchRootStatusFilter>('all')
	const [requestedPage, setRequestedPage] = createSignal(1)
	const [rootsPage, { refetch: refetchRoots }] = createResource(
		() => ({ page: requestedPage(), pageSize: 10, query: rootsQuery().trim() || undefined, statusFilter: statusFilter() }),
		fetchWatchRoots,
	)

	function filterRoots(query: string, status: WatchRootStatusFilter, page = 1) {
		batch(() => {
			setRootsQuery(query)
			setStatusFilter(status)
			setRequestedPage(page)
		})
	}

	function goToRootsPage(page: number) {
		setRequestedPage(page)
	}

	async function refreshRootsOnly() {
		await requestJson('/api/watchlist/folders/refresh', 'POST')
		await options.refetchAll()
	}

	async function addWatchRoot() {
		const folderPath = newRootPath().trim()
		if (!folderPath) {
			return
		}
		try {
			setRootMessage('')
			await requestJson('/api/watchlist/folders', 'POST', { folderPath })
			setNewRootPath('')
			// A new root goes to the end of the list; the backend answers with the last page that exists.
			filterRoots('', 'all', Number.MAX_SAFE_INTEGER)
			await options.refetchAll()
		} catch (error) {
			setRootMessage(error instanceof Error ? error.message : 'Failed to add folder')
		}
	}

	async function removeWatchRoot(folderPath: string) {
		setRootMessage('')
		await requestJson('/api/watchlist/folders', 'DELETE', { folderPath })
		await options.refetchAll()
	}

	async function removeStandaloneTarget(folderPath: string) {
		setTargetMessage('')
		try {
			await requestJson('/api/watchlist/targets', 'DELETE', { folderPath })
			await options.refetchAll()
		} catch (error) {
			setTargetMessage(error instanceof Error ? error.message : 'Failed to stop watching the folder')
		}
	}

	return {
		refetchAll: options.refetchAll,
		refetchRoots,
		rootsPage,
		rootsQuery,
		statusFilter,
		filterRoots,
		goToRootsPage,
		targetMessage,
		removeStandaloneTarget,
		newRootPath,
		setNewRootPath,
		rootMessage,
		refreshRootsOnly,
		addWatchRoot,
		removeWatchRoot,
	}
}
