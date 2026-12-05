import { useEffect, useRef, type ReactNode } from 'react'
import { pane } from './panes.ts'
import type { GitHubStatus, RepoTab } from '../../shared/types.ts'
import { keyLabel, useKeymap } from './keymap.ts'
import { BlockMark } from './BlockMark.tsx'
import { runState, type RunElsewhere } from './runsElsewhere.ts'

/** The tooltip, with the action's shortcut on a line of its own when it has one. */
const withKey = (text: string, id: string): string => (keyLabel(id) ? `${text}\n${keyLabel(id)}` : text)

/**
 * The app's left sidebar: Home and Outcomes pinned at the top, one vertical tab per open repository under them, and
 * GitHub, Settings and Feedback at the bottom. Collapsed, it shows icons and each repository's initial.
 */
export function Sidebar(props: {
	collapsed: boolean
	tabs: Array<RepoTab>
	activeId: string | null
	page: 'home' | 'outcomes' | null
	homeCount: number
	github: GitHubStatus | null
	githubText: string
	error: string | null
	extensionHint: { chrome: string; firefox: string } | null // no browser link has opened a review yet
	runs: Array<RunElsewhere> // AI reviews on reviews other than the one on screen
	onOpenRun(run: RunElsewhere['run']): void
	onDismissRun(runId: string): void
	onToggle(): void
	onHome(): void
	onOutcomes(): void
	onSelect(id: string): void
	onClose(id: string): void
	onOpen(): void
	onGitHub(): void
	onSettings(): void
	onFeedback(): void
	onDismissError(): void
}) {
	const { tabs, activeId, collapsed } = props
	useKeymap()
	// When focus is in the list, it follows the selected entry, so a shortcut never leaves the ring on the old one.
	const nav = useRef<HTMLElement>(null)
	useEffect(() => {
		const el = nav.current
		if (el && el.contains(document.activeElement) && document.activeElement?.getAttribute('role') === 'tab')
			el.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()
	}, [activeId, props.page])
	// Same-named clones are told apart by their parent folder.
	const label = (t: RepoTab): string => {
		if (tabs.filter((x) => x.name === t.name).length < 2) return t.name
		const parent = t.root.split(/[\\/]/).slice(-2, -1)[0]
		return parent ? `${parent}/${t.name}` : t.name
	}
	return (
		<nav className={`sidebar${collapsed ? ' collapsed' : ''}`} {...pane('Pages and repositories')} ref={nav}>
			<div className="sidebar-top">
				<button
					className="side-item side-toggle"
					onClick={props.onToggle}
					aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
					aria-expanded={!collapsed}
					title={withKey(`${collapsed ? 'Expand' : 'Collapse'} sidebar`, 'sidebar')}
				>
					<Icon>
						<rect x="3" y="3" width="18" height="18" rx="2" />
						<path d="M9 3v18" />
					</Icon>
				</button>
			</div>
			<div className="side-list" role="tablist" aria-orientation="vertical">
				<SideTab
					on={props.page === 'home'}
					collapsed={collapsed}
					label="Home"
					count={props.homeCount}
					countTitle={`${props.homeCount} waiting for you`}
					title={withKey('Pull requests waiting for you in all repositories', 'home')}
					icon={
						<Icon>
							<path d="M3 10.5 12 3l9 7.5" />
							<path d="M5 9v11h14V9" />
						</Icon>
					}
					onClick={props.onHome}
				/>
				<SideTab
					on={props.page === 'outcomes'}
					collapsed={collapsed}
					label="Outcomes"
					title={withKey('What became of the AI’s findings: accepted, dismissed and fixed, by model and rule', 'outcomes')}
					icon={
						<Icon>
							<path d="M3 3v18h18" />
							<path d="M7 15l4-4 3 3 5-6" />
						</Icon>
					}
					onClick={props.onOutcomes}
				/>
				<div className="side-section" role="presentation">
					<span className="side-section-title">Repositories</span>
				</div>
				{tabs.map((t, i) => (
					<SideTab
						key={t.id}
						on={props.page === null && t.id === activeId}
						collapsed={collapsed}
						label={label(t)}
						count={t.requests}
						countTitle={`${t.requests} open review request${t.requests === 1 ? '' : 's'}`}
						title={i < 8 ? withKey(t.root, `repo${i + 1}`) : i === tabs.length - 1 ? withKey(t.root, 'repoLast') : t.root}
						icon={<span className="side-initial">{t.name.slice(0, 1).toUpperCase()}</span>}
						onClick={() => props.onSelect(t.id)}
						onClose={() => props.onClose(t.id)}
						closeTitle="Close. Its reviews are kept and its review requests still notify."
					/>
				))}
				<button className="side-item side-add" onClick={props.onOpen} title="Open repository…" aria-label="Open repository">
					<Icon>
						<path d="M12 5v14M5 12h14" />
					</Icon>
					<span className="side-label">Open repository…</span>
				</button>
			</div>
			{props.runs.length > 0 && (
				<div className="side-runs" role="group" aria-label="AI reviews on other changes">
					<div className="side-section">
						<span className="side-section-title">AI reviews</span>
					</div>
					{props.runs.map(({ run, name }) => {
						const state = runState(run)
						const going = run.status === 'running'
						return (
							<div className="side-tab" key={run.id}>
								<button
									className="side-item"
									onClick={() => props.onOpenRun(run)}
									aria-label={`${name}: ${state}. Open its review.`}
									title={`${name}: ${run.queued ? 'waiting for another AI review to finish' : going ? 'AI review running' : state}\nClick to open its review.`}
								>
									<span className="side-icon">
										{going ? (
											<BlockMark activity={run.queued ? 'searching' : 'reasoning'} size={14} />
										) : (
											<Icon>{run.status === 'failed' ? <path d="M18 6 6 18M6 6l12 12" /> : <path d="M20 6 9 17l-5-5" />}</Icon>
										)}
									</span>
									<span className="side-label ellipsis">{name}</span>
									{!collapsed && <span className="side-run-state">{state}</span>}
								</button>
								{!going && !collapsed && (
									<button
										className="side-close"
										aria-label={`Dismiss ${name}`}
										title="Dismiss. The findings stay in its review."
										onClick={() => props.onDismissRun(run.id)}
									>
										×
									</button>
								)}
							</div>
						)
					})}
				</div>
			)}
			{props.error && (
				<button className="notice side-error" onClick={props.onDismissError} title={`${props.error}\nDismiss`}>
					{collapsed ? '!' : `${props.error} ✕`}
				</button>
			)}
			{props.extensionHint && !collapsed && (
				<div
					className="side-hint small side-ext"
					title="The Open in Review browser extension. Press Shift+R on a pull request on github.com to open its review here. This goes away once you have opened one that way."
				>
					Get the extension
					<a href={props.extensionHint.chrome} target="_blank" rel="noreferrer" aria-label="Chrome" title="For Chrome">
						{BROWSER_ICONS.chrome}
					</a>
					<span aria-hidden>|</span>
					<a href={props.extensionHint.firefox} target="_blank" rel="noreferrer" aria-label="Firefox" title="For Firefox">
						{BROWSER_ICONS.firefox}
					</a>
				</div>
			)}
			<div className="sidebar-bottom">
				<button
					className={`side-item side-gh ${props.github?.state ?? 'checking'}`}
					onClick={props.onGitHub}
					title={`${props.githubText}\nClick for GitHub settings.`}
					aria-label={`GitHub settings. ${props.githubText}`}
				>
					<span className="side-icon">
						{GITHUB_MARK}
						<span className="gh-dot" aria-hidden="true" />
					</span>
					<span className="side-label">GitHub</span>
				</button>
				<button className="side-item" onClick={props.onSettings} title={withKey('Settings', 'settings')} aria-label="Settings">
					<Icon>
						<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
						<circle cx="12" cy="12" r="3" />
					</Icon>
					<span className="side-label">Settings</span>
				</button>
				<button
					className="side-item"
					onClick={props.onFeedback}
					title="Report a problem or suggest an idea on GitHub"
					aria-label="Feedback"
				>
					<Icon>
						<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
					</Icon>
					<span className="side-label">Feedback</span>
				</button>
			</div>
		</nav>
	)
}

/** One entry in the sidebar's tab list: an icon, a label that hides when collapsed, an optional count and close button. */
function SideTab(props: {
	on: boolean
	collapsed: boolean
	label: string
	icon: ReactNode
	title: string
	count?: number | null
	countTitle?: string
	onClick(): void
	onClose?(): void
	closeTitle?: string
}) {
	const count = props.count ?? 0
	return (
		<div className={`side-tab${props.on ? ' on' : ''}`}>
			<button
				role="tab"
				aria-selected={props.on}
				className="side-item"
				aria-label={count ? `${props.label}, ${props.countTitle}` : props.label}
				title={props.collapsed ? `${props.label}\n${props.title}` : props.title}
				onClick={props.onClick}
				onAuxClick={(e) => e.button === 1 && props.onClose?.()}
			>
				<span className="side-icon">{props.icon}</span>
				<span className="side-label ellipsis">{props.label}</span>
				{count > 0 && (
					<span className="side-count" title={props.countTitle}>
						{props.collapsed && count > 9 ? '9+' : count}
					</span>
				)}
			</button>
			{props.onClose && !props.collapsed && (
				<button className="side-close" aria-label={`Close ${props.label}`} title={props.closeTitle} onClick={props.onClose}>
					×
				</button>
			)}
		</div>
	)
}

/** GitHub's mark, for GitHub's settings here and in Settings. */
export const GITHUB_MARK = (
	<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
		<path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
	</svg>
)

// The browsers' marks, from Simple Icons (CC0), for the extension's store links.
const BROWSER_ICONS = {
	chrome: (
		<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
			<path d="M12 0C8.21 0 4.831 1.757 2.632 4.501l3.953 6.848A5.454 5.454 0 0 1 12 6.545h10.691A12 12 0 0 0 12 0zM1.931 5.47A11.943 11.943 0 0 0 0 12c0 6.012 4.42 10.991 10.189 11.864l3.953-6.847a5.45 5.45 0 0 1-6.865-2.29zm13.342 2.166a5.446 5.446 0 0 1 1.45 7.09l.002.001h-.002l-5.344 9.257c.206.01.413.016.621.016 6.627 0 12-5.373 12-12 0-1.54-.29-3.011-.818-4.364zM12 16.364a4.364 4.364 0 1 1 0-8.728 4.364 4.364 0 0 1 0 8.728Z" />
		</svg>
	),
	firefox: (
		<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
			<path d="M8.824 7.287c.008 0 .004 0 0 0zm-2.8-1.4c.006 0 .003 0 0 0zm16.754 2.161c-.505-1.215-1.53-2.528-2.333-2.943.654 1.283 1.033 2.57 1.177 3.53l.002.02c-1.314-3.278-3.544-4.6-5.366-7.477-.091-.147-.184-.292-.273-.446a3.545 3.545 0 01-.13-.24 2.118 2.118 0 01-.172-.46.03.03 0 00-.027-.03.038.038 0 00-.021 0l-.006.001a.037.037 0 00-.01.005L15.624 0c-2.585 1.515-3.657 4.168-3.932 5.856a6.197 6.197 0 00-2.305.587.297.297 0 00-.147.37c.057.162.24.24.396.17a5.622 5.622 0 012.008-.523l.067-.005a5.847 5.847 0 011.957.222l.095.03a5.816 5.816 0 01.616.228c.08.036.16.073.238.112l.107.055a5.835 5.835 0 01.368.211 5.953 5.953 0 012.034 2.104c-.62-.437-1.733-.868-2.803-.681 4.183 2.09 3.06 9.292-2.737 9.02a5.164 5.164 0 01-1.513-.292 4.42 4.42 0 01-.538-.232c-1.42-.735-2.593-2.121-2.74-3.806 0 0 .537-2 3.845-2 .357 0 1.38-.998 1.398-1.287-.005-.095-2.029-.9-2.817-1.677-.422-.416-.622-.616-.8-.767a3.47 3.47 0 00-.301-.227 5.388 5.388 0 01-.032-2.842c-1.195.544-2.124 1.403-2.8 2.163h-.006c-.46-.584-.428-2.51-.402-2.913-.006-.025-.343.176-.389.206-.406.29-.787.616-1.136.974-.397.403-.76.839-1.085 1.303a9.816 9.816 0 00-1.562 3.52c-.003.013-.11.487-.19 1.073-.013.09-.026.181-.037.272a7.8 7.8 0 00-.069.667l-.002.034-.023.387-.001.06C.386 18.795 5.593 24 12.016 24c5.752 0 10.527-4.176 11.463-9.661.02-.149.035-.298.052-.448.232-1.994-.025-4.09-.753-5.844z" />
		</svg>
	),
}

function Icon({ children }: { children: ReactNode }) {
	return (
		<svg
			width="16"
			height="16"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			{children}
		</svg>
	)
}
