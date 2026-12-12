import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S2: breaks the confirmed idea into typed cards. */
export const decomposer = new Agent({
  id: 'decomposer',
  name: 'Decomposer',
  instructions: loadPrompt('decomposer'),
  model: () => getModel('generator'),
})
