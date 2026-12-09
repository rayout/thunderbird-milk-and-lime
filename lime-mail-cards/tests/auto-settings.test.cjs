const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../options.js'), 'utf8');
const fields = ['gitlabSenders', 'redmineSenders', 'sentrySenders', 'noiseSenders', 'newsletterTopics', 'aliases'];
const config = { enabled: true, gitlabSenders: ['gitlab@example.invalid'], redmineSenders: [], sentrySenders: [], noiseSenders: [], newsletterTopics: ['Технологии'], aliases: ['@anna'] };
const result = running => ({ config: structuredClone(config), status: { running, scanned: 4, matched: 3, changed: 2, unavailable: 1, errors: 0 } });
const settle = async () => { for (let index = 0; index < 8; index++) await Promise.resolve(); };
function fixture(api) {
  const nodes = new Map();
  function node(id) {
    if (!nodes.has(id)) nodes.set(id, { id, value: '', checked: false, disabled: true, textContent: '', handlers: {}, elements: [],
      addEventListener(type, handler) { this.handlers[type] = handler; },
      replaceChildren() {},
      fire(type) { return this.handlers[type]?.({ preventDefault() {} }); },
    });
    return nodes.get(id);
  }
  const controls = ['autoTagEnabled', ...fields.map(key => 'autoTag_' + key), 'saveAutoTags', 'scanAutoTags', 'refreshAutoTags'];
  node('autoTagForm').elements = controls.map(node);
  const timers = new Map();
  let nextTimer = 0;
  const events = {};
  const scope = {
    document: { getElementById: node, querySelectorAll: () => [], documentElement: {} },
    window: { addEventListener(type, handler) { events[type] = handler; } },
    messenger: {
      i18n: { getMessage: (key, args) => key + (args ? ':' + args.join(',') : ''), getUILanguage: () => 'ru' },
      storage: { local: { get: async () => ({ separateTags: false, onlineAvatars: false, avatarRules: {}, nicknameSenders: [] }) } },
      LimeCards: api,
    },
    setTimeout(callback) { const id = ++nextTimer; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  vm.runInNewContext(source, scope);
  return { node, timers, async tick() { const [id, callback] = timers.entries().next().value; timers.delete(id); callback(); await settle(); }, hide() { events.pagehide(); } };
}

test('settings load and save only configured trimmed distinct values, disabling controls while saving', async () => {
  let saved, finish;
  const f = fixture({ getAutoTagSettings: async () => result(false), setAutoTagSettings: value => { saved = value; return new Promise(resolve => { finish = resolve; }); } });
  await settle();
  assert.equal(f.node('autoTag_gitlabSenders').value, 'gitlab@example.invalid');
  assert.equal(f.node('autoTag_aliases').value, '@anna');
  assert.equal(f.node('autoTagEnabled').checked, true);
  assert.equal(f.node('saveAutoTags').disabled, false);
  f.node('autoTag_gitlabSenders').value = '  new@example.invalid \nnew@example.invalid\n\n';
  f.node('autoTagEnabled').checked = false;
  f.node('autoTagForm').fire('submit');
  assert.equal(f.node('saveAutoTags').disabled, true);
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), { ...config, enabled: false, gitlabSenders: ['new@example.invalid'] });
  finish({ ...result(false), config: saved });
  await settle();
  assert.equal(f.node('saveAutoTags').disabled, false);
  assert.equal(f.node('autoTag_gitlabSenders').value, 'new@example.invalid');
  assert.equal(f.node('status').textContent, 'settingSaved');
});

test('failed initial load allows retry and retry fills existing rules before save becomes available', async () => {
  let fail = true;
  const f = fixture({ getAutoTagSettings: async () => { if (fail) throw Error('unavailable'); return result(false); } });
  await settle();
  assert.equal(f.node('autoTagStatus').textContent, 'settingError');
  assert.equal(f.node('saveAutoTags').disabled, true);
  assert.equal(f.node('refreshAutoTags').disabled, false);
  fail = false;
  f.node('refreshAutoTags').fire('click');
  await settle();
  assert.equal(f.node('autoTag_gitlabSenders').value, 'gitlab@example.invalid');
  assert.equal(f.node('saveAutoTags').disabled, false);
});

test('running status polls, retries transient errors, and pagehide stops future requests', async () => {
  let calls = 0, fail = false;
  const f = fixture({ getAutoTagSettings: async () => { calls++; if (fail) throw Error('transient'); return result(true); } });
  await settle();
  assert.equal(f.node('scanAutoTags').disabled, true);
  assert.equal(f.timers.size, 1);
  fail = true;
  await f.tick();
  assert.equal(calls, 2);
  assert.equal(f.timers.size, 1);
  fail = false;
  await f.tick();
  assert.equal(calls, 3);
  assert.match(f.node('autoTagStatus').textContent, /4,3,2,1,0/u);
  f.hide();
  assert.equal(f.timers.size, 0);
});

test('save failure keeps edits and enables another save', async () => {
  let fail = true;
  const f = fixture({ getAutoTagSettings: async () => result(false), setAutoTagSettings: async () => { if (fail) throw Error('invalid'); return result(false); } });
  await settle();
  f.node('autoTag_aliases').value = '@draft';
  f.node('autoTagForm').fire('submit');
  await settle();
  assert.equal(f.node('autoTagStatus').textContent, 'settingError');
  assert.equal(f.node('autoTag_aliases').value, '@draft');
  assert.equal(f.node('saveAutoTags').disabled, false);
  fail = false;
  f.node('autoTagForm').fire('submit');
  await settle();
  assert.equal(f.node('status').textContent, 'settingSaved');
});
