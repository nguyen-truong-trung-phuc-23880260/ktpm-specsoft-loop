import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S4: proposes directions, naming the research cells each statement rests on. */
export const opportunityFinder = new Agent({
  id: 'opportunity-finder',
  name: 'Opportunity finder',
  instructions: loadPrompt('opportunity-finder'),
  model: () => getModel('generator'),
})
