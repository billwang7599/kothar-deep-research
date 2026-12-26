// Where reports are saved, with stand-ins for Artifacts and Notes that keep the rules of the released ones: an artifact's
// title is refused once taken, and a note of the same name is replaced.
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import type { ExtensionHost, ExtensionStorage } from '@kothar/extension-api'
import { openResearch } from './run.ts'
import { openStore, type Run } from './store.ts'

type Artifact = { name: string; title: string; versions: string[] }

function setup({ artifacts, notes, home }: { artifacts?: true | string; notes?: true; home?: true }) {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-research-place-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const storageAt = (at: string) =>
    ({
      dir: at,
      read: (name: string) => {
        try {
          return readFileSync(join(at, name), 'utf8')
        } catch {
          return undefined
        }
      },
      write: (name: string, text: string) => {
        mkdirSync(dirname(join(at, name)), { recursive: true })
        writeFileSync(join(at, name), text)
      },
      list: () => [...ids].map((id) => ({ name: `${id}.json` })),
      remove: () => {},
    }) as unknown as ExtensionStorage
  const ids = new Set<string>()
  const made: Artifact[] = []
  const written = new Map<string, string>()
  const listed = (a: Artifact) => ({ name: a.name, title: a.title, type: 'markdown', version: a.versions.length })
  const tools: Record<string, (input: any) => unknown> = {
    ...(artifacts && {
      list_artifacts: () => made.map(listed),
      create_artifact: ({ title, content }) => {
        if (home) throw new Error('Artifacts belong to a space, and this chat keeps none; make it in a space')
        if (typeof artifacts === 'string') throw new Error(artifacts)
        if (made.some((a) => a.title.toLowerCase() === title.toLowerCase())) throw new Error(`This space already has an artifact titled "${title}"`)
        const artifact = { name: `a-${made.length + 1}`, title, versions: [content] }
        made.push(artifact)
        return listed(artifact)
      },
      update_artifact: ({ artifact, content }) => {
        const found = made.find((a) => a.name === artifact)!
        found.versions.push(content)
        return listed(found)
      },
      read_artifact: ({ artifact }) => {
        const found = made.find((a) => a.name === artifact)!
        return `${found.title} (${found.name}, markdown), v${found.versions.length} of ${found.versions.length}\n\n${found.versions.at(-1)}`
      },
    }),
    ...(notes && {
      list_notes: () => [...written.keys()].map((name) => ({ name, path: `/notes/${name}.md` })),
      write_note: ({ name, body }) => {
        if (home) throw new Error('Home has no space of its own; save the note for all spaces')
        written.set([...written.keys()].find((n) => n.toLowerCase() === name.toLowerCase()) ?? name, body)
        return { saved: { name } }
      },
    }),
  }
  const space = storageAt(join(dir, 'chat'))
  const host = {
    now: () => new Date((clock += 1000)),
    refresh: () => {},
    chat: () => ({ id: 'space', keepsContext: !home }),
    chatStorage: () => space,
    async callTool(_chat: string, name: string, input: unknown) {
      if (!tools[name]) throw new Error(`No tool "${name}" is on for Space`)
      return tools[name]!(input)
    },
  } as unknown as ExtensionHost
  const store = openStore({ own: storageAt(join(dir, 'own')), space: () => space, every: () => [] })
  // Every run finds something of its own, by its id, so no two reports are alike.
  const pageOf = (runId: string) => `Finding of ${runId} is the exact sentence on the page.`
  const engine = openResearch({
    host,
    store: { ...store, save: (run: Run) => (ids.add(run.id), store.save(run)) },
    complete: async () => {
      throw new Error('no model')
    },
    fetchPage: async (url) => ({ body: pageOf(new URL(url).pathname.slice(1)), contentType: 'text/plain' }),
    investigate: async ({ id }) => ({ reply: JSON.stringify({ findings: [{ claim: `Found by ${id}`, quote: pageOf(id), url: `https://a.example/${id}`, title: 'A' }] }) }),
    changed: () => {},
  })
  let clock = Date.parse('2026-12-01T10:00:00.000Z')
  const research = async (question = 'Hosting?') => {
    const run = engine.create({ chatId: 'space', spaceId: 'space', question, depth: 'quick', limits: { parallel: 1, workers: 1, sources: 5, rounds: 0 } })
    const outcome = await engine.execute(run.id, { askFirst: false })
    return { run, outcome, place: outcome.report!, text: store.readReport('space', run.id)! }
  }
  return { research, made, written, store }
}

it('never saves a report over the user’s own note', async () => {
  const t = setup({ notes: true })
  t.written.set('Hosting', 'mine')
  const { place, text } = await t.research()
  expect(t.written.get('Hosting')).toBe('mine')
  expect(place).toEqual({ kind: 'note', title: 'Hosting 2', ref: 'Hosting 2' })
  expect(t.written.get('Hosting 2')).toBe(text)
  // Nor over its own earlier report, which a note keeps no older version of.
  await t.research()
  expect([...t.written.keys()]).toEqual(['Hosting', 'Hosting 2', 'Hosting 3'])
  expect(t.written.get('Hosting 2')).toBe(text)
})

it('takes a free title when an artifact has the one it wants, and leaves notes alone', async () => {
  const t = setup({ artifacts: true, notes: true })
  t.made.push({ name: 'mine', title: 'Hosting?', versions: ['mine'] })
  t.written.set('Hosting', 'mine')
  const { place } = await t.research()
  expect(place).toEqual({ kind: 'artifact', title: 'Hosting? 2', ref: 'a-2', version: 1 })
  expect(t.made[0]!.versions).toEqual(['mine'])
  expect([...t.written]).toEqual([['Hosting', 'mine']])
})

it('updates the artifact an earlier run of the same question saved, until someone changes it', async () => {
  const t = setup({ artifacts: true })
  const first = await t.research()
  const second = await t.research(' hosting? ')
  expect(second.place).toMatchObject({ ref: first.place.ref, version: 2 })
  expect(t.made).toHaveLength(1)
  expect(t.made[0]!.versions).toEqual([first.text, second.text])
  // Edited by the user or an agent since: that stays as it is, and the new report goes beside it.
  t.made[0]!.versions.push('edited')
  const third = await t.research()
  expect(third.place).toMatchObject({ title: 'Hosting? 2', version: 1 })
  expect(t.made[0]!.versions.at(-1)).toBe('edited')
  // Another question never updates it.
  await t.research('Hosting costs?')
  expect(t.made.map((a) => a.title)).toEqual(['Hosting?', 'Hosting? 2', 'Hosting costs?'])
})

it('knows the artifact a run from before 1.0.4 saved, which kept its title alone', async () => {
  const t = setup({ artifacts: true })
  const { run, text } = await t.research()
  t.store.save({ ...run, report: { kind: 'artifact', title: 'Hosting?', ref: 'Hosting?' } })
  const again = await t.research()
  expect(t.made).toHaveLength(1)
  expect(t.made[0]!.versions).toEqual([text, again.text])
})

it('saves elsewhere when Artifacts fails, and says why', async () => {
  const t = setup({ artifacts: 'The disk is full', notes: true })
  const { place } = await t.research()
  expect(place).toEqual({ kind: 'note', title: 'Hosting', ref: 'Hosting', instead: 'Artifacts couldn’t save it: The disk is full.' })
})

it('is a file in Home, which has no space for artifacts or notes, without calling that a failure', async () => {
  const t = setup({ artifacts: true, notes: true, home: true })
  const { place } = await t.research()
  expect(place).toMatchObject({ kind: 'file', title: 'Hosting?' })
  expect(place.instead).toBeUndefined()
  expect(t.written.size).toBe(0)
})

it('gives two reports that end together a title each', async () => {
  const t = setup({ notes: true })
  const [a, b] = await Promise.all([t.research(), t.research()])
  expect(new Set([a.place.title, b.place.title])).toEqual(new Set(['Hosting', 'Hosting 2']))
})
