import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S7: proposes ways to shrink a plan that does not fit; code computes their numbers. */
export const planAdvisor = new Agent({
  id: 'plan-advisor',
  name: 'Plan advisor',
  instructions: loadPrompt('plan-advisor'),
  model: () => getModel('generator'),
})
