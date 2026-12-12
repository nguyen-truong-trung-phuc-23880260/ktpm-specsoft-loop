import { promptText } from './scripted-agents'
import { paper } from './memory-related-work'

export const OPRO_TEXT = `Large Language Models as Optimizers. Optimization is ubiquitous. In this work we propose Optimization by PROmpting (OPRO), where the optimizer is a large language model. At each step the LLM generates new solutions from a prompt that contains previously generated solutions with their values. We then evaluate the new solutions and add them to the prompt for the next optimization step. ${'Filler sentence about experiments. '.repeat(40)} Limitations. Our method is limited by the context window, and we do not tune the optimizer prompt for every task. We leave the study of richer feedback for future work.`

export const opro = paper({ title: 'Large Language Models as Optimizers', externalIds: { doi: '10.48550/arxiv.2309.03409', arxiv: '2309.03409' }, authors: ['Chengrun Yang'], year: 2023, abstract: 'Optimization is ubiquitous. We propose OPRO.' })
export const fabricated = paper({ title: 'Self-Healing Prompts for Zero-Hallucination Extraction', externalIds: { doi: '10.9999/fake.2024.001' }, authors: ['Nobody Real'], year: 2024, abstract: 'We achieve zero hallucination.' })
export const noIds = paper({ title: 'Unrelated paper about cooking', abstract: 'Recipes.', externalIds: {} })


export type S3Script = { extraction?: (title: string) => unknown; verdict?: string }

/** Plays the four S3 agents. Returns null for prompts that are not theirs, so it composes with the S1/S2 script. */
export function scriptedS3(options: S3Script = {}) {
  const seen = { extractorPrompts: [] as string[], verifierPrompts: [] as string[] }
  const respond = (promptJson: string): unknown | null => {
    const { system, user } = promptText(promptJson)
    if (system.includes('You are the QUERY PLANNER')) {
      return { queries: [{ text: 'prompt optimization', forCardId: 'c1', why: 'core' }, { text: 'Prompt Optimization', why: 'duplicate' }, { text: 'hallucination extraction', forCardId: 'nope', why: 'problem' }] }
    }
    if (system.includes('You are the SCREENER')) {
      const items = JSON.parse(user.slice(user.indexOf('Papers:\n') + 'Papers:\n'.length)) as { id: string; title: string }[]
      return { results: items.map((i) => ({ id: i.id, relevance: /cooking/.test(i.title) ? 0 : 3, reason: 'scripted' })) }
    }
    if (system.includes('You are the EXTRACTOR')) {
      seen.extractorPrompts.push(user)
      const title = /Paper: (.*)/.exec(user)![1]
      return options.extraction ? options.extraction(title) : {
        whatItDid: { text: 'It uses a language model as the optimizer, feeding earlier solutions and their scores back in the prompt.', quote: 'the optimizer is a large language model. At each step the LLM generates new solutions from a prompt that contains previously generated solutions with their values' },
        feedbackUsed: { text: 'Scores of earlier solutions are shown in the prompt.', quote: 'previously generated solutions with their values' },
        openProblem: { text: 'The authors name the context window as a limit.', quote: 'Our method is limited by the context window, and we do not tune the optimizer prompt for every task.' },
      }
    }
    if (system.includes('You are the VERIFIER')) {
      seen.verifierPrompts.push(user)
      const checks = JSON.parse(user.slice(user.indexOf('Checks:\n') + 'Checks:\n'.length)) as { id: string }[]
      return { checks: checks.map((c) => ({ id: c.id, verdict: options.verdict ?? 'SUPPORTS', rationale: 'scripted' })) }
    }
    return null
  }
  return { respond, seen }
}
