#!/usr/bin/env node
// playwright-yaml run <file|dir>... [--config FILE] [--junit FILE] [--headed]
// Runs the given YAML tests (this runner's format or Maestro-style flows), one browser per test, and exits
// with 1 if any test fails, so it can gate a merge. `playwright-yaml init` keeps the old project generator.
const fs = require('fs');
const path = require('path');
const { runTest, loadConfig } = require('./executor');
const { loadAnyTestFile } = require('./maestro');

function usage(code) {
  console.log('Usage: playwright-yaml run <file|dir>... [--config FILE] [--junit FILE] [--headed]');
  process.exit(code);
}

function parseArgs(argv) {
  const opts = { targets: [], config: null, junit: null, headless: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--config') opts.config = argv[++i];
    else if (a === '--junit') opts.junit = argv[++i];
    else if (a === '--headed') opts.headless = false;
    else if (a === '-h' || a === '--help') usage(0);
    else if (a.startsWith('--')) { console.error(`Unknown option: ${a}`); usage(2); }
    else opts.targets.push(a);
  }
  if (opts.targets.length === 0) usage(2);
  return opts;
}

function collect(targets) {
  const files = [];
  for (const t of targets) {
    const stat = fs.statSync(t);
    if (stat.isDirectory()) {
      for (const f of fs.readdirSync(t).sort()) {
        if (/\.ya?ml$/i.test(f)) files.push(path.join(t, f));
      }
    } else {
      files.push(t);
    }
  }
  return files;
}

function xml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function writeJunit(file, results) {
  const failures = results.filter(r => !r.ok).length;
  const time = results.reduce((t, r) => t + r.seconds, 0).toFixed(3);
  const cases = results.map(r => {
    const head = `    <testcase name="${xml(r.name)}" classname="${xml(r.file)}" time="${r.seconds.toFixed(3)}"`;
    return r.ok ? `${head}/>` : `${head}>\n      <failure message="${xml(r.error)}"/>\n    </testcase>`;
  }).join('\n');
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>\n  <testsuite name="playwright-yaml" `
    + `tests="${results.length}" failures="${failures}" time="${time}">\n${cases}\n  </testsuite>\n</testsuites>\n`);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === 'init') return require('./runner');
  if (argv[0] !== 'run') usage(2);
  const opts = parseArgs(argv.slice(1));
  const config = opts.config ? loadConfig(opts.config) : {};
  const results = [];
  for (const file of collect(opts.targets)) {
    const start = Date.now();
    let name = path.basename(file);
    try {
      const testCase = loadAnyTestFile(file);
      name = testCase.test_name || name;
      await runTest(testCase, config, { headless: opts.headless });
      results.push({ file, name, ok: true, seconds: (Date.now() - start) / 1000 });
      console.log(`PASS ${file}`);
    } catch (err) {
      results.push({ file, name, ok: false, error: err.message, seconds: (Date.now() - start) / 1000 });
      console.error(`FAIL ${file}: ${err.message}`);
    }
  }
  if (opts.junit) writeJunit(opts.junit, results);
  const failed = results.filter(r => !r.ok).length;
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed > 0 || results.length === 0 ? 1 : 0);
}

main().catch(err => { console.error(err.message); process.exit(1); });
