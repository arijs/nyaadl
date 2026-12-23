import { createEffect, createResource, createSignal, For, onCleanup, Show } from 'solid-js'
import type { MoveEnqueueResult, MoveItemState, MovePreviewRow, MoveQueueItem, MoveQueueStatus } from '../../../shared/api'
import { getJson, postJson, postJsonBody, requestJson } from '../../lib/httpClient'
import ActionButton from '../ui/ActionButton'

const placeholder = [
	'> L:\\2025.1 Inverno',
	'Q:\\2025.1 Inverno\\[Erai-raws] Foo [720p]',
	'"Q:\\2025.1 Inverno\\Bar" -> "L:\\2025.1 Inverno\\[Erai-raws] Bar [720p]"',
].join('\n')

const stateClass: Record<MoveItemState, string> = {
	pending: 'border-white/10 bg-white/5 text-slate-300',
	moving: 'border-amber-400/30 bg-amber-400/10 text-amber-200',
	verifying: 'border-sky-400/30 bg-sky-400/10 text-sky-200',
	rechecking: 'border-sky-400/30 bg-sky-400/10 text-sky-200',
	done: 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200',
	failed: 'border-rose-400/30 bg-rose-400/10 text-rose-200',
}

const isRunning = (status: MoveQueueStatus | undefined) => status?.state === 'running' || status?.state === 'stopping'
const isActive = (item: MoveQueueItem) => item.state === 'moving' || item.state === 'verifying' || item.state === 'rechecking'

function formatBytes(bytes: number): string {
	return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GiB` : `${(bytes / 1024 ** 2).toFixed(1)} MiB`
}

function formatElapsed(item: MoveQueueItem): string {
	if (!item.startedAtUtc) {
		return ''
	}
	const end = item.finishedAtUtc ? Date.parse(item.finishedAtUtc) : Date.now()
	const seconds = Math.max(0, Math.round((end - Date.parse(item.startedAtUtc)) / 1000))
	return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

function describeProgress(item: MoveQueueItem): string {
	const parts = [formatBytes(item.sizeBytes)]
	if (item.state === 'moving' && item.totalFiles !== undefined) {
		parts.push(`${item.copiedFiles} of ${item.totalFiles} files, ${formatBytes(item.copiedBytes ?? 0)} in the destination`)
	}
	if (item.state === 'rechecking' && item.recheckProgress !== undefined) {
		parts.push(`recheck ${(item.recheckProgress * 100).toFixed(1)}%`)
	}
	parts.push(formatElapsed(item))
	return parts.filter(Boolean).join(' · ')
}

// Paste a list of folders/files, check which qBittorrent torrents they are, and move them one at a time.
export default function MoveQueueSection() {
	const [collapsed, setCollapsed] = createSignal(true)
	const [text, setText] = createSignal('')
	const [recheck, setRecheck] = createSignal(false)
	const [rows, setRows] = createSignal<MovePreviewRow[]>()
	const [busy, setBusy] = createSignal(false)
	const [actionError, setActionError] = createSignal<string>()
	const [status, { refetch, mutate }] = createResource(async () => (await getJson<MoveQueueStatus>('/api/moves')).data)

	// Read through .latest: a failed poll must not take the section down, only stop updating it.
	const queue = () => (status.error ? undefined : status.latest)
	const unfinished = () => queue()?.items.filter((item) => item.state !== 'done').length ?? 0
	const validRows = () => rows()?.filter((row) => !row.error) ?? []

	createEffect(() => {
		if (!isRunning(queue()) && !status.error) {
			return
		}
		const timer = setInterval(() => void refetch(), 2000)
		onCleanup(() => clearInterval(timer))
	})

	const run = async (action: () => Promise<void>) => {
		setActionError(undefined)
		setBusy(true)
		try {
			await action()
		} catch (error) {
			setActionError(error instanceof Error ? error.message : 'The request failed')
		} finally {
			setBusy(false)
		}
	}
	const queueAction = (path: string) => run(async () => {
		mutate((await postJson<MoveQueueStatus>(`/api/moves/${path}`)).data)
	})
	const check = () => run(async () => {
		setRows((await postJsonBody<MovePreviewRow[]>('/api/moves/preview', { text: text() })).data)
	})
	const enqueue = () => run(async () => {
		const result = (await postJsonBody<MoveEnqueueResult>('/api/moves', { text: text(), recheck: recheck() })).data
		mutate(result.queue)
		setText(result.remainingText)
		const refused = result.rows.filter((row) => row.error)
		setRows(refused.length > 0 ? refused : undefined)
	})
	const remove = (id: string) => run(async () => {
		mutate((await requestJson<MoveQueueStatus>(`/api/moves/${id}`, 'DELETE')).data)
	})

	return (
		<section class="rounded-3xl border border-white/10 bg-slate-950/80 p-6 shadow-lg shadow-black/20">
			<div class="flex items-center justify-between gap-4">
				<div>
					<h2 class="text-lg font-semibold text-white">
						Move torrents
						<Show when={unfinished() > 0}><span class="ml-2 text-sm font-normal text-slate-400">({queue()?.state}, {unfinished()} left)</span></Show>
					</h2>
					<Show when={!collapsed()}>
						<p class="mt-1 text-sm text-slate-400">
							qBittorrent moves the files and keeps seeding, one torrent at a time. Write the destination folder after "&gt;" and the sources below it; "-&gt;" gives one source its own full destination. Paths that contain "-&gt;" go in double quotes.
						</p>
					</Show>
				</div>
				<button
					type="button"
					class="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-slate-300"
					onClick={() => setCollapsed((current) => !current)}
				>
					{collapsed() ? 'Expand' : 'Collapse'}
				</button>
			</div>

			<Show when={!collapsed()}>
				<div class="mt-5 space-y-4">
					<textarea
						aria-label="Paths to move"
						rows={6}
						wrap="off"
						spellcheck={false}
						value={text()}
						placeholder={placeholder}
						onInput={(event) => {
							setText(event.currentTarget.value)
							setRows(undefined)
						}}
						class="w-full rounded-2xl border border-white/10 bg-white/5 p-3 font-mono text-xs text-slate-200 outline-none transition placeholder:text-slate-500 focus:border-amber-300/40"
					/>
					<div class="flex flex-wrap items-center gap-3">
						<ActionButton label={busy() ? 'Working…' : 'Check list'} onClick={check} disabled={busy() || !text().trim()} compact />
						<ActionButton label="Add to queue" onClick={enqueue} disabled={busy() || validRows().length === 0} compact />
						<label class="flex items-center gap-2 text-xs text-slate-300">
							<input type="checkbox" checked={recheck()} onChange={(event) => setRecheck(event.currentTarget.checked)} />
							Force recheck after moving (re-reads every file)
						</label>
					</div>
					<Show when={actionError()}>{(error) => <p role="alert" class="wrap-break-word text-xs text-rose-300">{error()}</p>}</Show>

					<Show when={rows()}>
						{(current) => (
							<div class="space-y-2">
								<For each={current()}>
									{(row) => (
										<div class={`rounded-xl border px-3 py-2 text-xs ${row.error ? 'border-rose-400/30 bg-rose-400/5' : 'border-white/10 bg-white/5'}`}>
											<p class="wrap-break-word text-slate-100"><span class="text-slate-500">Line {row.line} · from </span>{row.source ?? row.raw}</p>
											<Show when={row.destination}><p class="wrap-break-word text-slate-100"><span class="text-slate-500">to </span>{row.destination}</p></Show>
											<Show when={row.error}>{(error) => <p class="mt-1 wrap-break-word text-rose-300">{error()}</p>}</Show>
											<For each={row.warnings}>{(warning) => <p class="mt-1 text-amber-200">{warning}</p>}</For>
											<Show when={row.torrents.length > 0}>
												<details class="mt-1 text-slate-400">
													<summary class="cursor-pointer">{row.torrents.length} torrent(s), {formatBytes(row.sizeBytes)}</summary>
													<For each={row.torrents}>{(torrent) => <p class="mt-1 wrap-break-word">{torrent.name}</p>}</For>
												</details>
											</Show>
										</div>
									)}
								</For>
							</div>
						)}
					</Show>

					<Show when={status.error}><p class="text-xs text-rose-300">Could not read the queue; trying again.</p></Show>
					<Show when={(queue()?.items.length ?? 0) > 0}>
						<div class="space-y-2 border-t border-white/10 pt-4">
							<div class="flex flex-wrap items-center gap-2">
								<ActionButton label="Start" onClick={() => queueAction('start')} disabled={busy() || queue()?.state === 'running' || !queue()?.items.some((item) => item.state === 'pending' || isActive(item))} compact />
								<ActionButton label="Stop after this one" onClick={() => queueAction('stop')} disabled={busy() || queue()?.state !== 'running'} compact />
								<ActionButton label="Clear finished" onClick={() => queueAction('clear-finished')} disabled={busy() || !queue()?.items.some((item) => item.state === 'done')} compact />
								<span class="text-xs text-slate-300">
									{queue()?.state}<Show when={queue()?.pauseReason}>{(reason) => <span class="text-amber-200"> · {reason()}</span>}</Show>
								</span>
							</div>
							<For each={queue()?.items}>
								{(item) => (
									<div class="rounded-xl border border-white/10 bg-slate-900/40 px-3 py-2 text-xs">
										<div class="flex items-start justify-between gap-3">
											<p class="min-w-0 wrap-break-word text-slate-100">
												<span class={`mr-2 rounded-full border px-2 py-0.5 text-[11px] ${stateClass[item.state]}`}>{item.state}</span>
												{item.name}
											</p>
											<div class="flex shrink-0 gap-2">
												<Show when={item.state === 'failed'}><ActionButton label="Retry" onClick={() => queueAction(`${item.id}/retry`)} disabled={busy()} compact /></Show>
												<Show when={!isActive(item)}><ActionButton label="Remove" onClick={() => remove(item.id)} disabled={busy()} compact /></Show>
											</div>
										</div>
										<p class="mt-1 wrap-break-word text-slate-400">{item.fromSavePath} → {item.toSavePath}</p>
										<p class="mt-1 text-slate-400">{describeProgress(item)}</p>
										<Show when={item.note}>{(note) => <p class="mt-1 wrap-break-word text-amber-200">{note()}</p>}</Show>
										<Show when={item.warning}>{(warning) => <p class="mt-1 wrap-break-word text-amber-200">{warning()}</p>}</Show>
										<Show when={item.error}>{(error) => <p class="mt-1 wrap-break-word text-rose-300">{error()}</p>}</Show>
									</div>
								)}
							</For>
						</div>
					</Show>
				</div>
			</Show>
		</section>
	)
}
