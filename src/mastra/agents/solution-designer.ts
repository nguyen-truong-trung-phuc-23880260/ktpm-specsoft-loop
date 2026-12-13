import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S6: designs the components, data, interfaces and screens the requirements need. */
export const solutionDesigner = new Agent({
  id: 'solution-designer',
  name: 'Solution designer',
  instructions: loadPrompt('solution-designer'),
  model: () => getModel('generator'),
})
