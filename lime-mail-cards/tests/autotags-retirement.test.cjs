const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('retired Sentry importance is removed from old unavailable mail without changing manual tags or seen state', async () => {
  for (const sentrySenders of [[], ['alerts@example.test']]) {
    let timer, listener, parsed = 0;
    const corrections = {pinned: {pinned:['important'], blocked:[]}};
    const prefs = new Map([
      ['extensions.limecards.autoTags', JSON.stringify({enabled:true,sentrySenders})],
      ['extensions.limecards.autoCorrections', JSON.stringify(corrections)],
    ]);
    const folder = {URI:'imap://test/INBOX', server:{type:'imap'}, messages:[],
      getMsgInputStream:()=>assert.fail('retirement must not fetch message bodies')};
    const makeHeader = (messageId, owned, keywords = 'important personal', age = 90) => {
      const stored = {keywords,lmcAutoTags:JSON.stringify(owned)};
      return {folder,messageId,messageKey:folder.messages.length+1,dateInSeconds:Date.now()/1000-age*86400,
        flags:2,isRead:true,mime2DecodedAuthor:'alerts@example.test',stored,
        getStringProperty:key=>stored[key] || '',setStringProperty:(key,value)=>{stored[key]=value;}};
    };
    for (const [id, owned, age] of [
      ['retired',{important:'sentry_production_error',personal:'gitlab_mentioned'},90],
      ['pinned',{important:'sentry_production_error',personal:'gitlab_mentioned'},90],
      ['manual',{personal:'gitlab_mentioned'},0],
      ['other',{important:'other_reason',personal:'gitlab_mentioned'},90],
    ]) folder.messages.push(makeHeader(id,owned,'important personal',age));
    folder.msgDatabase = {getMsgHdrForKey: key => folder.messages.find(header=>header.messageKey===key)};
    const removed = [];
    folder.removeKeywordsFromMessages = (headers, keyword) => {
      assert.equal(keyword,'important');
      for (const header of headers) {
        removed.push(header.messageId);
        const old = header.stored.keywords;
        header.stored.keywords = old.split(' ').filter(tag=>tag!==keyword).join(' ');
        listener.msgPropertyChanged(header,'keywords',old,header.stored.keywords);
      }
    };
    const MailServices = {accounts:{allIdentities:[],allServers:[]},tags:{isValidKey:()=>true},
      headerParser:{parseDecodedHeader:()=>{parsed++;return [{email:'alerts@example.test'}];}},
      mfn:{addListener:value=>{listener=value;},removeListener(){}},
      mailSession:{AddFolderListener(){},RemoveFolderListener(){}}};
    const scope = {
      Services:{prefs:{getStringPref:(key,fallback)=>prefs.get(key)||fallback,setStringPref:(key,value)=>prefs.set(key,value)},tm:{dispatchToMainThread:callback=>callback()}},
      ChromeUtils:{importESModule:name=>name.includes('MailServices')?{MailServices}:name.includes('mimeParser')?{MimeParser:{}}:{setTimeout:callback=>{timer=callback;return 1;},clearTimeout(){}}},
      Ci:{nsMsgMessageFlags:{Offline:1},nsMsgFolderFlags:{},nsIMsgFolderNotificationService:{},nsIFolderListener:{}},
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../experiment/autotags.js'),'utf8'),scope);
    const runtime=scope.LimeAutoTags.create({rules:{classify:()=>assert.fail('unavailable bodies cannot classify')},sourceFolders:()=>[folder],localize:key=>key});
    await timer();
    assert.deepEqual(removed,['retired']);
    assert.equal(parsed,1,'old retired messages must not enter normal classification');
    assert.equal(folder.messages[0].stored.keywords,'personal');
    assert.deepEqual(JSON.parse(folder.messages[0].stored.lmcAutoTags),{personal:'gitlab_mentioned'});
    assert.equal(folder.messages[1].stored.keywords,'important personal');
    assert.deepEqual(JSON.parse(folder.messages[1].stored.lmcAutoTags),{personal:'gitlab_mentioned'});
    assert.deepEqual(JSON.parse(folder.messages[2].stored.lmcAutoTags),{personal:'gitlab_mentioned'});
    assert.deepEqual(JSON.parse(folder.messages[3].stored.lmcAutoTags),{important:'other_reason',personal:'gitlab_mentioned'});
    assert.equal(folder.messages[2].stored.keywords,'important personal');
    assert.equal(folder.messages[3].stored.keywords,'important personal');
    assert.deepEqual(JSON.parse(prefs.get('extensions.limecards.autoCorrections')),corrections);
    assert.ok(folder.messages.every(header=>header.flags===2 && header.isRead));
    assert.equal(runtime.settings().status.errors,0);
    runtime.scan();
    await timer();
    assert.deepEqual(removed,['retired']);
    runtime.stop();
  }
});
