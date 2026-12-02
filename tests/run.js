const { spawnSync } = require('node:child_process');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { Script } = require('node:vm');

const root = join(__dirname, '..');
const extension = new URL('chrome-extension://promptpocket/');
const isScript = file => /\.[cm]?js$/.test(file);
const isPage = file => file.endsWith('.html');
const read = file => readFileSync(join(root, file), 'utf8');

function* sourceFiles(directory) {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const file = `${directory}/${entry.name}`;
    if (entry.isDirectory()) yield* sourceFiles(file);
    else if (entry.isFile()) yield file;
  }
}

function compileScript(file) {
  const source = read(file);
  try {
    new Script(source, { filename: file });
  } catch (error) {
    throw new Error(`${file}: ${error.message}`);
  }
  return source;
}

function workerImports(source, file) {
  // This worker uses only direct, literal importScripts calls in a file header.
  // Reserve the name outside that header rather than guessing dynamic imports.
  const trivia = /(?:\s|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)*/y;
  const literal = String.raw`"[^"\\\r\n]*"|'[^'\\\r\n]*'`;
  const call = new RegExp(String.raw`importScripts\s*\(\s*((?:(?:${literal})\s*(?:,\s*(?:${literal})\s*)*,?)?)\s*\)\s*;`, 'y');
  const imports = [];
  let start = 0;
  while (true) {
    trivia.lastIndex = start;
    trivia.exec(source);
    call.lastIndex = trivia.lastIndex;
    const match = call.exec(source);
    if (!match) break;
    for (const [, doubleQuoted, singleQuoted] of match[1].matchAll(/"([^"]*)"|'([^']*)'/g)) {
      imports.push(doubleQuoted ?? singleQuoted);
    }
    start = call.lastIndex;
  }
  if (/\bimportScripts\b/.test(source.slice(trivia.lastIndex))) {
    throw new Error(`${file}: importScripts must use fixed string literals in the worker header`);
  }
  return imports;
}

function verifyWorker(worker, verifyReference) {
  const verified = new Set();
  const active = new Set();

  function visit(file) {
    if (verified.has(file)) return;
    if (active.has(file)) throw new Error(`importScripts cycle: ${[...active, file].join(' -> ')}`);
    active.add(file);
    for (const reference of workerImports(compileScript(file), file)) {
      // Classic workers resolve imports against the main worker URL, even in imported scripts.
      visit(verifyReference(reference, file, isScript, worker));
    }
    active.delete(file);
    verified.add(file);
  }

  visit(worker);
  return verified;
}

function verifyEntries(files) {
  function verifyReference(reference, from = 'manifest.json', isExpectedFile = isScript, base = from) {
    let file;
    if (typeof reference === 'string' && reference.trim() && !reference.includes('\\')) {
      if (from === 'manifest.json') {
        file = reference;
      } else {
        const url = new URL(reference, new URL(base, extension));
        if (url.protocol === extension.protocol && url.host === extension.host) {
          file = decodeURIComponent(url.pathname.slice(1));
        }
      }
    }
    if (!file || !isExpectedFile(file) || !files.has(file)) {
      throw new Error(`${from}: invalid local entry ${JSON.stringify(reference)}`);
    }
    return file;
  }

  const manifest = JSON.parse(read('manifest.json'));
  if (manifest.background?.type === 'module') {
    throw new Error('manifest.json: background.type "module" is not supported; use a classic worker');
  }
  const worker = verifyReference(manifest.background?.service_worker);
  const savePage = 'src/save-selection/save-selection.html';
  const contentScript = 'src/content.js';
  const sites = new Set();
  const exposedTo = new Set();
  for (const entry of manifest.content_scripts ?? []) {
    for (const script of entry.js ?? []) {
      if (verifyReference(script) === contentScript) {
        for (const match of entry.matches ?? []) sites.add(match);
      }
    }
  }
  verifyReference(manifest.side_panel?.default_path, 'manifest.json', isPage);
  for (const entry of manifest.web_accessible_resources ?? []) {
    for (const resource of entry.resources) {
      verifyReference(resource, 'manifest.json', () => true);
      if (resource === savePage) {
        for (const match of entry.matches ?? []) exposedTo.add(match);
      }
    }
  }
  for (const icons of [manifest.icons, manifest.action?.default_icon]) {
    for (const icon of typeof icons === 'string' ? [icons] : Object.values(icons ?? {})) {
      verifyReference(icon, 'manifest.json', () => true);
    }
  }

  // The content script embeds this extension page. Use the same explicit match patterns
  // on both declarations instead of allowing broader host or resource wildcards.
  verifyReference(savePage, 'manifest.json', isPage);
  if (!sites.size) throw new Error(`manifest.json: missing site matches for ${contentScript}`);
  for (const site of sites) {
    if (!exposedTo.has(site)) throw new Error(`manifest.json: ${savePage} is not web-accessible on ${site}`);
  }

  // Check the local asset attributes used by the extension pages, not arbitrary markup.
  for (const file of files) {
    if (!isPage(file)) continue;
    const html = read(file).replace(/<!--[\s\S]*?-->/g, '');
    for (const [, name, attributes] of html.matchAll(/<(script|link|img|base)(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi)) {
      const tag = name.toLowerCase();
      if (tag === 'base') throw new Error(`${file}: extension pages must not override their base URL`);
      const attribute = tag === 'link' ? 'href' : 'src';
      for (const [, key, doubleQuoted, singleQuoted, unquoted] of attributes.matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+)))?/g)) {
        if (key.toLowerCase() === attribute) {
          verifyReference(doubleQuoted ?? singleQuoted ?? unquoted, file, tag === 'script' ? isScript : () => true);
          break;
        }
      }
    }
  }
  return verifyWorker(worker, verifyReference);
}

function runNode(file) {
  const { error, status, signal } = spawnSync(process.execPath, ['--unhandled-rejections=strict', file], { cwd: root, stdio: 'inherit' });
  if (error) throw error;
  if (status !== 0) throw new Error(`${file} failed (${signal ?? `exit ${status}`})`);
}

try {
  const files = new Set();
  const rootEntries = readdirSync(root, { withFileTypes: true });
  if (!rootEntries.some(entry => entry.isFile() && entry.name === 'manifest.json')) {
    throw new Error('Missing manifest.json with exact casing');
  }
  for (const entry of rootEntries) {
    if (entry.isDirectory() && (entry.name === 'src' || entry.name === 'icons')) {
      for (const file of sourceFiles(entry.name)) files.add(file);
    }
  }
  const workerScripts = verifyEntries(files);
  for (const file of files) {
    if (isScript(file) && !workerScripts.has(file)) compileScript(file);
  }
  const tests = readdirSync(__dirname, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.js'))
    .map(entry => entry.name)
    .sort();
  if (!tests.length) throw new Error('No tests found');
  for (const file of tests) runNode(`tests/${file}`);
} catch (error) {
  console.error(`Verification failed: ${error.message}`);
  process.exitCode = 1;
}
