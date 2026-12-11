import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** Hello-world agent used to check the model wiring. Remove once real agents exist. */
export const helloAgent = new Agent({
  id: 'hello',
  name: 'Hello',
  instructions: loadPrompt('hello'),
  model: () => getModel('fast'),
})
