import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S5: writes testable requirements for a feature, and the quality requirements. */
export const requirementWriter = new Agent({
  id: 'requirement-writer',
  name: 'Requirement writer',
  instructions: loadPrompt('requirement-writer'),
  model: () => getModel('generator'),
})
