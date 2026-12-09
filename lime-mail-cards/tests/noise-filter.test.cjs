const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function fixture() {
  const definitions = {};
  const calls = [];
  const manager = {
    filterDefsByName: definitions,
    defineFilter(definition) { definitions[definition.name] = definition; calls.push('define'); },
    killFilter(name) { delete definitions[name]; calls.push('kill'); },
  };
  const scope = { ChromeUtils: { importESModule: () => ({ QuickFilterManager: manager }) },
    Ci: { nsMsgSearchAttrib: { Keywords: 15 }, nsMsgSearchOp: { Contains: 0, DoesntContain: 1 } } };
  const file = path.join(__dirname, '../experiment/noise-filter.js');
  if (fs.existsSync(file)) vm.runInNewContext(fs.readFileSync(file, 'utf8'), scope);
  function pane(timeline = true) {
    const handlers = new Map();
    const nodes = [];
    const container = { append(node) { nodes.push(node); } };
    const filterValues = { unread: true, text: 'query' };
    const win = {
      gFolder: { getStringProperty: () => timeline ? '1' : '' },
      document: {
        getElementById: id => id === 'quickFilterBarContainer' ? container : nodes.flatMap(node => [node, ...(node.children || [])]).find(node => node.id === id),
        createElement(tag) { return { tagName: tag, children: [], append(...items) { this.children.push(...items); }, addEventListener(type, handler) { this[type] = handler; }, removeEventListener(type) { delete this[type]; }, remove() { this.removed = true; } }; },
      },
      addEventListener(type, handler) { handlers.set(type, handler); },
      removeEventListener(type) { handlers.delete(type); },
      quickFilterBar: { filterer: { filterValues, setFilterValue(name, value) { if (value == null) delete filterValues[name]; else filterValues[name] = value; } },
        deferredUpdateSearch() { this.searches = (this.searches || 0) + 1; },
        reflectFiltererState(name) { const def = definitions[name]; def.reflectInDOM(win.document.getElementById(def.domId), filterValues[name]); } },
    };
    return { win, filterValues, nodes, leave() { timeline = false; handlers.get('folderURIChanged')(); } };
  }
  return { scope, definitions, calls, pane };
}

test('noise term is grouped with protection and ANDed with an existing filter', () => {
  const f = fixture();
  assert.equal(typeof f.scope.LimeNoiseFilter?.create, 'function');
  const controller = f.scope.LimeNoiseFilter.create('Скрыть шум');
  const definition = Object.values(f.definitions)[0];
  const terms = [{ existing: true }];
  definition.appendTerms({ createTerm: () => ({ value: {} }) }, terms, true);
  assert.equal(terms[0].existing, true);
  assert.equal(terms[1].booleanAnd, true);
  assert.equal(terms[1].beginsGrouping, true);
  assert.equal(terms.at(-1).endsGrouping, true);
  function visible(keywords) { return terms.slice(1).some(term => term.op === 1 ? !keywords.includes(term.value.str) : keywords.includes(term.value.str)); }
  assert.equal(visible(['noise']), false);
  assert.equal(visible([]), true);
  for (const key of ['important', 'personal', 'todo', 'needs-reply', 'deadline', 'waiting', '$label1']) assert.equal(visible(['noise', key]), true, key);
  assert.equal(terms.slice(2).every(term => term.booleanAnd === false), true);
  const inactive = [];
  definition.appendTerms({ createTerm: () => ({ value: {} }) }, inactive, null);
  assert.equal(inactive.length, 0);
  controller.stop();
});

test('leaving timeline clears only noise state and controller cleanup is idempotent', () => {
  const f = fixture();
  assert.equal(typeof f.scope.LimeNoiseFilter?.create, 'function');
  const controller = f.scope.LimeNoiseFilter.create('Скрыть шум');
  const a = f.pane(), b = f.pane(false);
  const cleanup = controller.attach(a.win);
  controller.attach(b.win);
  assert.equal(f.calls.filter(call => call === 'define').length, 1);
  const definition = Object.values(f.definitions)[0];
  const checkbox = a.win.document.getElementById(definition.domId);
  checkbox.checked = true;
  checkbox.change();
  assert.equal(a.filterValues[definition.name], true);
  assert.equal(b.nodes[0].hidden, true);
  a.leave();
  assert.equal(a.nodes[0].hidden, true);
  assert.equal(a.filterValues[definition.name], undefined);
  assert.deepEqual(a.filterValues, { unread: true, text: 'query' });
  cleanup(); cleanup(); controller.stop(); controller.stop();
  assert.equal(a.nodes[0].removed, true);
  assert.equal(b.nodes[0].removed, true);
  assert.equal(f.calls.filter(call => call === 'kill').length, 1);
});


test('cleanup tolerates a pane whose filterer was not initialized', () => {
  const f = fixture();
  const controller = f.scope.LimeNoiseFilter.create('Hide noise');
  const pane = f.pane(false);
  delete pane.win.quickFilterBar.filterer;
  assert.doesNotThrow(() => controller.attach(pane.win));
  assert.doesNotThrow(() => controller.stop());
});

test('account root without a message database does not abort message-list attachment', () => {
  const f=fixture();const controller=f.scope.LimeNoiseFilter.create('Hide noise');
  const pane=f.pane(false);
  pane.win.gFolder={isServer:true,getStringProperty(){throw Error('NS_MSG_ERROR_FOLDER_SUMMARY_MISSING');}};
  assert.doesNotThrow(()=>controller.attach(pane.win));
  assert.equal(pane.nodes[0].hidden,true);
  controller.stop();
});
