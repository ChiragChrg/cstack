// Works out how to get an app into the browser: a static build with relative asset paths (interactive),
// a dev server / running app to snapshot (real data), or neither (screenshots only). The result is a proposed
// config.json the person confirms; anything unusual is fixed in that file, never here.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, basename } from 'node:path'
import { portFor } from './serve.mjs'

const CANDIDATE_DIRS = ['.', 'frontend', 'web', 'app', 'client', 'ui', 'site', 'www']

function readJson(f) {
  try {
    return JSON.parse(readFileSync(f, 'utf8'))
  } catch {
    return null
  }
}

function packageDirs(root) {
  const dirs = CANDIDATE_DIRS.map((d) => join(root, d))
  for (const group of ['packages', 'apps']) {
    const g = join(root, group)
    if (existsSync(g)) for (const d of readdirSync(g, { withFileTypes: true })) if (d.isDirectory()) dirs.push(join(g, d.name))
  }
  return dirs.filter((d) => existsSync(join(d, 'package.json')))
}

// framework → how to build it into {out} with relative paths, and its usual dev-server port
const FRAMEWORKS = [
  { dep: 'next', name: 'next', port: 3000, build: null, why: 'Next.js needs output:"export" for a static build; use snapshots of the dev server' },
  { dep: '@sveltejs/kit', name: 'sveltekit', port: 5173, build: null, why: 'SvelteKit needs adapter-static for a static build; use snapshots of the dev server' },
  { dep: 'astro', name: 'astro', port: 4321, build: { cmd: 'npx astro build --outDir {out}' } },
  { dep: '@angular/cli', name: 'angular', port: 4200, build: { cmd: 'npx ng build --base-href ./ --output-path {out}' } },
  { dep: 'react-scripts', name: 'create-react-app', port: 3000, build: { cmd: 'npx react-scripts build', env: { PUBLIC_URL: '.', BUILD_PATH: '{out}' } } },
  { dep: 'vite', name: 'vite', port: 5173, build: { cmd: 'npx vite build --base ./ --outDir {out} --emptyOutDir' } },
  { dep: '@vue/cli-service', name: 'vue-cli', port: 8080, build: { cmd: 'npx vue-cli-service build --dest {out}', env: { BASE_URL: './' } } },
  { dep: 'parcel', name: 'parcel', port: 1234, build: { cmd: 'npx parcel build --public-url ./ --dist-dir {out}' } },
]

function verifyFor(pkg, dir, root) {
  const rel = relative(root, dir).replace(/\\/g, '/') || '.'
  const cd = rel === '.' ? '' : `cd ${rel} && `
  const s = pkg.scripts || {}
  if (s.typecheck) return `${cd}npm run typecheck`
  if (existsSync(join(dir, 'tsconfig.json'))) return `${cd}npx tsc --noEmit`
  if (s.lint) return `${cd}npm run lint`
  return null
}

export function detect(root) {
  const cfg = {
    name: basename(root),
    source: 'build', // build | dev | snapshot | screenshots
    build: null, // { cwd, cmd, env? }   cmd/env may use {out}
    snapshot: { url: null, routes: ['/'] },
    capture: { url: null, port: null }, // Capture's defaults: the last address and debugging port used
    verify: null,
    serve: { port: portFor(root) },
    notes: [],
  }
  // a desktop shell around a web view: its real window can be captured through a debugging port
  const wails = existsSync(join(root, 'wails.json')) || (existsSync(join(root, 'Taskfile.yml')) && /wails3?/.test(readFileSync(join(root, 'Taskfile.yml'), 'utf8')))
  const tauri = existsSync(join(root, 'src-tauri'))
  const electron = packageDirs(root).some((d) => {
    const p = readJson(join(d, 'package.json')) || {}
    return !!({ ...p.dependencies, ...p.devDependencies }).electron
  })
  if (wails || tauri || electron) {
    cfg.capture.port = 9222
    cfg.notes.push(
      wails || tauri
        ? 'Desktop app: to capture its real window, start it with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222 (Windows WebView2), then Connect → From a running app.'
        : 'Electron app: to capture its real window, start it with --remote-debugging-port=9222, then Connect → From a running app.',
    )
  }

  for (const dir of packageDirs(root)) {
    const pkg = readJson(join(dir, 'package.json'))
    if (!pkg) continue
    const deps = { ...pkg.dependencies, ...pkg.devDependencies }
    const fw = FRAMEWORKS.find((f) => deps[f.dep])
    if (!fw) continue
    const cwd = relative(root, dir).replace(/\\/g, '/') || '.'
    cfg.framework = fw.name
    cfg.snapshot.url = `http://localhost:${fw.port}`
    cfg.verify = verifyFor(pkg, dir, root)
    // the running dev server, passed through Pinpoint: live reload, and whatever the dev server serves
    if (pkg.scripts?.dev) cfg.dev = { url: `http://localhost:${fw.port}`, cwd, cmd: 'npm run dev' }
    if (fw.build) cfg.build = { cwd, ...fw.build }
    else if (cfg.dev) cfg.source = 'dev'
    else {
      cfg.source = 'snapshot'
      cfg.notes.push(fw.why)
    }
    const src = readFileSync(join(dir, 'package.json'), 'utf8')
    if (/react-router|vue-router|@angular\/router|svelte-routing/.test(src))
      cfg.notes.push('Has a client router: a static build reloads correctly only with hash routing; with browser-history routing, navigate inside the app (do not reload) or use snapshots.')
    return cfg
  }

  // a server-rendered app: its dev server, passed through as it is
  for (const sv of SERVERS) {
    const f = join(root, sv.file)
    if (!existsSync(f) || (sv.match && !sv.match.test(readFileSync(f, 'utf8')))) continue
    cfg.framework = sv.name
    cfg.source = 'dev'
    cfg.dev = { url: `http://localhost:${sv.port}`, cwd: '.', cmd: sv.cmd }
    cfg.snapshot.url = cfg.dev.url
    return cfg
  }

  // a package with a dev script Pinpoint does not know: it runs, but on which address is the person's to say
  for (const dir of packageDirs(root)) {
    const s = readJson(join(dir, 'package.json'))?.scripts || {}
    const cmd = s.dev ? 'npm run dev' : s.start ? 'npm start' : null
    if (!cmd) continue
    cfg.source = 'dev'
    cfg.dev = { url: null, cwd: relative(root, dir).replace(/\\/g, '/') || '.', cmd }
    cfg.needs = ['dev.url']
    return cfg
  }

  // plain static site
  for (const d of CANDIDATE_DIRS) {
    if (existsSync(join(root, d, 'index.html'))) {
      cfg.framework = 'static'
      cfg.build = { cwd: d, copy: true }
      return cfg
    }
  }
  // nothing recognised: ask where the app runs (init --url), or use Capture alone
  cfg.source = 'snapshot'
  cfg.needs = ['dev.url', 'dev.cmd']
  return cfg
}

// server-rendered frameworks: the file that marks one, its usual dev address, and how it starts
const SERVERS = [
  { file: 'manage.py', name: 'django', port: 8000, cmd: 'python manage.py runserver' },
  { file: 'artisan', name: 'laravel', port: 8000, cmd: 'php artisan serve' },
  { file: 'Gemfile', match: /['"]rails['"]/, name: 'rails', port: 3000, cmd: 'bin/rails server' },
  { file: 'Gemfile', match: /['"]jekyll['"]/, name: 'jekyll', port: 4000, cmd: 'bundle exec jekyll serve' },
  { file: 'mix.exs', match: /:phoenix\b/, name: 'phoenix', port: 4000, cmd: 'mix phx.server' },
  { file: 'hugo.toml', name: 'hugo', port: 1313, cmd: 'hugo server' },
  { file: 'requirements.txt', match: /^flask\b/im, name: 'flask', port: 5000, cmd: 'flask run' },
  { file: 'pyproject.toml', match: /["']?flask\b/i, name: 'flask', port: 5000, cmd: 'flask run' },
  { file: 'pyproject.toml', match: /["']?fastapi\b/i, name: 'fastapi', port: 8000, cmd: 'uvicorn main:app --reload' },
]

/** The person's own answer to "where does your app run?": init --url <address> [--cmd <start command>] [--cwd <dir>]. */
export function setDev(cfg, { url, cmd, cwd }) {
  if (!/^https?:\/\/[^\s/]+/.test(url || '')) throw new Error('--url needs an address like http://localhost:3000')
  cfg.dev = { url: url.replace(/\/+$/, ''), cwd: cwd || cfg.dev?.cwd || '.', cmd: cmd === undefined ? cfg.dev?.cmd || null : cmd || null }
  cfg.source = 'dev'
  cfg.snapshot = { ...cfg.snapshot, url: cfg.dev.url }
  delete cfg.needs
  return cfg
}
