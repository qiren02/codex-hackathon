import { readFileSync } from 'node:fs'

const document = readFileSync(new URL('../docs/05-shared-contract-draft.md', import.meta.url), 'utf8')

export function contractExample(heading) {
  const section = document.indexOf(heading)
  const match = section < 0 ? null : document.slice(section).match(/```json\r?\n([\s\S]*?)```/)
  if (!match) throw new Error(`No JSON example under ${heading}`)
  return JSON.parse(match[1])
}
