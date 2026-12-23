import { createSignal, For, Show } from 'solid-js'
import type { useBlacklistManager } from '../../hooks/useBlacklistManager'
import EmptyState from '../ui/EmptyState'

interface BlacklistManagerSectionProps {
	blacklistManager: ReturnType<typeof useBlacklistManager>
}

export default function BlacklistManagerSection(props: BlacklistManagerSectionProps) {
	const [collapsed, setCollapsed] = createSignal(false)
	const [showAddForm, setShowAddForm] = createSignal(false)

	return (
		<section class="rounded-3xl border border-white/10 bg-slate-950/80 p-6 shadow-lg shadow-black/20 xl:col-span-2">
			<div class="flex items-center justify-between gap-4">
				<div>
					<h2 class="text-lg font-semibold text-white">Blacklist manager{collapsed() ? ` (${props.blacklistManager.totalItems()})` : ''}</h2>
					<Show when={!collapsed()}>
						<p class="mt-1 text-sm text-slate-400">Search and prune series + resolution blocks before the next scrape.</p>
					</Show>
				</div>
				<div class="flex items-center gap-2">
					<Show when={!collapsed()}>
						<button
							type="button"
							class="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-slate-300"
							onClick={() => setShowAddForm((current) => !current)}
						>
							{showAddForm() ? 'Ocultar bloqueio' : 'Adicionar bloqueio'}
						</button>
					</Show>
					<button
						type="button"
						class="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-slate-300"
						onClick={() => setCollapsed((current) => !current)}
					>
						{collapsed() ? 'Expand' : 'Collapse'}
					</button>
				</div>
			</div>

			<Show when={!collapsed()}>
				<div class="mt-5 space-y-3">
						<Show when={showAddForm()}>
						<form
							class="flex flex-wrap items-center gap-2 rounded-2xl border border-white/10 bg-white/5 p-3"
							onSubmit={(event) => {
								event.preventDefault()
								void props.blacklistManager.addItem()
							}}
						>
							<input
								type="text"
								value={props.blacklistManager.addSeries()}
								onInput={(event) => props.blacklistManager.setAddSeries(event.currentTarget.value)}
								placeholder="Série (ex.: grand blue season 3)"
								class="min-w-56 flex-1 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-slate-200 outline-none transition placeholder:text-slate-500 focus:border-amber-300/40"
							/>
							<select
								value={props.blacklistManager.addResolution()}
								onChange={(event) => props.blacklistManager.setAddResolution(event.currentTarget.value)}
								class="appearance-none rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-slate-200 outline-none transition focus:border-amber-300/40"
							>
								<For each={['480p', '720p', '1080p', '2160p', 'unknown']}>
									{(resolution) => <option class="bg-slate-950 text-slate-100" value={resolution}>{resolution}</option>}
								</For>
							</select>
							<button
								type="submit"
								class="rounded-full border border-amber-300/40 bg-amber-300/15 px-3 py-1 text-xs font-medium text-amber-100 transition disabled:cursor-not-allowed disabled:opacity-40"
								disabled={props.blacklistManager.isAdding()}
							>
								{props.blacklistManager.isAdding() ? 'Adicionando...' : 'Adicionar bloqueio'}
							</button>
							<Show when={props.blacklistManager.addError()}>
								<span class="w-full text-xs text-rose-200">{props.blacklistManager.addError()}</span>
							</Show>
						</form>
						</Show>
					<div class="flex flex-wrap gap-3">
						<input
							type="text"
							value={props.blacklistManager.titleQuery()}
							onInput={(event) => props.blacklistManager.setTitleQuery(event.currentTarget.value)}
							placeholder="Search series or blacklist key"
							class="min-w-56 flex-1 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-slate-200 outline-none transition placeholder:text-slate-500 focus:border-amber-300/40"
						/>
						<select
							value={props.blacklistManager.resolutionFilter()}
							onChange={(event) => props.blacklistManager.setResolutionFilter(event.currentTarget.value)}
							class="appearance-none rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-slate-200 outline-none transition focus:border-amber-300/40"
						>
							<For each={props.blacklistManager.resolutionOptions()}>
								{(resolution) => (
									<option class="bg-slate-950 text-slate-100" value={resolution}>
										{resolution === 'all'
											? `All resolutions (${props.blacklistManager.totalItems()})`
											: `${resolution} (${props.blacklistManager.resolutionCounts()[resolution] ?? 0})`}
									</option>
								)}
							</For>
						</select>
					</div>

					<div class="grid grid-cols-1 gap-3">
						<Show when={props.blacklistManager.isLoading()}>
							<div class="rounded-2xl border border-white/10 bg-white/5 p-4 text-sm text-slate-300">Loading blacklist...</div>
						</Show>
						<Show when={props.blacklistManager.error()}>
							<div class="rounded-2xl border border-rose-400/25 bg-rose-400/10 p-4 text-sm text-rose-100">Failed to load blacklist entries.</div>
						</Show>

						<Show
							when={!props.blacklistManager.isLoading() && !props.blacklistManager.error() && props.blacklistManager.totalItems() > 0}
							fallback={<Show when={!props.blacklistManager.isLoading() && !props.blacklistManager.error()}><EmptyState title="Blacklist is empty" description="Blacklist entries from pending reviews will appear here." /></Show>}
						>
							<For each={props.blacklistManager.paginated()}>
								{(item) => (
									<div class="group max-w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2">
										<div class="flex items-center gap-2">
											<div class="flex min-w-0 flex-wrap items-center gap-2">
												<p class="max-w-full text-sm font-medium wrap-anywhere text-white sm:truncate" title={item.seriesKey}>{item.seriesKey}</p>
												<span class="rounded-full border border-cyan-300/35 bg-cyan-300/12 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-cyan-100">
													{item.resolution}
												</span>
												<For each={Object.entries(item.tags ?? {})}>
													{([tag, value]) => (
														<span class="rounded-full border border-rose-300/30 bg-rose-300/10 px-2 py-0.5 text-[10px] text-rose-100" title="Só bloqueia esta variante">
															{tag}={value}
														</span>
													)}
												</For>
												<button
													type="button"
													class={
														(props.blacklistManager.deletingKey() === item.key
															? 'opacity-100 pointer-events-auto '
															: 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto '
														)
														+ 'rounded-full border border-rose-400/30 bg-rose-400/10 px-2.5 py-1 text-[11px] font-medium text-rose-200 transition-opacity duration-150 focus-visible:opacity-100 focus-visible:pointer-events-auto disabled:cursor-not-allowed disabled:opacity-40'
													}
													onClick={() => void props.blacklistManager.removeItem(item.key)}
													disabled={props.blacklistManager.deletingKey() === item.key}
												>
													{props.blacklistManager.deletingKey() === item.key ? 'Removing...' : 'Remove'}
												</button>
											</div>
										</div>
									</div>
								)}
							</For>

							<div class="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-slate-300">
								<p>
									Page {props.blacklistManager.currentPage()} of {props.blacklistManager.totalPages()} · showing {props.blacklistManager.paginated().length} of {props.blacklistManager.totalItems()}
								</p>
								<div class="flex flex-wrap gap-2">
									<button
										type="button"
										class="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-slate-300 disabled:cursor-not-allowed disabled:opacity-40"
										onClick={props.blacklistManager.goFirstPage}
										disabled={props.blacklistManager.currentPage() <= 1}
									>
										first
									</button>
									<button
										type="button"
										class="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-slate-300 disabled:cursor-not-allowed disabled:opacity-40"
										onClick={props.blacklistManager.goPreviousPage}
										disabled={props.blacklistManager.currentPage() <= 1}
									>
										prev
									</button>
									<button
										type="button"
										class="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-slate-300 disabled:cursor-not-allowed disabled:opacity-40"
										onClick={props.blacklistManager.goNextPage}
										disabled={props.blacklistManager.currentPage() >= props.blacklistManager.totalPages()}
									>
										next
									</button>
									<button
										type="button"
										class="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-slate-300 disabled:cursor-not-allowed disabled:opacity-40"
										onClick={props.blacklistManager.goLastPage}
										disabled={props.blacklistManager.currentPage() >= props.blacklistManager.totalPages()}
									>
										last
									</button>
								</div>
							</div>
						</Show>
					</div>
				</div>
			</Show>
		</section>
	)
}
