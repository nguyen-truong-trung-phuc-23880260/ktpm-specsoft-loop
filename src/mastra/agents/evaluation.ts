import { Agent } from '@mastra/core/agent'
import { getModel, type ModelRole } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** Agents of the evaluation: the writers of the two baselines and the ones that score a finished spec. */
const agent = (id: string, name: string, role: ModelRole) =>
  new Agent({ id, name, instructions: loadPrompt(id), model: () => getModel(role) })

export const baselineWriter = agent('baseline-single-shot', 'Single-shot writer', 'generator')
export const researchWriter = agent('baseline-research', 'Research writer', 'generator')
export const specExtractor = agent('spec-extractor', 'Spec extractor', 'evaluator')
export const intentJudge = agent('intent-judge', 'Intent judge', 'evaluator')
export const developer = agent('developer', 'Developer', 'evaluator')
