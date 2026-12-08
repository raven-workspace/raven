// Checks out the Ghostty source that libghostty-vt-sys pins, with Raven's patches applied, and prints
// its path for GHOSTTY_SOURCE_DIR (RAV-174). The terminal is built from that checkout, never from
// the unpatched source libghostty-vt-sys would fetch by itself; src-tauri/build.rs refuses a build
// with the `terminal` feature that isn't.
//
//   node scripts/ghostty-source.mjs                  print the checkout's path
//   node scripts/ghostty-source.mjs -- <command...>  run the command with GHOSTTY_SOURCE_DIR set
//   node scripts/ghostty-source.mjs --dir <dir>      check out under <dir>, not src-tauri/target/ghostty
//
// The Ghostty commit comes from libghostty-vt-sys's build.rs (GHOSTTY_COMMIT), as CI's cache key
// does, so bumping libghostty-rs moves the checkout with it. Each commit and set of patches gets its
// own folder, named after both, so a change to either changes GHOSTTY_SOURCE_DIR and cargo rebuilds
// libghostty-vt; older folders are removed. A patch that no longer applies stops with an error that
// names it: redo it against the new commit.
//
// The patches are src-tauri/ghostty/*.patch, applied in name order with `git apply`.
//
// A command run through the script also gets LIBGHOSTTY_VT_SYS_OPTIMIZE, the Zig mode
// libghostty-vt-sys builds the library in (RAV-210): ReleaseFast for a release build (`tauri build`
// without --debug, cargo with --release or --profile release), as the app ships, and ReleaseSafe
// for everything else.
// Left to itself the crate picks Debug for dev and test builds, whose page-integrity checks cost about
// a millisecond per scrolled line; ReleaseSafe drops them but keeps Zig's assertions, which CI's
// tests build with too. A mode already in the environment wins: LIBGHOSTTY_VT_SYS_OPTIMIZE=Debug
// npm run test:rust gives a Debug build. Each mode rebuilds the library once.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const GHOSTTY_REPO = 'https://github.com/ghostty-org/ghostty.git'
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const patchDir = join(root, 'src-tauri/ghostty')
/** Written into the checkout once it is ready: the patches it has, for src-tauri/build.rs to compare. */
const STAMP = '.raven-ghostty-patches'

function fail(message) {
  console.error(`ghostty-source: ${message}`)
  process.exit(1)
}

/** The Ghostty commit libghostty-vt-sys's build.rs pins. */
function pinnedCommit() {
  const metadata = JSON.parse(
    execFileSync('cargo', ['metadata', '--locked', '--format-version', '1', '--features', 'terminal'], {
      cwd: join(root, 'src-tauri'),
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    }),
  )
  const sys = metadata.packages.find((p) => p.name === 'libghostty-vt-sys')
  if (!sys) fail('libghostty-vt-sys is not in the dependency graph')
  const buildRs = readFileSync(join(dirname(sys.manifest_path), 'build.rs'), 'utf8')
  const commit = /^const GHOSTTY_COMMIT: &str = "([0-9a-f]{40})";$/m.exec(buildRs)?.[1]
  if (!commit) fail(`no GHOSTTY_COMMIT in ${join(dirname(sys.manifest_path), 'build.rs')}`)
  return commit
}

/** The patches, in the order they apply, and their contents together: what the stamp records. */
function readPatches() {
  const names = readdirSync(patchDir).filter((n) => n.endsWith('.patch')).sort()
  if (names.length === 0) fail(`no patches in ${patchDir}`)
  const stamp = names.map((n) => `${n}\n${readFileSync(join(patchDir, n), 'utf8')}`).join('\n')
  return { names, stamp }
}

function git(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  if (result.status !== 0) {
    fail(`git ${args.join(' ')} failed:\n${result.stderr.trim()}`)
  }
  return result.stdout
}

function prepare(base) {
  const commit = pinnedCommit()
  const { names, stamp } = readPatches()
  const hash = createHash('sha256').update(stamp).digest('hex').slice(0, 12)
  const name = `${commit.slice(0, 12)}-${hash}`
  const dir = join(base, name)

  // Ready already: the stamp is written last, so a half-made checkout never has one.
  const ready = () => existsSync(join(dir, STAMP)) && readFileSync(join(dir, STAMP), 'utf8') === stamp
  if (ready()) return dir

  mkdirSync(base, { recursive: true })
  // Each run clones into its own folder, so two at once (tauri:overhaul and test:rust) don't
  // delete each other's clone; the first to finish wins, below.
  const work = join(base, `${name}.partial-${process.pid}`)
  rmSync(work, { recursive: true, force: true })
  console.error(`ghostty-source: checking out Ghostty ${commit} into ${dir}`)
  git(['clone', '--quiet', '--filter=blob:none', '--no-checkout', GHOSTTY_REPO, work])
  git(['-c', 'advice.detachedHead=false', 'checkout', '--quiet', commit], work)
  for (const patch of names) {
    const path = join(patchDir, patch)
    const check = spawnSync('git', ['apply', '--check', path], { cwd: work, encoding: 'utf8' })
    if (check.status !== 0) {
      rmSync(work, { recursive: true, force: true })
      fail(
        `src-tauri/ghostty/${patch} does not apply to Ghostty ${commit}, the commit libghostty-vt-sys ` +
          `pins. Redo the patch against that commit (RAV-174).\n${check.stderr.trim()}`,
      )
    }
    git(['apply', path], work)
  }
  writeFileSync(join(work, STAMP), stamp)

  // Older checkouts (another commit or other patches) go: each is a full Ghostty source tree. So
  // do half-made ones whose run has ended; one still running is left to finish.
  for (const old of readdirSync(base)) {
    const match = /^[0-9a-f]{12}-[0-9a-f]{12}(?:\.partial-(\d+))?$/.exec(old)
    if (!match || old === name || old === basename(work)) continue
    if (match[1] && running(Number(match[1]))) continue
    rmSync(join(base, old), { recursive: true, force: true })
  }

  try {
    if (existsSync(dir) && !ready()) rmSync(dir, { recursive: true, force: true })
    renameSync(work, dir)
  } catch (error) {
    // Another run finished the same checkout first: use it, and drop this one.
    rmSync(work, { recursive: true, force: true })
    if (!ready()) fail(`could not move the checkout into ${dir}: ${error.message}`)
  }
  return dir
}

/**
 * Whether the command makes a release build: `tauri build` without --debug (or `tauri dev --release`), or cargo with
 * --release, -r or --profile release. Only the arguments before the first `--` count: cargo hands the rest to the
 * program it runs, and tauri to cargo. src/test/ghosttySource.test.ts covers the cases.
 */
export function releaseBuild(command) {
  const dash = command.indexOf('--')
  const own = dash === -1 ? command : command.slice(0, dash)
  // A flag on its own, or a short one among cargo's and tauri's other no-value flags (-rq, -vd).
  const has = (long, short) =>
    own.some((arg) => arg === long || (short !== undefined && new RegExp(`^-[qv]*${short}[qv]*$`).test(arg)))
  const tauri = own.findIndex((arg) => arg === 'tauri' || arg.endsWith('/tauri'))
  if (tauri !== -1) return own[tauri + 1] === 'build' ? !has('--debug', 'd') : has('--release')
  const profile = own.indexOf('--profile')
  return has('--release', 'r') || own.includes('--profile=release') || (profile !== -1 && own[profile + 1] === 'release')
}

/** Whether a process is still running: a half-made checkout of a run that ended can go. */
function running(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

function main() {
  const args = process.argv.slice(2)
  const dash = args.indexOf('--')
  const options = dash === -1 ? args : args.slice(0, dash)
  const command = dash === -1 ? [] : args.slice(dash + 1)
  const dirFlag = options.indexOf('--dir')
  const base =
    dirFlag === -1 ? join(root, 'src-tauri/target/ghostty') : resolve(options[dirFlag + 1] ?? fail('--dir needs a path'))

  const source = prepare(base)
  if (command.length === 0) {
    console.log(source)
  } else {
    const run = spawnSync(command[0], command.slice(1), {
      stdio: 'inherit',
      env: {
        ...process.env,
        GHOSTTY_SOURCE_DIR: source,
        LIBGHOSTTY_VT_SYS_OPTIMIZE:
          process.env.LIBGHOSTTY_VT_SYS_OPTIMIZE || (releaseBuild(command) ? 'ReleaseFast' : 'ReleaseSafe'),
      },
    })
    if (run.error) fail(`${command[0]}: ${run.error.message}`)
    process.exit(run.status ?? 1)
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
