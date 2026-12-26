// Where a run's report is saved: an artifact while Artifacts is on for the space, else a note while Notes is, else a file
// in the space's chat folder (always, in Home). It never goes over something else: a title that's taken gets a number, and only an artifact
// that still is, word for word, what an earlier run of the same question saved is updated (Artifacts keeps the version
// before).
import type { ExtensionHost } from '@kothar/extension-api'
import type { ReportPlace, Run, Store } from './store.ts'
import { titleOf } from './title.ts'

// A title's length with room for a number after it: an artifact's or a note's is at most 80 letters.
const MAX_TITLE = 70
const MAX_DESCRIPTION = 200
const MAX_TRIES = 100

type Listed = { name: string; title: string; version: number }
type Report = { markdown: string; description: string }

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const same = (a: string, b: string) => a.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim() === b.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim()

const cut = (text: string, max: number) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…` : line
}

// The title, then with a number after it: "Hosting", "Hosting 2", "Hosting 3"…, leaving out those taken.
function* titlesFor(base: string, taken: (title: string) => boolean) {
  for (let i = 1; i <= MAX_TRIES; i++) {
    const title = i === 1 ? base : `${base} ${i}`
    if (!taken(title)) yield title
  }
}

export function reportSaver(host: ExtensionHost, store: Pick<Store, 'list' | 'readReport'>) {
  // What a tool answers, or nothing while its extension is off for the space. Any other failure is a real one.
  const ask = async <T>(run: Run, tool: string, input: Record<string, unknown>): Promise<T | undefined> => {
    try {
      return (await host.callTool(run.spaceId, tool, input)) as T
    } catch (error) {
      if (messageOf(error).startsWith(`No tool "${tool}" is on for `)) return undefined
      throw error
    }
  }

  // The artifact an earlier run of this question saved, if nobody changed it since. Runs saved before 1.0.4 kept its
  // title alone, and always made a first version.
  const earlierOf = async (run: Run, artifacts: Listed[], markdown: string) => {
    for (const before of store.list(run.spaceId)) {
      const place = before.report
      if (before.id === run.id || place?.kind !== 'artifact' || !same(before.question, run.question)) continue
      const artifact = artifacts.find((a) => a.name === place.ref) ?? artifacts.find((a) => place.version === undefined && same(a.title, place.ref))
      const saved = store.readReport(before.spaceId, before.id)
      if (!artifact || !saved || artifact.version !== (place.version ?? 1)) continue
      // read_artifact gives a line about it, a blank one, then its content.
      const text = await ask<string>(run, 'read_artifact', { artifact: artifact.name })
      if (typeof text !== 'string' || text.slice(text.indexOf('\n\n') + 2) !== saved) continue
      return { artifact, unchanged: saved === markdown }
    }
    return undefined
  }

  const asArtifact = async (run: Run, { markdown, description }: Report): Promise<ReportPlace | undefined> => {
    const artifacts = await ask<Listed[]>(run, 'list_artifacts', {})
    if (!artifacts) return undefined
    const earlier = await earlierOf(run, artifacts, markdown)
    if (earlier) {
      const { artifact, unchanged } = earlier
      const now = unchanged ? artifact : await ask<Listed>(run, 'update_artifact', { artifact: artifact.name, content: markdown, change: 'Researched again' })
      if (now) return { kind: 'artifact', title: now.title, ref: now.name, version: now.version }
    }
    const base = cut(titleOf(run.question), MAX_TITLE)
    for (const title of titlesFor(base, (t) => artifacts.some((a) => same(a.title, t)))) {
      try {
        const made = await ask<Listed>(run, 'create_artifact', { title, type: 'markdown', content: markdown, description })
        return made && { kind: 'artifact', title: made.title, ref: made.name, version: made.version }
      } catch (error) {
        // Someone took the title meanwhile: the next one.
        if (!(await ask<Listed[]>(run, 'list_artifacts', {}))?.some((a) => same(a.title, title))) throw error
      }
    }
    throw new Error('no free title for it')
  }

  const asNote = async (run: Run, { markdown, description }: Report): Promise<ReportPlace | undefined> => {
    const notes = await ask<{ name: string; path?: string }[]>(run, 'list_notes', {})
    if (!notes) return undefined
    const fileOf = (path = '') => path.split(/[\\/]/).at(-1)!.replace(/\.md$/i, '')
    const base = cut(titleOf(run.question.replace(/[\\/:*?"<>|#^[\]]/g, ' ')), MAX_TITLE)
    let refused: unknown
    for (const name of titlesFor(base, (t) => notes.some((n) => same(n.name, t) || same(fileOf(n.path), t)))) {
      try {
        const made = await ask<{ saved: { name: string } }>(run, 'write_note', { name, body: markdown, description, scope: 'space' })
        return made && { kind: 'note', title: made.saved.name, ref: made.saved.name }
      } catch (error) {
        // Another note's file would be shared: the next name.
        if (!/pick another name/.test(messageOf(error))) throw error
        refused = error
      }
    }
    throw refused ?? new Error('no free name for it')
  }

  const save = async (run: Run, report: Report): Promise<ReportPlace> => {
    const failed: string[] = []
    // Home isn't a space: it keeps no artifacts, and a note made there would show in every space.
    const places = host.chat(run.spaceId)?.keepsContext ? ([['Artifacts', asArtifact], ['Notes', asNote]] as const) : []
    for (const [where, put] of places) {
      try {
        const place = await put(run, report)
        if (place) return { ...place, ...(failed.length && { instead: failed.join(' ') }) }
      } catch (error) {
        failed.push(`${where} couldn’t save it: ${messageOf(error).replace(/[.\s]*$/, '')}.`)
      }
    }
    const name = `research/${run.id}.md`
    const storage = host.chatStorage(run.spaceId)
    storage.write(name, report.markdown)
    return { kind: 'file', title: titleOf(run.question), ref: `${storage.dir}/${name}`, ...(failed.length && { instead: failed.join(' ') }) }
  }

  // One report at a time, so two runs that end together never pick the same title.
  let last: Promise<unknown> = Promise.resolve()
  return (run: Run, markdown: string, summary: string): Promise<ReportPlace> => {
    const next = last.then(() => save(run, { markdown, description: cut(summary, MAX_DESCRIPTION) }))
    last = next.catch(() => {})
    return next
  }
}
