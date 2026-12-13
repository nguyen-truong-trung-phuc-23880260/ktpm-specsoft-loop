import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S6: offers technology options for each area that needs a choice. */
export const techAdvisor = new Agent({
  id: 'tech-advisor',
  name: 'Technology advisor',
  instructions: loadPrompt('tech-advisor'),
  model: () => getModel('generator'),
})
