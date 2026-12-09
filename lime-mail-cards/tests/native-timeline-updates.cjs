// Run after native-timeline.cjs, only in its disposable offline profile.
const assert=require('node:assert/strict');
const connect=require('./marionette.cjs');
async function exercise() {
  const {MailServices}=ChromeUtils.importESModule('resource:///modules/MailServices.sys.mjs');
  const {VirtualFolderHelper}=ChromeUtils.importESModule('resource:///modules/VirtualFolderWrapper.sys.mjs');
  if(!Services.io.offline || [...MailServices.accounts.allServers].some(s=>s.type!=='none'))throw Error('Offline synthetic profile required');
  const wait=async fn=>{const end=Date.now()+6000;while(!fn()){if(Date.now()>end)throw Error('Timed out: '+fn);await new Promise(r=>setTimeout(r,40));}};
  const root=MailServices.accounts.localFoldersServer.rootFolder;
  const timeline=[...root.subFolders].find(f=>f.getStringProperty('limeTimeline')==='1');
  const tabmail=document.getElementById('tabmail');tabmail.switchToTab(0);
  const pane=tabmail.currentAbout3Pane;
  pane.folderPane.activeModes=['all'];
  await wait(()=>pane.folderPane.getRowForFolder(timeline.URI));
  pane.displayFolder(timeline.URI);
  await wait(()=>pane.gDBView?.rowCount>0);
  const mails=()=>Array.from({length:pane.gDBView?.rowCount || 0},(_,i)=>i).filter(i=>!(pane.gDBView.getFlagsAt(i)&0x20000000)).map(i=>pane.gDBView.getMsgHdrAt(i).messageId);
  const initial=mails();
  const name='New source '+Date.now();root.createSubfolder(name,null);const added=root.getChildNamed(name);
  const id='new-source-'+Date.now()+'@example.invalid';
  added.QueryInterface(Ci.nsIMsgLocalMailFolder).addMessage('From - '+new Date().toUTCString()+'\nFrom: Test <test@example.invalid>\nTo: Test <test@example.invalid>\nSubject: New source message\nMessage-ID: <'+id+'>\nDate: '+new Date().toUTCString()+'\n\nLocal test message.\n');
  await wait(()=>VirtualFolderHelper.wrapVirtualFolder(timeline).searchFolders.some(f=>f.URI===added.URI));
  await wait(()=>mails().includes(id));
  const dynamic=true;
  pane.quickFilterBar.filterer.setFilterValue('unread',true);pane.quickFilterBar.updateSearch();
  await wait(()=>mails().includes('today@example.invalid') && !mails().includes('day-before@example.invalid'));
  const unread=mails();
  const filterSource='Filter source '+Date.now();root.createSubfolder(filterSource,null);
  await wait(()=>VirtualFolderHelper.wrapVirtualFolder(timeline).searchFolders.some(f=>f.name===filterSource));
  await wait(()=>pane.gViewWrapper._underlyingFolders.some(f=>f.name===filterSource));
  if(!pane.quickFilterBar.filterer.getFilterValue('unread') || mails().includes('day-before@example.invalid'))throw Error('Source update cleared unread filter');
  pane.quickFilterBar.filterer.setFilterValue('unread',null);pane.quickFilterBar.updateSearch();
  await wait(()=>mails().includes('day-before@example.invalid'));
  const restored=pane.gViewWrapper.showGroupedBySort && pane.gDBView.curCustomColumn==='limeCalendarDay';
  added.setFlag(Ci.nsMsgFolderFlags.Archive);
  await wait(()=>!VirtualFolderHelper.wrapVirtualFolder(timeline).searchFolders.some(f=>f.URI===added.URI));
  await wait(()=>!mails().includes(id));
  added.clearFlag(Ci.nsMsgFolderFlags.Archive);
  await wait(()=>mails().includes(id));
  const account=MailServices.accounts.findAccountForServer(root.server);
  if(!account.identities.length){const identity=MailServices.accounts.createIdentity();identity.email='test@example.invalid';account.addIdentity(identity);}
  const identity=account.defaultIdentity, saved=identity.archivesFolderURI;
  try {
    identity.archivesFolderURI=added.URI;
    await wait(()=>!VirtualFolderHelper.wrapVirtualFolder(timeline).searchFolders.some(f=>f.URI===added.URI));
    await wait(()=>!mails().includes(id));
    identity.archivesFolderURI=root.URI;
    await wait(()=>VirtualFolderHelper.wrapVirtualFolder(timeline).searchFolders.length===0);
    await wait(()=>mails().length===0);
  } finally { identity.archivesFolderURI=saved; }
  await wait(()=>mails().includes('today@example.invalid'));
  const ordinary=root.getChildNamed('Входящие — образец');
  pane.displayFolder(ordinary.URI);await wait(()=>pane.gFolder?.URI===ordinary.URI);
  const ordinaryCustom=pane.gDBView.curCustomColumn;
  pane.displayFolder(timeline.URI);await wait(()=>pane.gDBView?.curCustomColumn==='limeCalendarDay');
  await new Promise(r=>setTimeout(r,600));
  let mutations=0;const observer=new pane.MutationObserver(ms=>mutations+=ms.length);
  observer.observe(pane.threadTree,{subtree:true,attributes:true,attributeFilter:['aria-label'],childList:true});
  await new Promise(r=>setTimeout(r,300));observer.disconnect();
  if(mutations>3)throw Error('Idle timeline keeps repainting: '+mutations);
  return {dynamic,unread,restored,emptyScope:true,folderFlags:true,keptFilter:true,idleMutations:mutations,ordinaryCustom,initial};
}
(async()=>{const c=await connect(Number(process.env.THUNDERBIRD_TEST_PORT||28289),process.env.THUNDERBIRD_TEST_PROFILE);try{
 const r=(await c.executeAsync('const done=arguments[arguments.length-1];('+exercise.toString()+')().then(done,e=>done({error:String(e),stack:e.stack}));')).value;
 console.log(JSON.stringify(r,null,2));assert(!r.error,r.error);assert(r.dynamic&&r.restored&&r.emptyScope);assert.notEqual(r.ordinaryCustom,'limeCalendarDay');
 assert(r.unread.includes('today@example.invalid'));assert(r.unread.includes('yesterday@example.invalid'));assert(!r.unread.includes('today-reply@example.invalid'));
}finally{await c.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
