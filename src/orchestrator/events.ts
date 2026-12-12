/** Events pushed to the browser over SSE (planning/02-architecture.md, "Real-time progress"). */
export type ProjectEvent =
  | { type: 'stage-started'; projectId: string; stage: string; runId: string }
  | { type: 'progress'; projectId: string; stage: string; runId: string; message: string }
  | { type: 'decision-pending'; projectId: string; stage: string; runId: string; decisionId: string }
  | { type: 'decision-answered'; projectId: string; stage: string; runId: string }
  | { type: 'stage-finished'; projectId: string; stage: string; runId: string }
  | { type: 'stage-failed'; projectId: string; stage: string; runId: string; error: string }
  | { type: 'data-changed'; projectId: string; stage: string }

type Listener = (event: ProjectEvent) => void

// One bus per Node process, kept across Next.js hot reloads.
const globalForBus = globalThis as unknown as { specsoftListeners?: Map<string, Set<Listener>> }
const listeners = (globalForBus.specsoftListeners ??= new Map())

export function publish(event: ProjectEvent): void {
  for (const listener of listeners.get(event.projectId) ?? []) {
    try {
      listener(event)
    } catch {
      // A broken subscriber (e.g. a closed stream) must not stop the stage.
    }
  }
}

/** Returns the unsubscribe function. */
export function subscribe(projectId: string, listener: Listener): () => void {
  let set = listeners.get(projectId)
  if (!set) listeners.set(projectId, (set = new Set()))
  set.add(listener)
  return () => {
    set.delete(listener)
    if (set.size === 0) listeners.delete(projectId)
  }
}
