// Make podcast on a report: Research hands the report to whichever extension provides 'podcast' (Podcast, from its own
// repo), here a stand-in that records what it was asked to make.
import { expect, it } from 'vitest'
import type { Extension } from '@kothar/extension-api'
import { until } from '@kothar/core/test-wait'
import { button, seedRun, start } from './test-core.ts'

type Request = { chatId: string; title: string; text: string; source?: { kind: 'research'; ref: string } }

it('puts Make podcast on a report while an extension makes podcasts, and hands it the report in the run’s space', async () => {
  const made: Request[] = []
  const podcast: Extension = {
    id: 'podcast',
    name: 'Podcast',
    description: 'A stand-in for Podcast.',
    enabledByDefault: true,
    provides: ['podcast'],
    onStart: ({ host }) => host.provide('podcast', { make: (request: Request) => (made.push(request), { id: 'e1' }) }),
  }
  const t = await start([podcast])
  t.handle({ type: 'extension.setEnabled', extensionId: 'podcast', enabled: true })
  const space = t.create('Energy')
  seedRun(t.garage, { id: 'heat', spaceId: space, question: 'Are heat pumps worth it?', phase: 'done', startedAt: '2026-12-01T10:00:00.000Z', report: true })
  const popup = await t.popup(space, { name: 'read', value: { space, run: 'heat' } })
  expect(button(popup, 'Make podcast')).toBeDefined()

  await t.popup(space, { name: 'podcast', value: 'heat' })
  await until(() => made.length === 1)
  expect(made[0]).toMatchObject({ chatId: space, title: 'Are heat pumps worth it?', source: { kind: 'research', ref: 'heat' } })
  expect(made[0]!.text).toContain('The answer.')

  t.handle({ type: 'extension.setEnabled', extensionId: 'podcast', enabled: false })
  await until(() => !t.host().extensionEnabled('podcast'))
  const without = await t.popup(space, { name: 'read', value: { space, run: 'heat' } })
  expect(button(without, 'Make podcast')).toBeUndefined()
})
