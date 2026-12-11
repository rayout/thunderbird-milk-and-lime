const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('a folder ready after startup is checked on FolderLoaded within the same received-mail scope', async () => {
  let timer, listener, flags, removed;
  const prefs = new Map([['extensions.limecards.autoTags', JSON.stringify({enabled:true})]]);
  const inbox = {URI:'imap://test/INBOX', messages:[]};
  const archive = {URI:'imap://test/Archive', messages:[]};
  const makeHeader = (folder, age = 0) => ({folder, messageKey:1, messageId:folder.URI,
    dateInSeconds:Date.now()/1000-age, mime2DecodedAuthor:'person@example.test'});
  inbox.msgDatabase = {getMsgHdrForKey: () => inbox.messages[0]};
  archive.msgDatabase = {getMsgHdrForKey: () => archive.messages[0]};
  const MailServices = {
    accounts:{allIdentities:[],allServers:[]}, tags:{isValidKey:()=>true},
    headerParser:{parseDecodedHeader:()=>[{email:'person@example.test'}]},
    mfn:{addListener(){},removeListener(){}},
    mailSession:{AddFolderListener(value, mask){listener=value;flags=mask;},RemoveFolderListener(value){removed=value;}},
  };
  const scope = {
    Services:{prefs:{getStringPref:(key,fallback)=>prefs.get(key)||fallback,setStringPref:(key,value)=>prefs.set(key,value)},
      tm:{dispatchToMainThread:callback=>callback()}},
    ChromeUtils:{importESModule:name=>name.includes('MailServices')?{MailServices}:name.includes('mimeParser')?{MimeParser:{}}:{
      setTimeout:callback=>{timer=callback;return 1;},clearTimeout:()=>{timer=null;}}},
    Ci:{nsMsgFolderFlags:{},nsIMsgFolderNotificationService:{},nsIFolderListener:{propertyFlagChanged:1,event:2}},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../experiment/autotags.js'),'utf8'),scope);
  const runtime=scope.LimeAutoTags.create({rules:{},sourceFolders:()=>[inbox],localize:key=>key});
  await timer();timer=null;
  assert.equal(runtime.settings().status.scanned,0);
  assert.equal(flags & 2,2);
  inbox.messages=[makeHeader(inbox),makeHeader(inbox,90*86400)];
  archive.messages=[makeHeader(archive)];
  listener.onFolderEvent(inbox,'FolderLoaded');
  listener.onFolderEvent(archive,'FolderLoaded');
  assert.equal(typeof timer,'function');
  await timer();timer=null;
  assert.equal(runtime.settings().status.scanned,1);
  assert.equal(runtime.settings().status.errors,0);
  listener.onFolderEvent(inbox,'UnrelatedEvent');
  assert.equal(timer,null);
  runtime.configure({enabled:false});
  listener.onFolderEvent(inbox,'FolderLoaded');
  assert.equal(timer,null);
  runtime.stop();
  assert.equal(removed,listener);
  listener.onFolderEvent(inbox,'FolderLoaded');
  assert.equal(timer,null);
});
