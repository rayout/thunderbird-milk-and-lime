const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function classifyMime(parts, {status = '', rawSize = 1000} = {}) {
  let timer;
  const classified = [];
  const writes = [];
  const stored = {keywords: ''};
  const raw = 'x'.repeat(rawSize);
  const header = {
    messageSize: rawSize, messageKey: 1, messageId: 'synthetic@example.test', flags: 1,
    dateInSeconds: Date.now() / 1000, mime2DecodedAuthor: 'git@example.test',
    mime2DecodedSubject: 'Pipeline succeeded',
    getStringProperty: key => stored[key] || '',
    setStringProperty: (key, value) => { stored[key] = value; },
  };
  const folder = {
    URI: 'mailbox://synthetic', server: {type: 'none'}, messages: [header],
    msgDatabase: {getMsgHdrForKey: () => header}, getMsgInputStream: () => ({raw}),
    addKeywordsToMessages: (messages, tags) => { writes.push(tags); },
    removeKeywordsFromMessages: () => assert.fail('fresh message has no engine-owned tags to remove'),
  };
  header.folder = folder;
  const config = {enabled: true, gitlabSenders: ['git@example.test'], aliases: ['@alex']};
  const MimeParser = {
    extractHeaders: () => ({getRawHeader: name => name === 'x-gitlab-pipeline-status' && status ? [status] : null}),
    parseSync(input, emitter) {
      assert.equal(input, raw);
      for (const part of parts) {
        const contentType = new Map(part.name ? [['name', part.name]] : []);
        contentType.type = part.type;
        emitter.startPart(part.number, {contentType, getRawHeader: name => name === 'content-disposition' && part.disposition ? [part.disposition] : null});
        for (const data of part.chunks || [part.text || '']) emitter.deliverPartData(part.number, data);
      }
    },
  };
  const MailServices = {
    accounts: {allIdentities: [], allServers: [{type: 'none', rootFolder: folder}]},
    tags: {isValidKey: () => true},
    mfn: {addListener() {}, removeListener() {}},
    mailSession:{AddFolderListener(){},RemoveFolderListener(){}},
    headerParser: {parseDecodedHeader: () => [{email: 'git@example.test'}]},
  };
  const scope = {
    Services: {
      prefs: {getStringPref: name => name === 'extensions.limecards.autoTags' ? JSON.stringify(config) : '{}', setStringPref() {}},
      tm: {dispatchToMainThread: callback => callback()},
    },
    ChromeUtils: {importESModule: name => name.includes('MailServices') ? {MailServices} : name.includes('mimeParser') ? {MimeParser} : {
      setTimeout: callback => { timer = callback; return 1; }, clearTimeout() {},
    }},
    Ci: {nsMsgMessageFlags: {Offline: 1}, nsMsgFolderFlags: {}, nsIFolderListener:{propertyFlagChanged:1}, nsIMsgFolderNotificationService: {msgAdded: 1, msgsClassified: 2, msgsMoveCopyCompleted: 4, msgPropertyChanged: 8}},
    Cc: {
      '@mozilla.org/binaryinputstream;1': {createInstance: () => ({setInputStream(input) { this.raw = input.raw; }, readArrayBuffer(size, buffer) { const bytes=Buffer.from(this.raw.slice(0,size),'binary');new Uint8Array(buffer).set(bytes);return bytes.length; }, close() {}})},
      '@mozilla.org/parserutils;1': {getService: () => ({convertToPlainText: html => html.replace(/<[^>]*>/g, '')})},
    },
  };
  for (const file of ['mail-rules', 'autotags']) vm.runInNewContext(fs.readFileSync(path.join(__dirname, `../experiment/${file}.js`), 'utf8'), scope);
  const rules = {classify(message, settings) { classified.push(message); return scope.LimeMailRules.classify(message, settings); }};
  const runtime = scope.LimeAutoTags.create({rules, sourceFolders: () => [folder], localize: key => key});
  assert.equal(typeof timer, 'function');
  await timer();
  runtime.stop();
  assert.equal(classified.length, 1);
  return {message: classified[0], writes, status: runtime.settings().status};
}

test('decoded plain text truncation prevents noise even below the raw stream limit', async () => {
  const result = await classifyMime([{number: '', type: 'text/plain', chunks: ['ordinary stats '.repeat(2400), '\nRecovery after production error']}], {status: 'success', rawSize: 40000});
  assert.equal(result.message.body.length, 32768);
  assert.equal(result.message.truncated, true);
  assert.deepEqual(result.writes, []);
  assert.equal(result.status.errors, 0);
});

test('combining individually complete plain parts cannot conceal total body truncation', async () => {
  const result = await classifyMime([
    {number: '1', type: 'text/plain', text: 'A'.repeat(20000)},
    {number: '2', type: 'text/plain', text: 'B'.repeat(20000) + '\nProduction recovery'},
  ], {status: 'success', rawSize: 45000});
  assert.equal(result.message.truncated, true);
  assert.deepEqual(result.writes, []);
});

test('HTML markup may be longer than the text limit when complete converted text is short', async () => {
  const result = await classifyMime([{number: '', type: 'text/html', text: '<span data-padding="' + 'x'.repeat(40000) + '">All jobs passed.</span>'}], {status: 'success', rawSize: 45000});
  assert.equal(result.message.body, 'All jobs passed.');
  assert.equal(result.message.truncated, false);
  assert.deepEqual(result.writes, ['noise']);
});

test('converted HTML text truncation cannot hide an incident marker in the omitted tail', async () => {
  const result = await classifyMime([{number: '', type: 'text/html', text: '<p>' + 'All jobs passed. '.repeat(2200) + '\nProduction recovery</p>'}], {status: 'success', rawSize: 40000});
  assert.equal(result.message.truncated, true);
  assert.deepEqual(result.writes, []);
});

test('inline named text files cannot replace the HTML message body or create a personal tag', async () => {
  for (const attachment of [
    {disposition: 'inline; filename="trace.txt"'},
    {disposition: "inline; filename*=UTF-8''trace.txt"},
    {name: 'trace.txt'},
  ]) {
    const result = await classifyMime([
      {number: '', type: 'multipart/mixed'},
      {number: '1', type: 'text/html', text: '<p>Hello, ordinary message.</p>'},
      {number: '2', type: 'text/plain', text: '@alex copied log text', ...attachment},
    ]);
    assert.equal(result.message.body, 'Hello, ordinary message.');
    assert.deepEqual(result.writes, []);
    assert.equal(result.status.errors, 0);
  }
});

test('attached multipart descendants and nested messages never become the current message body', async () => {
  const result = await classifyMime([
    {number: '', type: 'multipart/mixed'},
    {number: '1', type: 'text/plain', text: 'A fresh ordinary comment.'},
    {number: '2', type: 'multipart/mixed', disposition: 'attachment'},
    {number: '2.1', type: 'text/plain', text: '@alex in attached document'},
    {number: '3$', type: 'text/plain', text: '@alex in attached email'},
  ]);
  assert.equal(result.message.body, 'A fresh ordinary comment.');
  assert.deepEqual(result.writes, []);
});
