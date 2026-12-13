import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S7: breaks the work into milestones and tasks with hour ranges. */
export const planner = new Agent({
  id: 'planner',
  name: 'Planner',
  instructions: loadPrompt('planner'),
  model: () => getModel('generator'),
})
