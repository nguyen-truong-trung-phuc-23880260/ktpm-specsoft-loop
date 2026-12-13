import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { UnavailableError } from '@/db/repo/errors'

/** HTML to PDF with a Chrome or Edge that is installed, run headless. `PDF_BROWSER` names another one. */

const run = promisify(execFile)

const PLACES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
]

export function findBrowser(): string | null {
  if (process.env.PDF_BROWSER) return process.env.PDF_BROWSER
  return PLACES.find((path) => existsSync(/* turbopackIgnore: true */ path)) ?? null
}

export async function htmlToPdf(html: string): Promise<Buffer> {
  const browser = findBrowser()
  if (!browser) {
    throw new UnavailableError('A PDF needs Chrome or Edge on the server (or PDF_BROWSER in .env). Export Markdown instead, or print the spec page.')
  }
  const dir = await mkdtemp(join(tmpdir(), 'specsoft-pdf-'))
  try {
    const page = join(dir, 'spec.html')
    const out = join(dir, 'spec.pdf')
    await writeFile(page, html, 'utf8')
    await run(
      browser,
      ['--headless=new', '--disable-gpu', '--no-first-run', '--no-pdf-header-footer', `--user-data-dir=${join(dir, 'profile')}`, `--print-to-pdf=${out}`, pathToFileURL(page).href],
      { timeout: 60_000 },
    )
    return await readFile(out)
  } catch (error) {
    console.error('Printing the PDF failed:', error)
    throw new UnavailableError('The browser could not print the PDF. Export Markdown instead, or print the spec page.')
  } finally {
    // The browser may still hold its profile for a moment; a leftover temp folder is harmless.
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {})
  }
}
