// Requires native-timeline fixtures in an offline synthetic profile.
const assert=require('node:assert/strict');
const connect=require('./marionette.cjs');
async function exercise(path) {
 const {MailServices}=ChromeUtils.importESModule('resource:///modules/MailServices.sys.mjs');
 const {AddonManager}=ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
 if(!Services.io.offline||[...MailServices.accounts.allServers].some(s=>s.type!=='none'))throw Error('Offline synthetic profile required');
 const wait=async fn=>{const end=Date.now()+5000;while(!fn()){if(Date.now()>end)throw Error('Timed out: '+fn);await new Promise(r=>setTimeout(r,40));}};
 const root=MailServices.accounts.localFoldersServer.rootFolder;
 const find=()=>[...root.subFolders].find(f=>f.getStringProperty('limeTimeline')==='1');
 const previous=await AddonManager.getAddonByID('{cc82279d-63ff-4802-841b-5026940f9ed8}');
 if(previous){if(previous.isActive)await previous.disable();await previous.uninstall();}
 if(find().name!=='Почта по дням')find().rename('Почта по дням',null);
 const before=find().getStringProperty('searchFolderUri').split('|').sort();
 const file=Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile);file.initWithPath(path);
 const addon=await AddonManager.installTemporaryAddon(file);
 await wait(()=>find()?.name==='Лента');
 const after=find().getStringProperty('searchFolderUri').split('|').sort();
 const favorite=!!(find().flags&Ci.nsMsgFolderFlags.Favorite);
 const tabmail=document.getElementById('tabmail');tabmail.switchToTab(0);
 const pane=tabmail.currentAbout3Pane;pane.displayFolder(find().URI);
 await wait(()=>pane.gDBView?.curCustomColumn==='limeCalendarDay'&&pane.gDBView.rowCount>0);
 const grouped=pane.gViewWrapper.showGroupedBySort;
 await addon.disable();find().rename('Моя лента',null);await addon.enable();
 await new Promise(r=>setTimeout(r,300));
 const customName=find().name;
 return {name:'Лента',favorite,grouped,copies:[...root.subFolders].filter(f=>f.getStringProperty('limeTimeline')==='1').length,before,after,customName};
}
(async()=>{const c=await connect(Number(process.env.THUNDERBIRD_TEST_PORT||28291),process.env.THUNDERBIRD_TEST_PROFILE);try{
 const r=(await c.executeAsync('const done=arguments[arguments.length-1];('+exercise.toString()+')('+JSON.stringify(process.env.XPI_FILE)+').then(done,e=>done({error:String(e),stack:e.stack}));')).value;
 console.log(JSON.stringify(r,null,2));assert(!r.error,r.error);assert.deepEqual(r.before,r.after);assert(r.favorite);assert(r.grouped);assert.equal(r.copies,1);assert.equal(r.customName,'Моя лента');
}finally{await c.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
