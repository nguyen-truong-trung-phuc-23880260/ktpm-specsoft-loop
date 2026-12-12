import { useSyncExternalStore } from 'react'

const subscribe = () => () => {}

/** False while rendering on the server, true in the browser. React Flow measures the DOM, so it waits for this. */
export function useMounted(): boolean {
  return useSyncExternalStore(subscribe, () => true, () => false)
}
