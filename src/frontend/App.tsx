import { onMount, Show } from 'solid-js'
import ExecutionStateSection from './components/sections/ExecutionStateSection'
import HeroSection from './components/sections/HeroSection'
import PendingQueueSection from './components/sections/PendingQueueSection'
import TorrentHistorySection from './components/sections/TorrentHistorySection'
import WatchedRootsSection from './components/sections/WatchedRootsSection'
import BootstrapSessionLogSection from './components/sections/BootstrapSessionLogSection'
import BootstrapDiscoverySection from './components/sections/BootstrapDiscoverySection'
import MoveQueueSection from './components/sections/MoveQueueSection'
import BlacklistManagerSection from './components/sections/BlacklistManagerSection'
import ApproveDestinationModal from './components/ui/ApproveDestinationModal'
import BlacklistConfirmModal from './components/ui/BlacklistConfirmModal'
import WatchTargetsIssueModal from './components/ui/WatchTargetsIssueModal'
import TorrentDetailsModal from './components/ui/TorrentDetailsModal'
import { useDashboardScreen } from './hooks/useDashboardScreen'
import { closeTorrentDetails, detailsTorrentId, loadCachedDetailIds } from './hooks/useTorrentDetails'

export default function App() {
	const {
		status,
		bootstrap,
		bootstrapLog,
		watchRoots,
		watchTargets,
		torrentHistoryFilter,
		blacklistManager,
		dashboardActions,
		bootstrapWorkflow,
	} = useDashboardScreen()
	onMount(() => void loadCachedDetailIds())

	return (
		<div class="min-h-screen bg-[radial-gradient(circle_at_top,rgba(255,215,0,0.18),transparent_35%),linear-gradient(180deg,#0f172a_0%,#111827_48%,#020617_100%)] text-slate-100">
			<Show when={bootstrapWorkflow.approveDestinationModal()}>
				{(modal) => (
					<ApproveDestinationModal
						state={modal()}
						onConfirm={bootstrapWorkflow.confirmApproveWithDestination}
						onCancel={bootstrapWorkflow.cancelApproveDestination}
					/>
				)}
			</Show>
			<Show when={bootstrapWorkflow.watchTargetsIssueModal()}>
				{(issue) => (
					<WatchTargetsIssueModal
						issue={issue()}
						onClose={bootstrapWorkflow.dismissWatchTargetsIssue}
					/>
				)}
			</Show>
			<Show when={detailsTorrentId()} keyed>
				{(torrentId) => <TorrentDetailsModal torrentId={torrentId} onClose={closeTorrentDetails} />}
			</Show>
			<Show when={torrentHistoryFilter.blacklistModal()}>
				{(modal) => (
					<BlacklistConfirmModal
						state={modal()}
						pending={torrentHistoryFilter.isBlacklisting()}
						error={torrentHistoryFilter.blacklistError()}
						onConfirm={torrentHistoryFilter.confirmBlacklist}
						onCancel={torrentHistoryFilter.cancelBlacklist}
					/>
				)}
			</Show>
			<main class="mx-auto flex min-h-screen w-full max-w-6xl flex-col gap-6 px-6 py-8 lg:px-10">
				<HeroSection status={status} />

				<div class="grid grid-cols-1 gap-6 xl:grid-cols-[1.35fr_0.95fr]">
					<WatchedRootsSection
						status={status}
						watchRoots={watchRoots}
						watchTargets={watchTargets}
					/>

					<ExecutionStateSection
						status={status}
						bootstrapWorkflow={bootstrapWorkflow}
						dashboardActions={dashboardActions}
					/>
				</div>

				<BootstrapDiscoverySection
					status={status}
					bootstrap={bootstrap}
					bootstrapWorkflow={bootstrapWorkflow}
					dashboardActions={dashboardActions}
				/>

				<PendingQueueSection
					status={status}
					dashboardActions={dashboardActions}
					bootstrapWorkflow={bootstrapWorkflow}
					torrentHistoryFilter={torrentHistoryFilter}
				/>

				<MoveQueueSection />

				<BlacklistManagerSection blacklistManager={blacklistManager} />

				<TorrentHistorySection torrentHistoryFilter={torrentHistoryFilter} dashboardActions={dashboardActions} bootstrapWorkflow={bootstrapWorkflow} />
				<BootstrapSessionLogSection bootstrapLog={bootstrapLog} />
			</main>
		</div>
	)
}
