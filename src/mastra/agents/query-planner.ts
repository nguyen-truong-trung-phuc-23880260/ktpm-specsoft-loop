import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S3: Step 3: decides what to search for. */
export const queryPlanner = new Agent({
  id: 'query-planner',
  name: 'QUERY PLANNER',
  instructions: loadPrompt('query-planner'),
  model: () => getModel('generator'),
})
