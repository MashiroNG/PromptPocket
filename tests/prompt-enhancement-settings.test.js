const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const PromptPocketEnhancement = require('../src/shared/prompt-enhancement.js');
const PromptPocketRuntimeRequest = require('../src/shared/runtime-request.js');

const source = fs.readFileSync(path.join(__dirname, '../src/sidepanel/prompt-enhancement-settings.js'), 'utf8');
const savedURL = 'https://api.example.test/v1';
const otherPath = 'https://api.example.test/v2';
const otherPort = 'https://api.example.test:8443/v1';
const typedKey = 'temporary-test-key';

function control(value = '') {
  const target = new EventTarget();
  let pending;
  return {
    value, dataset: {}, options: [], textContent: '',
    addEventListener(type, listener) {
      target.addEventListener(type, event => { pending = listener(event); });
    },
    dispatch(type) {
      pending = undefined;
      const event = new Event(type, { cancelable: true });
      target.dispatchEvent(event);
      if (type === 'submit') assert.equal(event.defaultPrevented, true, 'submission must stay on the settings page');
      return pending;
    },
    setAttribute() {},
    add(option) { this.options.push(option); },
    replaceChildren(...children) {
      this.options = children;
      this.value = children[0]?.value ?? '';
      this.textContent = children[0]?.textContent ?? '';
    },
    append(child) { this.textContent += child.textContent; }
  };
}

async function setup() {
  const nodes = new Map();
  function getElementById(id) {
    if (!nodes.has(id)) nodes.set(id, control());
    return nodes.get(id);
  }
  const get = name => getElementById(`promptEnhancement${name}`);
  const form = get('Form'), address = get('BaseURL'), model = get('Model'), key = get('ApiKey');
  const status = get('Status'), modelsStatus = get('ModelsStatus'), keyState = get('KeyState');
  const loadModels = getElementById('loadPromptEnhancementModels');
  const auth = [control('bearer'), control('none')];
  form.querySelectorAll = selector => selector.includes('[name=') ? auth : [...nodes.values()].filter(node => node !== form);
  form.querySelector = () => auth.find(input => input.checked);
  const calls = [];
  let inGesture = false;
  vm.runInNewContext(source, {
    PromptPocketEnhancement, PromptPocketRuntimeRequest, URL, performance: { now: () => 0 },
    Option: class { constructor(text, value) { this.text = text; this.value = value; } },
    document: { getElementById, createTextNode: textContent => ({ textContent }), createElement: () => control() },
    chrome: {
      permissions: { request({ origins }) {
        assert.equal(inGesture, true, 'permission must be requested inside the click or submit handler');
        calls.push(origins[0]);
        return Promise.resolve(true);
      } },
      runtime: { sendMessage(message, reply) {
        calls.push(message);
        switch (message.action) {
          case 'getPromptEnhancementConfig':
            return reply({ success: true, config: { baseURL: savedURL, model: 'saved-model', authMode: 'bearer' }, hasApiKey: true });
          case 'listPromptEnhancementModels':
            return reply({ success: true, models: ['saved-model', 'another-model'] });
          case 'savePromptEnhancementConfig':
            return reply({ success: true, config: message.config, hasApiKey: true });
          case 'testPromptEnhancementConfig':
            return reply({ success: true, model: 'another-model' });
          default: throw new Error(`Unexpected message: ${message.action}`);
        }
      } }
    }
  });
  await new Promise(resolve => setImmediate(resolve));
  calls.length = 0;
  function gesture(node, type) {
    inGesture = true;
    try { return node.dispatch(type); } finally { inGesture = false; }
  }
  return {
    model, key, status, modelsStatus, keyState, calls,
    editAddress(value) { address.value = value; address.dispatch('input'); },
    editKey(value) { key.value = value; key.dispatch('input'); },
    chooseModel(value) { model.value = value; model.dispatch('change'); },
    load: () => gesture(loadModels, 'click'),
    submit: () => gesture(form, 'submit')
  };
}

async function selectedModel() {
  const panel = await setup();
  panel.editKey(typedKey);
  await panel.load();
  panel.chooseModel('another-model');
  panel.calls.length = 0;
  return panel;
}

function assertModelsCleared({ model, modelsStatus }) {
  assert.deepEqual(model.options.map(option => option.value), ['']);
  assert.equal(model.value, '');
  assert.equal(model.disabled, true);
  assert.equal(modelsStatus.textContent, '');
}

async function run() {
  const pathChange = await selectedModel();
  pathChange.editAddress(otherPath);
  assertModelsCleared(pathChange);
  assert.equal(pathChange.key.value, typedKey, 'changing just the path must keep the typed key');
  assert.equal(pathChange.status.textContent, '配置已修改，尚未保存。');
  await pathChange.submit();
  assert.deepEqual(pathChange.calls, [], 'editing or submitting an invalidated selection must not request permissions or save');
  pathChange.editAddress(savedURL);
  assertModelsCleared(pathChange);
  await pathChange.load();
  assert.equal(pathChange.calls[1].apiKey, typedKey);
  assert.equal(pathChange.model.disabled, false);

  const trailingSlash = await selectedModel();
  trailingSlash.editAddress(`${savedURL}/`);
  assert.deepEqual(trailingSlash.model.options.map(option => option.value), ['saved-model', 'another-model']);
  assert.equal(trailingSlash.model.value, 'another-model');
  assert.equal(trailingSlash.model.disabled, false);
  assert.match(trailingSlash.modelsStatus.textContent, /已获取 2 个模型/);
  assert.equal(trailingSlash.status.textContent, '配置已修改，尚未保存。');
  assert.equal(trailingSlash.key.value, typedKey);
  assert.deepEqual(trailingSlash.calls, []);
  await trailingSlash.submit();
  const [permission, save, test] = trailingSlash.calls;
  assert.equal(permission, 'https://api.example.test/*');
  assert.equal(save.action, 'savePromptEnhancementConfig');
  assert.equal(save.config.baseURL, savedURL);
  assert.equal(save.config.model, 'another-model');
  assert.equal(save.apiKey, typedKey);
  assert.equal(test.action, 'testPromptEnhancementConfig');
  assert.equal(trailingSlash.status.dataset.state, 'success');

  for (const [address, expectedKey, valid] of [
    [otherPort, '', true], [savedURL.replace('https:', 'http:'), ''],
    ['', ''], ['not a URL', ''], [`${savedURL}?invalid`, typedKey]
  ]) {
    const panel = await selectedModel();
    panel.editAddress(address);
    assertModelsCleared(panel);
    assert.equal(panel.key.value, expectedKey, address);
    if (!valid) {
      await panel.load();
      assert.match(panel.modelsStatus.textContent, /服务地址格式不对/);
      assert.deepEqual(panel.calls, []);
    }
    panel.editAddress(savedURL);
    assertModelsCleared(panel);
    assert.equal(panel.key.value, expectedKey, 'recovering an address must not resurrect a cleared key');
    assert.equal(panel.key.placeholder, '留空沿用已保存的密钥');
    if (!expectedKey) assert.equal(panel.keyState.textContent, '已保存。更换密钥时再填写。');
    assert.deepEqual(panel.calls, []);
    await panel.load();
    assert.equal(panel.calls[1].config.baseURL, savedURL);
    assert.equal(panel.calls[1].apiKey, expectedKey);
    assert.equal(panel.model.disabled, false);
  }
  console.log('prompt enhancement settings tests passed');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
