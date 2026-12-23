import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatEpisodeRanges } from './episodeRanges'

test('formatEpisodeRanges joins consecutive episodes', () => {
	assert.equal(formatEpisodeRanges([]), '')
	assert.equal(formatEpisodeRanges([4]), '4')
	assert.equal(formatEpisodeRanges([3, 16, 17, 18, 23, 24, 30]), '3, 16–18, 23–24, 30')
})
