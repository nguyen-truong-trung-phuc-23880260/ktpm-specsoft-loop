import { createMastra } from './create'

export { createMastra }

/** The instance used by the app and by Mastra Studio (`mastra dev` looks for this export). */
export const mastra = createMastra()
