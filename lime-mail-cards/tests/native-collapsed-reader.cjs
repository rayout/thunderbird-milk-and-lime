// Requires Conversations and an indexed Unread test fixture from native-unread.cjs.
// Run only in an offline synthetic profile, with XPI_FILE pointing to the new package.
const assert = require('node:assert/strict');
const connect = require('./marionette.cjs');
async function exercise(xpi) {
  const {MailServices}=ChromeUtils.importESModule('resource:///modules/MailServices.sys.mjs');
  const {AddonManager}=ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
  if(!Services.io.offline || Array.from(MailServices.accounts.allServers).some(s=>s.type!=='none')) throw Error('Offline synthetic profile required');
  const wait=async fn=>{const end=Date.now()+7000;while(!fn()){if(Date.now()>end)throw Error('Timed out: '+fn);await new Promise(r=>setTimeout(r,50));}};
  const file=Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile);file.initWithPath(xpi);
  const addon=await AddonManager.installTemporaryAddon(file);
  if(!Array.from(MailServices.accounts.allServers).some(s=>s.type==='none')) MailServices.accounts.createLocalMailAccount();
  const root=MailServices.accounts.localFoldersServer.rootFolder;
  const account=MailServices.accounts.findAccountForServer(root.server);
  if(!account.identities.length){const identity=MailServices.accounts.createIdentity();identity.email='test@example.invalid';account.addIdentity(identity);}
  const folder=[...root.subFolders].find(f=>f.name.startsWith('Unread test') && [...f.messages].length===3 && [...f.messages].every(h=>h.getUint32Property('gloda-id')>=32));
  if(!folder)throw Error('No indexed fixture');
  const headers=Array.from(folder.messages).sort((a,b)=>a.date-b.date);
  headers.forEach((h,i)=>{h.markRead(i===0);h.setStringProperty('preview','Preview '+i);});
  Services.prefs.setBoolPref('mailnews.mark_message_read.auto',false);
  const tabmail=document.getElementById('tabmail');tabmail.switchToTab(0);
  const pane=tabmail.currentAbout3Pane;
  pane.displayFolder(folder.URI);await wait(()=>pane.gDBView?.rowCount>0);
  pane.gDBView.doCommand(Ci.nsMsgViewCommandType.expandAll);await wait(()=>pane.gDBView.rowCount===3);
  pane.gViewWrapper.showThreaded=true;pane.threadTree.selectedIndex=-1;
  pane.gDBView.doCommand(Ci.nsMsgViewCommandType.collapseAll);
  const row=()=>pane.threadTree.getRowAtIndex(0);
  await wait(()=>row()?.querySelector('.lmc-preview')?.textContent==='Preview 1');
  const before=row().querySelector('.sender').textContent;
  row().querySelector('.subject').dispatchEvent(new pane.MouseEvent('click',{bubbles:true,button:0,detail:1}));
  await wait(()=>pane.multiMessageBrowser.contentDocument.querySelector('.messageHeader.expanded contact-label.author'));
  const expanded=[...pane.multiMessageBrowser.contentDocument.querySelectorAll('.messageHeader.expanded contact-label.author')].map(e=>JSON.parse(e.getAttribute('contactdetails')).email);
  return {rowCount:pane.gDBView.rowCount,collapsed:pane.gViewWrapper.isCollapsedThreadAtIndex(0),expanded};
}
(async()=>{
 const c=await connect(28287,process.env.THUNDERBIRD_TEST_PROFILE);
 try{
  const r=(await c.executeAsync('const done=arguments[arguments.length-1];('+exercise.toString()+')('+JSON.stringify(process.env.XPI_FILE)+').then(done,e=>done({error:String(e),stack:e.stack}));')).value;
  console.log(JSON.stringify(r,null,2));assert(!r.error,r.error);assert.equal(r.rowCount,1);assert(r.collapsed);assert(r.expanded.includes("sender1@example.invalid"));assert(!r.expanded.includes("sender0@example.invalid"));
 }finally{await c.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
