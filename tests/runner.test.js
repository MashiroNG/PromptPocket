const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');

const outside = mkdtempSync(join(tmpdir(), 'promptpocket-verification-'));
const root = join(outside, 'extension');
const entry = join(root, 'tests/run.js');

function write(file, source) {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
}

function verify() {
  const result = spawnSync(process.execPath, [entry], { cwd: outside, encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

function expectFailure(message) {
  const result = verify();
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, message);
}

const savePage = 'src/save-selection/save-selection.html';
const site = 'https://chatgpt.com/*';
const secondSite = 'https://gemini.google.com/*';

function writeManifest({ worker = 'src/worker/background.js', workerType, resources = [savePage, 'icons/48.png'], matches = [site, secondSite] } = {}) {
  write('manifest.json', JSON.stringify({
    background: { service_worker: worker, type: workerType },
    content_scripts: [{ matches: [site, secondSite], js: ['src/content.js'] }],
    side_panel: { default_path: 'src/panel/index.html' },
    web_accessible_resources: [{ resources, matches }]
  }));
}

try {
  writeManifest();
  write('src/worker/background.js', `/* worker */\nimportScripts('./nested/first.js');`);
  write('src/worker/nested/first.js', `importScripts("second.js", './shared.js',);`);
  write('src/worker/second.js', '');
  write('src/worker/shared.js', '');
  write('src/content.js', '');
  write(savePage, '<img src="../../icons/48.png"><script src="../content.js"></script>');
  write('icons/48.png', '');
  write('src/panel/index.html', `<script defer src='../worker/background.js'></script>`);
  write('tests/z.test.js', 'console.log("last")');
  write('tests/a.test.js', 'console.log("first")');
  copyFileSync(join(__dirname, 'run.js'), entry);

  const result = verify();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim().split(/\r?\n/).join(','), 'first,last');

  writeManifest({ workerType: 'module' });
  expectFailure(/manifest\.json: background\.type "module" is not supported/);
  writeManifest();

  write('src/panel/added.js', 'return 1;');
  expectFailure(/src\/panel\/added\.js.*Illegal return statement/);
  rmSync(join(root, 'src/panel/added.js'));

  writeManifest({ worker: 'src/worker/Background.js' });
  expectFailure(/manifest\.json: invalid local entry "src\/worker\/Background\.js"/);
  writeManifest();
  renameSync(join(root, 'src'), join(root, 'renamed'));
  renameSync(join(root, 'renamed'), join(root, 'Src'));
  expectFailure(/manifest\.json: invalid local entry "src\/worker\/background\.js"/);
  renameSync(join(root, 'Src'), join(root, 'renamed'));
  renameSync(join(root, 'renamed'), join(root, 'src'));

  write('src/worker/nested/first.js', `importScripts('Second.js');`);
  expectFailure(/src\/worker\/nested\/first\.js: invalid local entry "Second\.js"/);
  write('src/worker/nested/first.js', `importScripts('background.js');`);
  expectFailure(/importScripts cycle: src\/worker\/background\.js -> src\/worker\/nested\/first\.js -> src\/worker\/background\.js/);
  write('src/worker/nested/first.js', `const path = 'second.js';\nimportScripts(path);`);
  expectFailure(/src\/worker\/nested\/first\.js:.*literal.*header/);
  write('src/worker/nested/first.js', `importScripts('second.js');`);

  writeManifest({ resources: [] });
  expectFailure(/save-selection\.html.*https:\/\/chatgpt\.com\/\*/);
  writeManifest({ matches: [site] });
  expectFailure(/save-selection\.html.*https:\/\/gemini\.google\.com\/\*/);
  writeManifest({ resources: [savePage, 'icons/48.PNG'] });
  expectFailure(/manifest\.json: invalid local entry "icons\/48\.PNG"/);
  writeManifest();

  write('src/panel/index.html', '<script src=../missing.js></script>');
  expectFailure(/src\/panel\/index\.html: invalid local entry "\.\.\/missing\.js"/);
  write('src/panel/index.html', '<script src="../worker/background.js"></script>');

  write('tests/a.test.js', 'process.exit(7)');
  expectFailure(/tests\/a\.test\.js failed \(exit 7\)/);
  write('tests/a.test.js', 'Promise.reject(new Error("async test failure"))');
  expectFailure(/async test failure/);
} finally {
  rmSync(outside, { recursive: true, force: true });
}

console.log('verification runner tests passed');
