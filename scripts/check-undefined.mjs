// Catches "used but never imported" — the exact bug that silently broke
// receipt scanning.
//
// Vite happily builds a file that references an undefined variable: it's only
// a ReferenceError at runtime, and here it was swallowed by the scan's own
// try/catch, so every scan just said "couldn't read the receipt". A build that
// passes is not proof the code runs.
//
// Deliberately narrow: it only checks that helpers this project imports
// SOMEWHERE are imported in every file that uses them. That's the mistake a
// find-and-replace edit actually makes; a general-purpose scope analyser
// would need a real parser and would drown this in false positives.
import { readFileSync, readdirSync, statSync } from 'node:fs'

const ROOT = new URL('../src', import.meta.url).pathname
const files = []
;(function walk(d) {
  for (const f of readdirSync(d)) {
    const p = `${d}/${f}`
    if (statSync(p).isDirectory()) walk(p)
    else if (/\.jsx?$/.test(f)) files.push(p)
  }
})(ROOT)

// Every named export this project defines locally.
const exported = new Map() // name -> file that exports it
for (const f of files) {
  const src = readFileSync(f, 'utf8')
  for (const m of src.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) exported.set(m[1], f)
  for (const m of src.matchAll(/export\s+const\s+([A-Za-z_$][\w$]*)/g)) exported.set(m[1], f)
}

const problems = []
for (const f of files) {
  const src = readFileSync(f, 'utf8')
  // Names this file imports, however the import is written.
  const imported = new Set()
  for (const m of src.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const name = part.split(/\s+as\s+/).pop().trim()
      if (name) imported.add(name)
    }
  }
  for (const m of src.matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from/g)) imported.add(m[1])

  // Names it declares itself — including destructured ones, which is how
  // most of these actually arrive: `const { remove } = useAccounts()` is a
  // local `remove`, nothing to do with the outbox's exported one. Missing
  // this made the first run of this script report six false alarms.
  const declared = new Set()
  for (const m of src.matchAll(/(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1])
  for (const m of src.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=/g)) {
    for (const part of m[1].split(',')) {
      const name = part.split(':').pop().split('=')[0].trim()
      if (name) declared.add(name)
    }
  }
  // Function parameters, incl. destructured props: `function Row({ label })`.
  for (const m of src.matchAll(/(?:function\s+[A-Za-z_$][\w$]*|=>|\()\s*\(?\{([^}]*)\}\s*\)?\s*(?:=>|\{)/g)) {
    for (const part of m[1].split(',')) {
      const name = part.split(':').pop().split('=')[0].trim()
      if (name) declared.add(name)
    }
  }

  // Comments mention names all the time ("NOT the shared Tap", "fall back to
  // parseReceipt()"). Searching them for usage produced two more false
  // alarms, so they're stripped before the usage test.
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

  for (const [name, from] of exported) {
    if (imported.has(name) || declared.has(name)) continue
    if (from === f) continue
    // Used as a call or JSX-free reference somewhere in this file?
    const used = new RegExp(`(?<![\\w$.'"\`])${name}\\s*\\(`).test(code)
    if (used) problems.push({ file: f.replace(ROOT, 'src'), name, from: from.replace(ROOT, 'src') })
  }
}

console.log(`files scanned: ${files.length}`)
console.log(`project exports known: ${exported.size}`)
if (problems.length) {
  console.log(`\nUSED BUT NOT IMPORTED: ${problems.length}`)
  for (const p of problems) console.log(`  ${p.file}: ${p.name}()  — exported from ${p.from}`)
  process.exit(1)
}
console.log('none used-without-import')
