import type { RenderedSection } from '@/domain/render-spec'

/**
 * The spec text that is scored. The decision history is left out: it says who answered what, which
 * no baseline has, so it would tell the judges and raters which pipeline wrote the spec.
 */
export function specText(sections: RenderedSection[]): string {
  return sections
    .filter((s) => s.title !== 'Decision history')
    .map((s, i) => `## ${i + 1}. ${s.title}\n\n${s.markdown}`)
    .join('\n\n')
}
