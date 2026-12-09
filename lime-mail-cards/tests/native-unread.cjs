// Run only in an offline synthetic profile, with XPI_FILE pointing to the new package.
const assert = require('node:assert/strict');
const connect = require('./marionette.cjs');
async function exercise(xpi) {
  const {MailServices}=ChromeUtils.importESModule('resource:///modules/MailServices.sys.mjs');
  const {AddonManager}=ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
  if(!Services.io.offline || Array.from(MailServices.accounts.allServers).some(s=>s.type!=='none')) throw Error('Offline synthetic profile required');
  const wait=async fn=>{const end=Date.now()+7000;while(!fn()){if(Date.now()>end)throw Error('Timed out: '+fn);await new Promise(r=>setTimeout(r,50));}};
  if((await AddonManager.getAddonByID('gconversation@xulforum.org'))?.isActive)throw Error('Run native reader check with Conversations disabled');
  const file=Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile);file.initWithPath(xpi);
  const addon=await AddonManager.installTemporaryAddon(file);
  if(!Array.from(MailServices.accounts.allServers).some(s=>s.type==='none')) MailServices.accounts.createLocalMailAccount();
  const root=MailServices.accounts.localFoldersServer.rootFolder;
  const account=MailServices.accounts.findAccountForServer(root.server);
  if(!account.identities.length){const identity=MailServices.accounts.createIdentity();identity.email='test@example.invalid';account.addIdentity(identity);}
  const name='Unread test '+Date.now();root.createSubfolder(name,null);const folder=root.getChildNamed(name);
  for(let i=0;i<3;i++)folder.QueryInterface(Ci.nsIMsgLocalMailFolder).addMessage([
    'From - Mon Oct 19 08:00:00 2026','From: Sender '+i+' <sender'+i+'@example.invalid>','To: test@example.invalid',
    'Subject: '+(i?'Re: ':'')+'Unread selection','Message-ID: <unread-'+i+'@example.invalid>',
    ...(i?['References: <unread-0@example.invalid>','In-Reply-To: <unread-0@example.invalid>']:[]),
    'Date: Mon, 19 Oct 2026 08:0'+i+':00 +0000','MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8','','Body '+i,''].join('\r\n'));
  const headers=Array.from(folder.messages).sort((a,b)=>a.date-b.date);
  headers.forEach((h,i)=>{h.markRead(i===0);h.setStringProperty('preview','Preview '+i);});
  for(const [key,name] of [['lmc-test-root','Old root tag'],['lmc-test-shared','Unread tag'],['lmc-test-last','Latest tag']]) {
    if(!MailServices.tags.isValidKey(key))MailServices.tags.addTagForKey(key,name,'#789e30','');
  }
  folder.addKeywordsToMessages([headers[0]],'lmc-test-root lmc-test-shared');
  folder.addKeywordsToMessages([headers[1]],'lmc-test-shared');
  folder.addKeywordsToMessages([headers[2]],'lmc-test-last');
  Services.prefs.setBoolPref('mailnews.mark_message_read.auto',false);
  const tabmail=document.getElementById('tabmail');tabmail.switchToTab(0);
  const pane=tabmail.currentAbout3Pane;
  pane.displayFolder(folder.URI);await wait(()=>pane.gDBView?.rowCount>0);
  pane.gDBView.doCommand(Ci.nsMsgViewCommandType.expandAll);await wait(()=>pane.gDBView.rowCount===3);
  pane.gViewWrapper.showThreaded=true;pane.threadTree.selectedIndex=-1;
  pane.gDBView.doCommand(Ci.nsMsgViewCommandType.collapseAll);
  const row=()=>pane.threadTree.getRowAtIndex(0);
  await wait(()=>row()?.querySelector('.lmc-preview')?.textContent==='Preview 1');
  await wait(()=>pane.getComputedStyle(row().querySelector('.card-container')).backgroundColor==='rgb(238, 245, 217)' && pane.getComputedStyle(row().querySelector('.thread-card-button')).backgroundColor==='rgb(212, 245, 91)');
  const before=row().querySelector('.sender').textContent;
  const styles={unread:row().classList.contains('lmc-unread'),weight:pane.getComputedStyle(row().querySelector('.subject')).fontWeight,
    background:pane.getComputedStyle(row().querySelector('.card-container')).backgroundColor,
    badge:pane.getComputedStyle(row().querySelector('.thread-card-button')).backgroundColor};
  const shownTags=[...row().querySelectorAll('.lmc-tag-name')].map(e=>e.textContent);
  if(shownTags.includes('Old root tag') || !shownTags.includes('Unread tag') || !shownTags.includes('Latest tag'))throw Error('Wrong unread tag union');
  [...row().querySelectorAll('.lmc-tag')].find(e=>e.textContent.includes('Unread tag')).querySelector('.lmc-tag-remove').click();
  await wait(()=>!headers[1].getStringProperty('keywords').includes('lmc-test-shared'));
  if(!headers[0].getStringProperty('keywords').includes('lmc-test-shared'))throw Error('Read message tag was removed');
  row().querySelector('.subject').dispatchEvent(new pane.MouseEvent('click',{bubbles:true,button:0,detail:1}));
  if(pane.gDBView.rowCount!==1 || !pane.gViewWrapper.isCollapsedThreadAtIndex(0))throw Error('Click expanded the thread');
  pane.threadTree.selectedIndex=-1;headers.forEach(h=>h.markRead(true));
  pane.gDBView.doCommand(Ci.nsMsgViewCommandType.collapseAll);
  await wait(()=>row()?.querySelector('.lmc-preview')?.textContent==='Preview 2');
  const fallback=row().querySelector('.lmc-preview').textContent;
  await wait(()=>!row().classList.contains('lmc-unread'));
  await new Promise(resolve=>setTimeout(resolve,250));
  if(pane.getComputedStyle(row().querySelector('.thread-card-button')).backgroundColor==='rgb(212, 245, 91)')throw Error('Read thread badge remains lime');
  if(pane.getComputedStyle(row().querySelector('.subject')).fontWeight!=='400')throw Error('Read thread remains bold');
  await wait(()=>row().querySelectorAll('.lmc-tag-name').length===1);
  if(row().querySelector('.lmc-tag-name').textContent!=='Latest tag')throw Error('Wrong all-read tags');
  pane.threadTree.selectedIndex=-1;headers[0].markRead(false);
  await wait(()=>row()?.querySelector('.lmc-preview')?.textContent==='Preview 0');
  row().querySelector('.subject').dispatchEvent(new pane.MouseEvent('click',{bubbles:true,button:0,detail:1}));
  if(pane.gDBView.rowCount!==1)throw Error('Root click expanded the thread');
  await addon.disable();
  return {before,collapsed:true,fallback,styles,tagSelection:true,removed:!row().classList.contains('lmc-card')};
}
(async()=>{
 const c=await connect(28287,process.env.THUNDERBIRD_TEST_PROFILE);
 try{
  const r=(await c.executeAsync('const done=arguments[arguments.length-1];('+exercise.toString()+')('+JSON.stringify(process.env.XPI_FILE)+').then(done,e=>done({error:String(e),stack:e.stack}));')).value;
  console.log(JSON.stringify(r,null,2));assert(!r.error,r.error);assert(r.styles.unread);assert.equal(r.styles.weight,'700');assert.equal(r.styles.background,'rgb(238, 245, 217)');assert.equal(r.styles.badge,'rgb(212, 245, 91)');assert(r.before.includes('Sender 1'));assert(r.collapsed);assert.equal(r.fallback,'Preview 2');assert(r.removed);
 }finally{await c.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
