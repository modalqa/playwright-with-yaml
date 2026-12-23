// End-to-end tests of the CLI: a local page, headless Chromium, the real `playwright-yaml run`.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const CLI = path.join(__dirname, '..', 'src', 'cli.js');
const SITE = path.join(__dirname, 'site');
let server;
let base;
let dir;

before(async () => {
  server = http.createServer((req, res) => {
    const file = path.join(SITE, path.basename(new URL(req.url, 'http://x').pathname) || 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(file));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pwy-'));
});

after(() => server.close());

function write(name, text) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, text.replace(/BASE/g, base));
  return file;
}

// Async on purpose: spawnSync would block this process and the local server could not answer the browser.
function run(...args) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [CLI, 'run', ...args], { env: { ...process.env, ...run.env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
}
run.env = {};

test('Maestro flow passes and writes JUnit', async () => {
  const flow = write('ok.yaml', `url: BASE/index.html
---
- launchApp
- assertVisible: "DAIA teste"
- tapOn: "Nome"
- inputText: "Claudio"
- tapOn: "Enviar"
- assertVisible: "Olá, Claudio"
`);
  const junit = path.join(dir, 'out', 'junit.xml');
  const r = await run(flow, '--junit', junit);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const xml = fs.readFileSync(junit, 'utf8');
  assert.match(xml, /tests="1" failures="0"/);
});

test('a failing Maestro assertion exits 1 and is reported in JUnit', async () => {
  const flow = write('falha.yaml', `url: BASE/index.html
---
- launchApp
- tapOn: "Nome"
- inputText: "Claudio"
- tapOn: "Enviar"
- extendedWaitUntil:
    visible: "Olá, Outro"
    timeout: 1500
`);
  const junit = path.join(dir, 'out', 'falha.xml');
  const r = await run(flow, '--junit', junit);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.match(fs.readFileSync(junit, 'utf8'), /failures="1"/);
});

test('native confirm() is accepted in a Maestro flow (Maestro web cannot do this)', async () => {
  const flow = write('nativo.yaml', `url: BASE/modal.html
---
- launchApp
- tapOn: "Abrir modal"
- assertVisible: "Confirmar exclusão?"
- tapOn: "Sim"
- assertVisible: "Excluído"
- tapOn: "Confirmar nativo"
- assertVisible: "Confirmado"
`);
  const r = await run(flow);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
});

test('unsupported Maestro command fails instead of being skipped', async () => {
  const flow = write('naosuportado.yaml', `url: BASE/index.html
---
- launchApp
- swipe:
    direction: LEFT
`);
  const r = await run(flow);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /not supported/);
});

test('verify_text without equals/contains is an error, not a silent pass', async () => {
  const t = write('vazio.yaml', `test_name: vazio
steps:
  - action: open
    url: BASE/index.html
  - action: verify_text
    selector: h1
    text: "qualquer coisa"
`);
  const r = await run(t);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /equals.*contains/);
});

test('secrets come from {{env.NAME}}; a missing variable fails', async () => {
  const t = write('env.yaml', `test_name: env
steps:
  - action: open
    url: BASE/index.html
  - action: type
    selector: "#nome"
    value: "{{env.PWY_TEST_USER}}"
  - action: click
    selector: "#ok"
  - action: verify_text
    selector: "#msg"
    equals: "Olá, maria"
`);
  run.env = { PWY_TEST_USER: 'maria' };
  assert.strictEqual((await run(t)).status, 0);
  run.env = {};
  const r = await run(t);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /PWY_TEST_USER is not set/);
});

test('a directory runs every YAML in it and the exit code reflects any failure', async () => {
  const sub = path.join(dir, 'suite');
  fs.mkdirSync(sub);
  fs.copyFileSync(path.join(dir, 'ok.yaml'), path.join(sub, 'a.yaml'));
  fs.copyFileSync(path.join(dir, 'falha.yaml'), path.join(sub, 'b.yaml'));
  const r = await run(sub);
  assert.strictEqual(r.status, 1);
  assert.match(r.stdout, /1\/2 passed/);
});

test('Maestro ${VAR} comes from the environment', async () => {
  const flow = write('mvar.yaml', `url: BASE/index.html
---
- launchApp
- tapOn: "Nome"
- inputText: "\${PWY_TEST_USER}"
- tapOn: "Enviar"
- assertVisible: "Olá, joao"
`);
  run.env = { PWY_TEST_USER: 'joao' };
  const r = await run(flow);
  run.env = {};
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
});

test('Maestro text is also a regex over the whole text', async () => {
  const flow = write('regex.yaml', `url: BASE/index.html
---
- launchApp
- tapOn: "Nome"
- inputText: "Ana"
- tapOn: "Enviar"
- assertVisible: "Olá, .*"
- assertNotVisible: "Olá"
`);
  const r = await run(flow);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
});
