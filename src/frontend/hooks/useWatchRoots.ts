import { createSignal } from 'solid-js'
import { requestJson } from '../lib/httpClient'

interface UseWatchRootsOptions {
	refetch: () => unknown | Promise<unknown>
	// Everything an import or a removed target changes: status, watch targets and history.
	refetchAll: () => Promise<unknown>
}

export function useWatchRoots(options: UseWatchRootsOptions) {
	const [newRootPath, setNewRootPath] = createSignal('')
	const [rootMessage, setRootMessage] = createSignal('')
	const [targetMessage, setTargetMessage] = createSignal('')

	async function refreshRootsOnly() {
		await requestJson('/api/watchlist/folders/refresh', 'POST')
		await Promise.resolve(options.refetch())
	}

	async function addWatchRoot() {
		const folderPath = newRootPath().trim()
		if (!folderPath) {
			return
		}
		try {
			setRootMessage('')
			await requestJson('/api/watchlist/folders', 'POST', { folderPath })
			await Promise.resolve(options.refetch())
			setNewRootPath('')
		} catch (error) {
			setRootMessage(error instanceof Error ? error.message : 'Failed to add folder')
		}
	}

	async function removeWatchRoot(folderPath: string) {
		setRootMessage('')
		await requestJson('/api/watchlist/folders', 'DELETE', { folderPath })
		await Promise.resolve(options.refetch())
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
