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
    snapshot: { url: null, cdpPort: null, routes: ['/'] },
    verify: null,
    serve: { port: portFor(root) },
    notes: [],
  }
  // a desktop shell around a web view: snapshot its real window through the debugging port
  const wails = existsSync(join(root, 'wails.json')) || (existsSync(join(root, 'Taskfile.yml')) && /wails3?/.test(readFileSync(join(root, 'Taskfile.yml'), 'utf8')))
  const tauri = existsSync(join(root, 'src-tauri'))
  const electron = packageDirs(root).some((d) => {
    const p = readJson(join(d, 'package.json')) || {}
    return !!({ ...p.dependencies, ...p.devDependencies }).electron
  })
  if (wails || tauri) {
    cfg.snapshot.cdpPort = 9222
    // what the workspace's Desktop view tells the person to run (WebView2 on Windows)
    cfg.snapshot.start = 'set WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222, then start the app'
    cfg.notes.push(
      'Desktop web view: for real-data snapshots start the app with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222 (Windows WebView2); the static build runs on whatever the frontend does without its backend.',
    )
  }
  if (electron) {
    cfg.snapshot.cdpPort = 9222
    cfg.snapshot.start = 'start the app with --remote-debugging-port=9222'
    cfg.notes.push('Electron: start it with --remote-debugging-port=9222 for real-data snapshots.')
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

  // plain static site
  for (const d of CANDIDATE_DIRS) {
    if (existsSync(join(root, d, 'index.html'))) {
      cfg.framework = 'static'
      cfg.build = { cwd: d, copy: true }
      return cfg
    }
  }
  cfg.source = 'screenshots'
  cfg.notes.push('No web frontend found: use screenshot uploads on the review page, or set build/snapshot by hand.')
  return cfg
}
