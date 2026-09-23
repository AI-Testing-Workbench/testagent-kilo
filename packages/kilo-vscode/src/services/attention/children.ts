/**
 * Child-session tracking shared across KiloProvider instances and AttentionService.
 *
 * testagent_change - session.error / session.status events bypass the per-instance
 * trackedSessionIds filter and are dispatched to ALL KiloProvider instances. Only
 * the instance that performed auto-adoption would know the parent-child
 * relationship; others would duplicate notifications or fire completion
 * notifications for child sessions. Lives here (instead of module-level state in
 * KiloProvider.ts) because AttentionService needs the same view.
 */

export const syncedChildSessions: Set<string> = new Set()
export const parentWithChildren: Set<string> = new Set()
export const childToParent: Map<string, string> = new Map()
