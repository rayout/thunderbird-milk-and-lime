// Run only after native-timeline.cjs in the disposable offline profile.
const assert=require('node:assert/strict');
const connect=require('./marionette.cjs');
async function exercise() {
 const {MailServices}=ChromeUtils.importESModule('resource:///modules/MailServices.sys.mjs');
 const {AddonManager}=ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
 if(!Services.io.offline||[...MailServices.accounts.allServers].some(s=>s.type!=='none'))throw Error('Offline synthetic profile required');
 const wait=async fn=>{const end=Date.now()+5000;while(!fn()){if(Date.now()>end)throw Error('Timed out: '+fn);await new Promise(r=>setTimeout(r,40));}};
 const root=MailServices.accounts.localFoldersServer.rootFolder;
 const timeline=[...root.subFolders].find(f=>f.getStringProperty('limeTimeline')==='1');
 const pane=document.getElementById('tabmail').currentAbout3Pane;
 const addon=await AddonManager.getAddonByID('{cc82279d-63ff-4802-841b-5026940f9ed8}');
 const all=()=>[...root.descendants].filter(f=>!(f.flags&Ci.nsMsgFolderFlags.Virtual)).flatMap(f=>{try{return [...f.messages].map(h=>[h.messageId,h.isRead])}catch{return []}});
 const before=all();
 pane.displayFolder(root.getChildNamed('Входящие — образец').URI);
 await addon.disable();
 pane.displayFolder(timeline.URI);await wait(()=>pane.gDBView?.rowCount>0);
 const fallback={sort:pane.gDBView.sortType,custom:pane.gDBView.curCustomColumn,count:pane.gDBView.rowCount,threaded:pane.gViewWrapper.showThreaded};
 await addon.enable();await wait(()=>pane.gViewWrapper?.showGroupedBySort&&pane.gDBView?.curCustomColumn==='limeCalendarDay');
 const after=all();
 const copies=[...root.subFolders].filter(f=>f.getStringProperty('limeTimeline')==='1').length;
 return {fallback,restored:pane.gViewWrapper.showGroupedBySort,copies,before,after};
}
(async()=>{const c=await connect(Number(process.env.THUNDERBIRD_TEST_PORT||28289),process.env.THUNDERBIRD_TEST_PROFILE);try{
 const r=(await c.executeAsync('const done=arguments[arguments.length-1];('+exercise.toString()+')().then(done,e=>done({error:String(e),stack:e.stack}));')).value;
 console.log(JSON.stringify(r,null,2));assert(!r.error,r.error);assert(r.restored);assert.equal(r.copies,1);assert.notEqual(r.fallback.sort,34);assert.equal(r.fallback.threaded,false);assert.deepEqual(r.before,r.after);
}finally{await c.close();}})().catch(e=>{console.error(e);process.exitCode=1});
