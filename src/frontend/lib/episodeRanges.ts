// [3, 16, 17, 18] -> "3, 16–18"; expects the numbers in order.
export function formatEpisodeRanges(episodes: number[]): string {
	const ranges: Array<[number, number]> = []
	for (const episode of episodes) {
		const last = ranges.at(-1)
		if (last && episode === last[1] + 1) {
			last[1] = episode
		} else {
			ranges.push([episode, episode])
		}
	}
	return ranges.map(([start, end]) => start === end ? `${start}` : `${start}–${end}`).join(', ')
}
