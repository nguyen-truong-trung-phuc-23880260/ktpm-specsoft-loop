import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S4: gives every feature a priority with a reason. */
export const scopePlanner = new Agent({
  id: 'scope-planner',
  name: 'Scope planner',
  instructions: loadPrompt('scope-planner'),
  model: () => getModel('generator'),
})
