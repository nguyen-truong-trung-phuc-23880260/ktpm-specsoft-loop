import { describe, expect, it } from 'vitest'
import { findBrowser, htmlToPdf } from '@/lib/pdf'
import { specHtml } from '@/lib/spec-html'

const SECTIONS = [{ title: 'Summary', markdown: '- **P-1 <img src=x onerror=alert(1)>**: costs "much"\n\n| From | Tasks |\n| --- | --- |\n| F-1 | **none** |' }]

describe('the page the PDF is printed from', () => {
  const html = specHtml('A <b>title</b>', SECTIONS, 'Draft.')

  it('escapes all text and may load nothing', () => {
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<b>')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain(`default-src 'none'`)
    expect(html).toContain('<td class="hole">')
    expect(html).toContain('<h2>1. Summary</h2>')
  })

  it.skipIf(!findBrowser())('is printed to a PDF by an installed browser', async () => {
    const pdf = await htmlToPdf(html)
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    expect(pdf.length).toBeGreaterThan(5000)
  }, 90_000)
})
