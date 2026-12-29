import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const MAIN_DIR = join(process.cwd(), 'src', 'main')

/** Repo-relative POSIX path on every OS (`relative()` yields backslashes on Windows). */
function repoPath(file: string): string {
  return relative(process.cwd(), file).split(sep).join('/')
}

/**
 * Markers that prove an IPC registration validates its sender before doing work.
 * Every entry corresponds to a helper that checks `event.sender === win.webContents`
 * and `event.senderFrame === win.webContents.mainFrame` (or, for `updateWindow.ts`,
 * the update popup's own main frame).
 */
const GUARD_MARKERS: readonly RegExp[] = [
  /\bassertPrimaryWindowSender\s*\(/,
  /\bisPrimaryWindowSender\s*\(/,
  /\bassertAttachedWindowSender\s*\(/,
  /\bisAttachedWindowSender\s*\(/,
  /\bmanagerFor\s*\(\s*event\s*\)/,
  /\bassertMainFrameSender\s*\(/,
  /\bassertPeerSyncDesktopWindow\s*\(/,
  /\bassertDesktopSender\s*\(/,
  /\bassertPrimarySender\s*\(/,
  /\bassertPrimaryWindow\s*\(/,
  /\bassertTrayDesktopSender\s*\(/,
  /\bisTrayDesktopSender\s*\(/,
  /\bisPeerInviteDeepLinkSender\s*\(/,
  /\bisPrimaryMainFrameSender\s*\(/,
  /\bisMainFrameSender\s*\(/,
  /\bassertUpdateWindowSender\s*\(/,
  /\bguard\s*\(\s*event\s*\)/,
  /Desktop window required/,
  /event\.senderFrame\s*!==\s*\w+\.mainFrame/
]

/** The only module permitted to guard against a non-primary window (the update popup itself). */
const SECONDARY_WINDOW_EXCEPTION_FILES = new Set(['src/main/updateWindow.ts'])

function listSourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...listSourceFiles(full))
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(full)
    }
  }
  return out
}

const REGEX_PRECEDING_CHARS = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^'])
const REGEX_PRECEDING_WORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'throw', 'else', 'do', 'yield', 'await'])

function isRegexStart(source: string, slashIndex: number): boolean {
  let j = slashIndex - 1
  while (j >= 0 && /\s/.test(source[j]!)) j--
  if (j < 0) return true
  const prev = source[j]!
  if (REGEX_PRECEDING_CHARS.has(prev)) return true
  if (/[A-Za-z_$]/.test(prev)) {
    let start = j
    while (start > 0 && /[\w$]/.test(source[start - 1]!)) start--
    return REGEX_PRECEDING_WORDS.has(source.slice(start, j + 1))
  }
  return false
}

/** Return the index just past the matching `)` for the `(` at `openIndex`, skipping strings, regexes, and comments. */
function findMatchingParen(source: string, openIndex: number): number {
  let depth = 0
  let i = openIndex
  while (i < source.length) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === '/' && next === '/') {
      const nl = source.indexOf('\n', i)
      i = nl === -1 ? source.length : nl + 1
      continue
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end === -1 ? source.length : end + 2
      continue
    }
    if (ch === '/' && isRegexStart(source, i)) {
      i++
      let inClass = false
      while (i < source.length) {
        const c = source[i]
        if (c === '\\') {
          i += 2
          continue
        }
        if (c === '[') inClass = true
        else if (c === ']') inClass = false
        else if (c === '/' && !inClass) {
          i++
          break
        } else if (c === '\n') {
          break
        }
        i++
      }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      i++
      while (i < source.length) {
        if (source[i] === '\\') {
          i += 2
          continue
        }
        if (source[i] === quote) {
          i++
          break
        }
        i++
      }
      continue
    }
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) return i + 1
    }
    i++
  }
  throw new Error(`Unbalanced parentheses starting at index ${openIndex}`)
}

/** Extract the body of a same-file `const <name> = (...) => { ... }` or `function <name>(...) { ... }`. */
function resolveIdentifierBody(source: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const patterns = [
    new RegExp(`\\b(?:(?:const|let|var)\\s+)?${escaped}\\s*(?::[^=;]+)?=\\s*(?:async\\s*)?(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)\\s*(?::[^=]+)?=>\\s*\\{`),
    new RegExp(`\\bfunction\\s+${escaped}\\s*\\([^)]*\\)\\s*(?::[^{]+)?\\{`)
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(source)
    if (!match) continue
    const braceStart = match.index + match[0].length - 1
    let depth = 0
    for (let i = braceStart; i < source.length; i++) {
      if (source[i] === '{') depth++
      else if (source[i] === '}') {
        depth--
        if (depth === 0) return source.slice(braceStart, i + 1)
      }
    }
  }
  return null
}

interface Registration {
  file: string
  line: number
  kind: 'handle' | 'on'
  callText: string
  guarded: boolean
}

function findRegistrations(file: string, source: string): Registration[] {
  const results: Registration[] = []
  const pattern = /\bipcMain\.(handle|on)\s*\(/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source)) !== null) {
    const openIndex = match.index + match[0].length - 1
    const end = findMatchingParen(source, openIndex)
    const callText = source.slice(match.index, end)
    const line = source.slice(0, match.index).split('\n').length

    let guarded = GUARD_MARKERS.some((marker) => marker.test(callText))
    if (!guarded) {
      // `ipcMain.on(CHANNEL, namedListener)` — resolve the listener definition in the same file.
      const argsText = source.slice(openIndex + 1, end - 1)
      const comma = argsText.indexOf(',')
      const secondArg = comma === -1 ? '' : argsText.slice(comma + 1).trim()
      if (/^[A-Za-z_$][\w$]*$/.test(secondArg)) {
        const body = resolveIdentifierBody(source, secondArg)
        if (body && GUARD_MARKERS.some((marker) => marker.test(body))) guarded = true
      }
    }
    results.push({ file, line, kind: match[1] as 'handle' | 'on', callText, guarded })
  }
  return results
}

describe('structural guard: every main-process IPC registration validates its sender', () => {
  const files = listSourceFiles(MAIN_DIR)
  const allRegistrations = files.flatMap((file) =>
    findRegistrations(repoPath(file), readFileSync(file, 'utf8'))
  )

  it('finds IPC registrations across the main process (sanity check that the scanner works)', () => {
    expect(allRegistrations.length).toBeGreaterThan(150)
    expect(new Set(allRegistrations.map((r) => r.file)).size).toBeGreaterThanOrEqual(38)
  })

  it('has zero unguarded ipcMain.handle / ipcMain.on registrations', () => {
    const unguarded = allRegistrations
      .filter((r) => !r.guarded)
      .map((r) => `${r.file}:${r.line} ipcMain.${r.kind}(${r.callText.slice(0, 120).replace(/\s+/g, ' ')}...)`)
    expect(unguarded, `Unguarded IPC registrations found:\n${unguarded.join('\n')}`).toEqual([])
  })

  it('restricts secondary-window guards to the update popup module only', () => {
    const secondary = files
      .map((file) => repoPath(file))
      .filter((file) => readFileSync(join(process.cwd(), file), 'utf8').includes('assertUpdateWindowSender'))
    expect(secondary.sort()).toEqual([...SECONDARY_WINDOW_EXCEPTION_FILES].sort())
  })

  it('flags synthetic unguarded handlers (inline, _event-ignoring, and named listeners) and accepts guarded ones', () => {
    const sample = `
      ipcMain.handle('evil:inline', async () => doSecretThing())
      ipcMain.handle('evil:ignored', async (_event, key) => readSecret(key))
      const onEvil = (event: IpcMainEvent, payload: unknown) => { apply(payload) }
      ipcMain.on('evil:named', onEvil)
      ipcMain.handle('good:shared', async (event, key) => {
        assertPrimaryWindowSender(event, getWindow)
        return readSecret(key)
      })
      const onGood = (event: IpcMainEvent) => { if (!isPrimaryWindowSender(event, getWindow)) return }
      ipcMain.on('good:named', onGood)
    `
    const found = findRegistrations('sample.ts', sample)
    expect(found.map((r) => r.guarded)).toEqual([false, false, false, true, true])
  })
})
