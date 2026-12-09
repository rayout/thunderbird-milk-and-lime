// Requires native-timeline fixtures and Conversations in an offline test profile.
const assert=require('node:assert/strict');
const connect=require('./marionette.cjs');
async function exercise(addonPath,conversationsPath) {
 const {MailServices}=ChromeUtils.importESModule('resource:///modules/MailServices.sys.mjs');
 if(!Services.io.offline||[...MailServices.accounts.allServers].some(s=>s.type!=='none'))throw Error('Offline synthetic profile required');
 const wait=async fn=>{const end=Date.now()+10000;while(!fn()){if(Date.now()>end)throw Error('Timed out: '+fn);await new Promise(r=>setTimeout(r,50));}};
 const root=MailServices.accounts.localFoldersServer.rootFolder;
 const {AddonManager}=ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
 const install=async path=>{const f=Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile);f.initWithPath(path);return AddonManager.installTemporaryAddon(f);};
 const cards=await AddonManager.getAddonByID("{cc82279d-63ff-4802-841b-5026940f9ed8}");
 if(cards){if(cards.isActive)await cards.disable();await cards.uninstall();}
 await install(addonPath);
 if(!(await AddonManager.getAddonByID("gconversation@xulforum.org"))?.isActive) await install(conversationsPath);
 const project=[...root.descendants].filter(f=>f.name.startsWith('Unread test')).find(f=>{const headers=[...f.messages];return headers.length===3&&headers.every(h=>h.getUint32Property('gloda-id')>=32);});
 if(!project)throw Error('Pre-indexed synthetic conversation fixture required');
 const selectedHeader=[...project.messages][1];
 const tabmail=document.getElementById('tabmail');tabmail.switchToTab(0);
 const pane=tabmail.currentAbout3Pane;
 await wait(()=>[...root.subFolders].some(f=>f.getStringProperty('limeTimeline')==='1'));
 const timeline=[...root.subFolders].find(f=>f.getStringProperty('limeTimeline')==='1');
 pane.displayFolder(timeline.URI);
 pane.paneLayout.messagePaneSplitter.isCollapsed=false;
 await wait(()=>pane.gDBView?.curCustomColumn==='limeCalendarDay');
 const isTarget=i=>{
  if(pane.gDBView.getFlagsAt(i)&0x20000000)return false;
  const h=pane.gDBView.getMsgHdrAt(i);
  return h.folder.URI===project.URI&&h.messageKey===selectedHeader.messageKey;
 };
 await wait(()=>Array.from({length:pane.gDBView?.rowCount||0},(_,i)=>i).some(isTarget));
 const count=pane.gDBView.rowCount;
 const index=Array.from({length:count},(_,i)=>i).find(isTarget);
 await wait(()=>typeof pane.threadPane._oldOnSelect==='function');
 pane.paneLayout.messagePaneSplitter.isCollapsed=false;
 pane.threadTree.selectedIndex=-1;
 pane.threadTree.scrollToIndex(index,true);
 await wait(()=>pane.threadTree.getRowAtIndex(index));
 const row=pane.threadTree.getRowAtIndex(index);
 row.querySelector('.subject').dispatchEvent(new pane.MouseEvent('click',{bubbles:true,button:0,detail:1}));
 await wait(()=>pane.multiMessageBrowser.contentDocument?.querySelectorAll('.messageHeader').length>=3);
 const messages=pane.multiMessageBrowser.contentDocument.querySelectorAll('.messageHeader').length;
 return {messages,rowsBefore:count,rowsAfter:pane.gDBView.rowCount,grouped:pane.gViewWrapper.showGroupedBySort};
}
(async()=>{const c=await connect(Number(process.env.THUNDERBIRD_TEST_PORT||28289),process.env.THUNDERBIRD_TEST_PROFILE);try{
 const r=(await c.executeAsync('const done=arguments[arguments.length-1];('+exercise.toString()+')('+JSON.stringify(process.env.XPI_FILE)+','+JSON.stringify(process.env.CONVERSATIONS_XPI)+').then(done,e=>done({error:String(e),stack:e.stack}));')).value;
 console.log(JSON.stringify(r,null,2));assert(!r.error,r.error);assert.equal(r.messages,3);assert.equal(r.rowsBefore,r.rowsAfter);assert(r.grouped);
}finally{await c.close();}})().catch(e=>{console.error(e);process.exitCode=1});
