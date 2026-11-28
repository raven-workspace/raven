// Writes THIRD_PARTY_NOTICES, the licences of everything Raven ships that it didn't write, and
// fails when a dependency's licence is missing or not on the allow-list.
//
//   npm run notices             rewrite THIRD_PARTY_NOTICES
//   npm run notices -- --check  fail if it is out of date (CI)
//
// Three sources, one allow-list (`accepted` in src-tauri/about.toml):
// - Rust crates: cargo-about, for the shipped targets, with the `terminal` feature so libghostty-vt
//   and portable-pty are listed before the terminal ships. Offline, so the output depends only on
//   Cargo.lock and not on what GitHub serves that day.
// - npm packages: every package in package-lock.json that isn't a dev dependency, with the licence
//   files inside the package.
// - third-party/built-in.json: C and Zig libraries that crates compile from source, and fonts.
//
// Needs cargo-about at CARGO_ABOUT_VERSION (`cargo install --locked cargo-about --features cli
// --version <it>`) and an installed node_modules (`npm ci`).
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const CARGO_ABOUT_VERSION = '0.9.3'
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outFile = join(root, 'THIRD_PARTY_NOTICES')
const check = process.argv.includes('--check')

// ---- The allow-list ----

/** `accepted` from about.toml, in its order: the order also sets which licence of an OR is named. */
function readAccepted() {
  const toml = readFileSync(join(root, 'src-tauri/about.toml'), 'utf8')
  const body = /^accepted = \[([\s\S]*?)^\]/m.exec(toml)
  if (!body) throw new Error('src-tauri/about.toml: no `accepted = [...]` list')
  return [...body[1].replace(/#.*$/gm, '').matchAll(/"([^"]+)"/g)].map((m) => m[1])
}

/** Parses an SPDX expression into a tree of { and | or: [...] } and { id } leaves. */
export function parseSpdx(expr) {
  const tokens = expr.replace(/[()]/g, ' $& ').trim().split(/\s+/)
  let i = 0
  const peek = () => tokens[i]
  const fail = () => { throw new Error(`can't read the licence expression "${expr}"`) }
  function atom() {
    const t = tokens[i++]
    if (t === '(') {
      const e = or()
      if (tokens[i++] !== ')') fail()
      return e
    }
    if (!t || /^(AND|OR|WITH|\))$/i.test(t)) fail()
    if (peek()?.toUpperCase() === 'WITH') {
      i++
      const exception = tokens[i++]
      if (!exception) fail()
      return { id: `${t} WITH ${exception}` }
    }
    return { id: t }
  }
  function and() {
    const parts = [atom()]
    while (peek()?.toUpperCase() === 'AND') { i++; parts.push(atom()) }
    return parts.length === 1 ? parts[0] : { and: parts }
  }
  function or() {
    const parts = [and()]
    while (peek()?.toUpperCase() === 'OR') { i++; parts.push(and()) }
    return parts.length === 1 ? parts[0] : { or: parts }
  }
  const tree = or()
  if (i !== tokens.length) fail()
  return tree
}

/** The licences an expression is used under: each AND needs all, each OR the earliest-listed one. Null if none fits. */
export function chooseLicences(tree, list) {
  if (tree.id) return list.includes(tree.id) ? [tree.id] : null
  if (tree.and) {
    const all = tree.and.map((t) => chooseLicences(t, list))
    return all.some((c) => c === null) ? null : [...new Set(all.flat())]
  }
  const options = tree.or.map((t) => chooseLicences(t, list)).filter((c) => c !== null)
  if (options.length === 0) return null
  const rank = (c) => Math.max(...c.map((id) => list.indexOf(id)))
  return options.reduce((best, c) => (rank(c) < rank(best) ? c : best))
}

// ---- One run: the licence problems it finds, and each licence text once ----

function normalise(text) {
  return text.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/^\n+|\s+$/g, '')
}

/** What one run collects, checked against the `accepted` allow-list. */
export function createRun(accepted) {
  const problems = []
  const texts = new Map() // normalised text -> { licence, text }, shared by every entry with that text
  return {
    problems,
    texts,
    /** The licences `expr` is used under, or null with a problem recorded against `who`. */
    acceptedLicences(who, expr) {
      if (typeof expr !== 'string' || expr.trim() === '') {
        problems.push(`${who}: no licence`)
        return null
      }
      let chosen
      try {
        chosen = chooseLicences(parseSpdx(expr), accepted)
      } catch (e) {
        problems.push(`${who}: ${e.message}`)
        return null
      }
      if (!chosen) problems.push(`${who}: "${expr}" is not on the allow-list in src-tauri/about.toml`)
      return chosen
    },
    /** Registers a licence text. Returns the normalised text, which is its key in `texts` and in an entry's `texts`. */
    registerText(licence, text) {
      const t = normalise(text)
      if (!texts.has(t)) texts.set(t, { licence, text: t })
      return t
    },
  }
}

// ---- Entries ----

/** One dependency as the file lists it: `licences` are those it is used under, `texts` the keys of its licence texts. */
function makeEntry({ name, version, expr, url = '', licences = [], texts = [] }) {
  return { name, version, expr, url, licences: new Set(licences), texts: new Set(texts) }
}
const entryId = (e) => `${e.name}@${e.version}`
const usedUnder = (licences) => [...licences].join(' AND ')

/** A comparator that sorts by each key in turn. */
const byKeys = (...keys) => (a, b) => {
  for (const k of keys) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1
  return 0
}

// ---- Rust crates ----

function rustCrates(run) {
  let version = ''
  try {
    version = execFileSync('cargo', ['about', '--version'], { encoding: 'utf8' }).trim()
  } catch {
    // reported below
  }
  if (version !== `cargo-about ${CARGO_ABOUT_VERSION}`) {
    throw new Error(
      `needs cargo-about ${CARGO_ABOUT_VERSION}, found "${version || 'none'}". Install it with:\n` +
        `  cargo install --locked cargo-about --features cli --version ${CARGO_ABOUT_VERSION}`,
    )
  }
  const manifest = join(root, 'src-tauri/Cargo.toml')
  // Offline below, so fetch first: a fresh clone hasn't downloaded every target's crates.
  execFileSync('cargo', ['fetch', '--locked', '--manifest-path', manifest], { stdio: ['ignore', 'ignore', 'inherit'] })
  let json
  try {
    json = execFileSync(
      'cargo',
      ['about', 'generate', '--format', 'json', '--fail', '--locked', '--offline', '--features', 'terminal', '--manifest-path', manifest],
      { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] },
    )
  } catch {
    // cargo-about has printed which crates failed and why.
    run.problems.push('Rust crates: cargo-about rejected the licences above (see src-tauri/about.toml)')
    return []
  }
  const about = JSON.parse(json)
  const crates = new Map()
  for (const l of about.licenses) {
    const key = run.registerText(l.id, l.text)
    for (const { crate } of l.used_by) {
      const id = entryId(crate)
      if (!crates.has(id)) {
        crates.set(id, makeEntry({
          name: crate.name,
          version: crate.version,
          expr: crate.license ?? '',
          url: crate.repository ?? crate.homepage ?? sourceUrl(crate.source),
        }))
      }
      crates.get(id).licences.add(l.id)
      crates.get(id).texts.add(key)
    }
  }
  return [...crates.values()]
}

/** A git dependency's URL, from cargo's `git+https://…?rev=…#commit` source. */
function sourceUrl(source) {
  const git = /^git\+([^?#]+)/.exec(source ?? '')
  return git ? git[1] : ''
}

// ---- npm packages ----

const LICENCE_FILE = /^(licen[cs]e|copying|notice)([.-].*)?$/i

function npmPackages(run) {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  const out = []
  for (const [path, p] of Object.entries(lock.packages)) {
    // "" is Raven itself; dev and devOptional packages never reach the app bundle.
    if (path === '' || p.dev || p.devOptional) continue
    const name = p.name ?? path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length)
    const who = `npm ${name}@${p.version}`
    const dir = join(root, path)
    if (!existsSync(dir)) throw new Error(`${path} is not installed: run npm ci first`)
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    const expr = typeof pkg.license === 'string' ? pkg.license : p.license
    const licences = run.acceptedLicences(who, expr)
    if (!licences) continue
    const files = readdirSync(dir)
      .filter((f) => LICENCE_FILE.test(f) && statSync(join(dir, f)).isFile())
      .sort()
    let text = files.map((f) => readFileSync(join(dir, f), 'utf8')).join('\n\n')
    if (files.length === 0) {
      // No file in the package: the standard text, naming the author from package.json.
      if (licences.length !== 1 || !existsSync(join(root, `third-party/templates/${licences[0]}.txt`))) {
        run.problems.push(`${who}: no licence file in the package, and no third-party/templates/${licences.join('+')}.txt to use instead`)
        continue
      }
      const holder = authorName(pkg.author) || `the authors of ${name}`
      text = readFileSync(join(root, `third-party/templates/${licences[0]}.txt`), 'utf8').replace('{{holder}}', holder)
    }
    out.push(makeEntry({
      name,
      version: p.version,
      expr,
      url: repoUrl(pkg.repository) || pkg.homepage || '',
      licences,
      texts: [run.registerText(usedUnder(licences), text)],
    }))
  }
  // One entry per name and version, even when npm installed it in two places.
  const seen = new Set()
  return out.filter((p) => {
    const id = entryId(p)
    return seen.has(id) ? false : seen.add(id)
  })
}

function authorName(author) {
  if (typeof author === 'string') return author.replace(/\s*[<(].*$/, '').trim()
  return author?.name ?? ''
}

function repoUrl(repo) {
  const url = typeof repo === 'string' ? repo : repo?.url
  if (!url) return ''
  if (/^github:/.test(url) || /^[\w-]+\/[\w.-]+$/.test(url)) return `https://github.com/${url.replace(/^github:/, '')}`
  return url.replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/^ssh:\/\/git@/, 'https://').replace(/\.git$/, '')
}

// ---- Built-in components ----

function builtIn(run) {
  const { components } = JSON.parse(readFileSync(join(root, 'third-party/built-in.json'), 'utf8'))
  const out = []
  for (const c of components) {
    const licences = run.acceptedLicences(`built-in ${c.name}`, c.license)
    if (!licences) continue
    const text = c.files.map((f) => readFileSync(join(root, f), 'utf8')).join('\n\n')
    const texts = [run.registerText(usedUnder(licences), text)]
    out.push({ ...makeEntry({ name: c.name, version: c.version, expr: c.license, url: c.url, licences, texts }), use: c.use })
  }
  return out
}

// ---- The file ----

const WIDTH = 100

function heading(title) {
  return `${title}\n${'='.repeat(title.length)}\n`
}

function render(texts, built, crates, npm) {
  // Texts are numbered in licence order, then text order, so the numbering only moves when the texts do.
  const ordered = [...texts.values()].sort(byKeys('licence', 'text'))
  const number = new Map(ordered.map((t, i) => [t.text, i + 1]))
  const refs = (entry) => [...entry.texts].map((t) => number.get(t)).sort((a, b) => a - b).map((n) => `[${n}]`).join(' ')
  const byName = byKeys('name', 'version')

  const entry = (e, extra = []) =>
    [
      `${e.name} ${e.version}`,
      `    Licence: ${e.expr}${usedUnder(e.licences) === e.expr ? '' : ` (used under ${usedUnder(e.licences)})`}. Text ${refs(e)}`,
      ...(e.url ? [`    ${e.url}`] : []),
      ...extra,
    ].join('\n')

  const parts = [
    heading('Third-party notices for Raven Workspace Community Edition'),
    [
      'Raven is free software under the GNU Affero General Public License, version 3 only',
      '(AGPL-3.0-only). It is built with the open source software below, each part under its own',
      'licence. Each entry names its licence and points to the full text, numbered, at the end.',
      '',
      'Generated from Cargo.lock, package-lock.json and third-party/built-in.json by',
      '`npm run notices`. Do not edit it by hand.',
      '',
      `1. Built into Raven: ${built.length}`,
      `2. Rust crates: ${crates.length}`,
      `3. npm packages: ${npm.length}`,
      `4. Licence texts: ${ordered.length}`,
      '',
    ].join('\n'),
    heading('1. Built into Raven'),
    'Libraries compiled from source inside a Rust crate, and fonts, which no package manager lists.\n',
    built.map((c) => entry(c, [`    ${c.use}`])).join('\n\n') + '\n',
    heading('2. Rust crates'),
    crates.sort(byName).map((c) => entry(c)).join('\n\n') + '\n',
    heading('3. npm packages'),
    npm.sort(byName).map((p) => entry(p)).join('\n\n') + '\n',
    heading('4. Licence texts'),
    ordered.map((t, i) => `${'-'.repeat(WIDTH)}\n[${i + 1}] ${t.licence}\n${'-'.repeat(WIDTH)}\n\n${t.text}\n`).join('\n'),
  ]
  return parts.join('\n')
}

function main() {
  const run = createRun(readAccepted())
  const built = builtIn(run)
  const crates = rustCrates(run)
  const npm = npmPackages(run)
  if (run.problems.length > 0) {
    console.error(`THIRD_PARTY_NOTICES: ${run.problems.length} dependency licence problem(s):\n  ${run.problems.join('\n  ')}`)
    process.exit(1)
  }
  const text = render(run.texts, built, crates, npm)
  const name = relative(root, outFile)
  if (check) {
    const current = existsSync(outFile) ? readFileSync(outFile, 'utf8') : ''
    if (current !== text) {
      console.error(`${name} is out of date. Run \`npm run notices\` and commit the result.`)
      process.exit(1)
    }
    console.log(`${name} is up to date: ${built.length} built in, ${crates.length} crates, ${npm.length} npm packages.`)
    return
  }
  writeFileSync(outFile, text)
  console.log(`Wrote ${name}: ${built.length} built in, ${crates.length} crates, ${npm.length} npm packages, ${run.texts.size} licence texts.`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
