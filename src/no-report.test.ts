// A run with no report says why, in its card, its page and its row, and offers Run again.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import type { ClientMessage } from '@kothar/core/shared'
import { until } from '@kothar/core/test-wait'
import { reportFor } from './index.ts'
import { button, nodeOf, nodes, seedRun, start, texts } from './test-core.ts'

const QUESTION = 'Which hosted search fits 20k products?'

async function space(record: Record<string, unknown>) {
  const core = await start()
  const site = core.create('Site')
  const dir = join(core.garage, 'chats', site, 'deep-research')
  seedRun(core.garage, { id: 'old', spaceId: site, question: QUESTION, phase: 'done', startedAt: '2026-11-28T10:00:00.000Z' })
  const file = join(dir, 'old.json')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...record }))
  const act = (action: { name: string; value?: unknown }) =>
    core.handle({ type: 'extension.noteView.action', chatId: site, extension: 'deep-research', noteView: 'run', key: 'old', action } as ClientMessage)
  const card = async (): Promise<ExtensionView> => {
    await core.handle({ type: 'extension.noteView.get', chatId: site, extension: 'deep-research', noteView: 'run', key: 'old' })
    const drawn = core.messages.findLast((m) => m.type === 'extension.noteView' && m.key === 'old')
    if (drawn?.type !== 'extension.noteView' || !drawn.view) throw new Error('no card')
    return drawn.view
  }
  // Its page: Show evidence in the card's menu, then Report.
  const page = async () => {
    await act({ name: 'report' })
    return core.dock(site)
  }
  const row = async () => nodeOf(await core.popup(site), 'list')!.items.find((i) => i.key === `${site}/old`)!
  const runs = () => readdirSync(dir).filter((f) => f.endsWith('.json'))
  return { ...core, site, card, page, row, runs }
}
const badges = (view: ExtensionView) => nodes(view).flatMap((n) => (n.type === 'badge' ? [n.text] : []))

it('says a run found nothing, with Run again and no report to open', async () => {
  const t = await space({})
  const card = await t.card()
  expect(badges(card)).toEqual(['Found nothing'])
  expect(texts(card)).toContain('Its subagents found nothing they could quote, so there’s no report. Try again, or ask it another way.')
  expect(button(card, 'Open report')).toBeUndefined()
  expect(button(card, 'Run again')).toMatchObject({ variant: 'primary' })
  const row = await t.row()
  expect(row).toMatchObject({ dot: 'warning', detail: expect.stringMatching(/^Found nothing · /), action: { name: 'open' }, button: { label: 'Run again' } })
  const page = await t.page()
  expect(badges(page)).toEqual(['Found nothing'])
  expect(button(page, 'Run again')).toBeDefined()
})

it('still opens an empty report an older version saved', async () => {
  const t = await space({ summary: 'No finding could be backed by a quote from its source.', report: { kind: 'artifact', title: 'Hosted search', ref: 'hosted-search', version: 1 } })
  writeFileSync(join(t.garage, 'chats', t.site, 'deep-research', 'old.md'), `# ${QUESTION}\n\nNo finding could be backed by a quote from its source.`)
  expect(button(await t.card(), 'Open report')).toBeDefined()
  expect(await t.row()).toMatchObject({ action: { name: 'read' } })
  expect(nodeOf(await t.page(), 'markdown')!.text).toContain('No finding could be backed')
})

it('says on a failed run’s page why it failed, and Run again there goes on with the new run', async () => {
  const error = 'Nothing in the Searching model list can run. Add a model or turn its engine on in Settings → Engines → Models.'
  const t = await space({ phase: 'failed', error })
  const page = await t.page()
  expect(badges(page)).toEqual(['Failed'])
  expect(nodeOf(page, 'heading')).toMatchObject({ text: QUESTION })
  expect(texts(page)).toContain(error)
  expect(nodeOf(page, 'link')).toMatchObject({ url: 'kothar:settings/models' })
  t.handle({ type: 'extension.panel.action', chatId: t.site, extension: 'deep-research', panel: 'report', action: button(page, 'Run again')!.action } as ClientMessage)
  await until(() => t.runs().length === 2)
  expect(texts(await t.dock(t.site))).not.toContain(error)
})

it('says why for a stopped and a cancelled run too', async () => {
  const stopped = await space({ phase: 'stopped', partial: 'You stopped it.' })
  expect(texts(await stopped.page())).toContain('You stopped it. Nothing had been found yet.')
  const cancelled = await space({ phase: 'cancelled' })
  expect(texts(await cancelled.page())).toContain('It ended before any research ran.')
})

it('tells the agent there’s no report', () => {
  const text = reportFor({ status: 'nothing', question: QUESTION, run: 'r1', summary: 'Its subagents found nothing they could quote, so there’s no report.' }, { id: 'r1', question: QUESTION })
  expect(text).toContain('It finished with no report. Its subagents found nothing they could quote')
  expect(text).not.toContain('where the report is')
})
