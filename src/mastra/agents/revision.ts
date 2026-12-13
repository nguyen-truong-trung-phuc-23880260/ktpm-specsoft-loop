import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S10: turns the judges' points into questions, and the user's answers into card changes. */

export const revisionPlanner = new Agent({
  id: 'revision-planner',
  name: 'Revision planner',
  instructions: loadPrompt('revision-planner'),
  model: () => getModel('generator'),
})

export const patcher = new Agent({
  id: 'patcher',
  name: 'Patcher',
  instructions: loadPrompt('patcher'),
  model: () => getModel('generator'),
})
