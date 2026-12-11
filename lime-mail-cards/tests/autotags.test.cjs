const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const scope = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../experiment/autotags.js'), 'utf8'), scope);
const api = scope.LimeAutoTags;
const plain = value => JSON.parse(JSON.stringify(value));
test('empty configuration never enables mail classification; boundaries reject invalid data', () => {
  assert.equal(api.normalizeConfig({}).enabled, false);
  assert.deepEqual(plain(api.normalizeConfig({gitlabSenders:[' Bot@Example.com ', 'bot@example.com']})).gitlabSenders, ['bot@example.com']);
  for (const input of [{enabled:'true'}, {gitlabSenders:['example.com']}, {aliases:['x\ny']}, {newsletterTopics:Array(201).fill('x')}]) {
    assert.throws(() => api.normalizeConfig(input));
  }
});
test('manual tags stay manual and only owned obsolete tags are removed', () => {
  const result = api.reconcile(['important','noise'], {noise:'old'}, {}, {tags:['todo'],reason:'assigned',protected:true});
  assert.deepEqual(plain(result.add), ['todo']);
  assert.deepEqual(plain(result.remove), ['noise']);
  assert.deepEqual(plain(result.owned), {todo:'assigned'});
  const manual = api.reconcile(['noise','important'], {}, {}, {tags:[],reason:'',protected:true});
  assert.deepEqual(plain(manual.remove), []);
});
test('manual removal survives reclassification and missing owned tags become a correction', () => {
  const desired = {tags:['noise'],reason:'newsletter_digest',protected:false};
  const missing = api.reconcile([], {noise:'newsletter_digest'}, {}, desired);
  assert.deepEqual(plain(missing.add), []);
  assert.deepEqual(plain(missing.correction.blocked), ['noise']);
  const restarted = api.reconcile([], {}, missing.correction, desired);
  assert.deepEqual(plain(restarted.add), []);
});
test('a manually restored tag becomes pinned; duplicate owned tags honor a correction', () => {
  const pinned = api.reconcile(['noise'], {noise:'old'}, {pinned:['noise'],blocked:[]}, {tags:[],reason:'',protected:true});
  assert.deepEqual(plain(pinned.remove), []);
  assert.deepEqual(plain(pinned.owned), {});
  const duplicate = api.reconcile(['noise'], {noise:'old'}, {blocked:['noise']}, {tags:['noise'],reason:'same',protected:false});
  assert.deepEqual(plain(duplicate.remove), ['noise']);
});

test('assignment periods survive reload and are independent of folder order', () => {
  const history = api.assignmentHistory({legacy:1});
  assert.equal(history.active('legacy', 3), false, 'a previous review may have created this timestamp');
  assert.equal(history.record('issue', 30, true), true);
  assert.equal(history.record('issue', 20, false), true);
  assert.equal(history.record('issue', 10, true), true);
  assert.equal(history.record('issue', 20, false), false);
  assert.equal(history.record('review', 11, null), false);
  const loaded = api.assignmentHistory(JSON.parse(history.serialize()));
  for (const [time, active] of [[9,false], [10,true], [19,true], [20,false], [29,false], [30,true]]) {
    assert.equal(loaded.active('issue', time), active);
    assert.equal(loaded.active('review', time), false);
  }
  loaded.record('issue', 30, false);
  loaded.record('issue', 30, true);
  assert.equal(loaded.active('issue', 30), false);
});

test('recalculation removes only owned follow-ups unless the user pinned them', () => {
  const owned = {personal:'gitlab_followup'};
  for (const [previous, correction, expected] of [[owned, {}, ['personal']], [owned, {pinned:['personal']}, []], [{}, {}, []]]) {
    const plan = api.reconcile(['personal','important'], previous, correction, {tags:[]});
    assert.deepEqual(plain(plan.remove), expected);
  }
});
