import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { inspectWatchRoots } from './watchlistService.js'

test('inspectWatchRoots keeps the order of the roots and tells what is wrong with each one', async () => {
	const base = await mkdtemp(path.join(os.tmpdir(), 'nyaadl-roots-'))
	try {
		const missing = path.join(base, 'missing')
		const folder = path.join(base, 'folder')
		const file = path.join(base, 'file.txt')
		await mkdir(folder)
		await writeFile(file, '')
		const statuses = await inspectWatchRoots([missing, folder, file, base])
		assert.deepEqual(statuses.map(({ path: root, exists, isDirectory, issue }) => [root, exists, isDirectory, issue]), [
			[missing, false, false, 'Folder does not exist'],
			[folder, true, true, undefined],
			[file, true, false, 'Not a directory'],
			[base, true, true, undefined],
		])
	} finally {
		await rm(base, { recursive: true, force: true })
	}
})
