// Maestro-compatible flows (web subset): converts a Maestro flow file into this runner's test case.
// A Maestro flow is a YAML file with an optional header document (url, name, ...) and a list of commands
// separated by `---`. Unsupported commands raise an error: a flow never passes by skipping a step.
const yaml = require('js-yaml');
const fs = require('fs');
const path = require('path');

// Maestro matches visible text literally or as a regex over the whole text. Both become Playwright
// CSS-compatible pseudo-classes, so they can be combined with other selectors in a list.
function cssString(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function textSelector(text) {
  const literal = `:text-is(${cssString(text)})`;
  try {
    new RegExp(String(text));
  } catch {
    return literal;
  }
  return `${literal}, :text-matches(${cssString(`^(?:${text})$`)})`;
}

// tapOn / assertVisible accept a string (text) or an object ({ text, id }).
function selectorOf(arg, command) {
  if (typeof arg === 'string' || typeof arg === 'number') return textSelector(arg);
  if (arg && typeof arg === 'object') {
    if (arg.id) return `[id="${arg.id}"], [data-testid="${arg.id}"]`;
    if (arg.text) return textSelector(arg.text);
  }
  throw new Error(`Maestro ${command}: expected text or { text | id }`);
}

function placeholderOrText(arg) {
  // On the web Maestro taps an input by its placeholder or label as well as by its text.
  if (typeof arg === 'string') {
    return `${textSelector(arg)}, [placeholder="${arg}"], [aria-label="${arg}"]`;
  }
  return selectorOf(arg, 'tapOn');
}

// Maestro reads variables as ${NAME}; this runner resolves them from the environment ({{env.NAME}}).
function envVars(value) {
  return typeof value === 'string' ? value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, '{{env.$1}}') : value;
}

function convertCommand(cmd, header) {
  if (typeof cmd === 'string') cmd = { [cmd]: null };
  const [name, arg] = Object.entries(cmd)[0];
  switch (name) {
    case 'launchApp':
      if (!header.url) throw new Error('Maestro launchApp: the flow header has no "url"');
      return [{ action: 'open', url: envVars(header.url) }];
    case 'openLink':
      return [{ action: 'open', url: typeof arg === 'string' ? arg : arg.link }];
    case 'tapOn':
      return [{ action: 'click', selector: placeholderOrText(arg) }];
    case 'doubleTapOn':
      return [{ action: 'dblclick', selector: placeholderOrText(arg) }];
    case 'inputText':
      return [{ action: 'keyboard_type', value: envVars(String(arg)) }];
    case 'eraseText':
      return Array.from({ length: Number(arg ?? 50) }, () => ({ action: 'key', key: 'Backspace' }));
    case 'pressKey':
      return [{ action: 'key', key: String(arg) }];
    case 'assertVisible':
      return [{ action: 'wait', selector: selectorOf(arg, name), state: 'visible' }];
    case 'assertNotVisible':
      return [{ action: 'wait', selector: selectorOf(arg, name), state: 'hidden' }];
    case 'extendedWaitUntil': {
      const target = arg.visible ?? arg.notVisible;
      return [{ action: 'wait', selector: selectorOf(target, name), state: arg.visible !== undefined ? 'visible' : 'hidden',
                timeout: arg.timeout }];
    }
    case 'waitForAnimationToEnd':
      return [{ action: 'wait_for_load' }];
    case 'back':
      return [{ action: 'back' }];
    case 'scroll':
      return [{ action: 'key', key: 'PageDown' }];
    case 'takeScreenshot':
      return [{ action: 'screenshot', path: `${typeof arg === 'string' ? arg : (arg && arg.path) || 'screenshot'}.png` }];
    default:
      throw new Error(`Maestro command not supported on the web runner: ${name}`);
  }
}

// A file is a Maestro flow when it has several YAML documents or its root is a list of commands.
function isMaestroFlow(docs) {
  return docs.length > 1 || Array.isArray(docs[0]);
}

function loadMaestroFlow(filePath, docs) {
  const header = docs.length > 1 ? (docs[0] || {}) : {};
  const commands = docs.length > 1 ? docs[1] : docs[0];
  if (!Array.isArray(commands)) throw new Error(`${filePath}: Maestro flow has no command list`);
  return {
    test_name: header.name || path.basename(filePath, path.extname(filePath)),
    // Maestro has no step for native dialogs; accept them unless the header says otherwise.
    on_dialog: header.onDialog || 'accept',
    steps: commands.flatMap(cmd => convertCommand(cmd, header)),
  };
}

function loadAnyTestFile(filePath) {
  const docs = yaml.loadAll(fs.readFileSync(filePath, 'utf8')).filter(d => d !== null && d !== undefined);
  if (docs.length === 0) throw new Error(`${filePath}: empty file`);
  return isMaestroFlow(docs) ? loadMaestroFlow(filePath, docs) : docs[0];
}

module.exports = { loadAnyTestFile, convertCommand, textSelector };
