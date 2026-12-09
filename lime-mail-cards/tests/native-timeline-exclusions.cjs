const assert=require('node:assert/strict');
const connect=require('./marionette.cjs');

async function exercise(addonPath) {
 const {MailServices}=ChromeUtils.importESModule('resource:///modules/MailServices.sys.mjs');
 const {AddonManager}=ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
 if(!Services.io.offline || [...MailServices.accounts.allServers].some(server=>server.type!=='none'))throw Error('Offline synthetic profile required');
 const id='{cc82279d-63ff-4802-841b-5026940f9ed8}';
 const existing=await AddonManager.getAddonByID(id);if(existing){if(existing.isActive)await existing.disable();await existing.uninstall();}
 const file=Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile);file.initWithPath(addonPath);
 const addon=await AddonManager.installTemporaryAddon(file);if(!addon.isActive)await addon.enable();
 const wait=async fn=>{const end=Date.now()+10000;while(!await fn()){if(Date.now()>end)throw Error('Timed out: '+fn);await new Promise(resolve=>setTimeout(resolve,40));}};
 const root=MailServices.accounts.localFoldersServer.rootFolder;
 if(!root.containsChildNamed('Timeline exclusion parent'))root.createSubfolder('Timeline exclusion parent',null);
 const parent=root.getChildNamed('Timeline exclusion parent');
 if(!parent.containsChildNamed('Child'))parent.createSubfolder('Child',null);
 const child=parent.getChildNamed('Child');
 const find=kind=>[...root.subFolders].find(folder=>folder.getStringProperty('limeLocalSearch')===kind);
 const timeline=()=>[...root.subFolders].find(folder=>folder.getStringProperty('limeTimeline')==='1');
 const pane=document.getElementById('tabmail').currentAbout3Pane;
 await wait(()=>find('important')&&find('attention')&&timeline()&&pane.document.getElementById('lmc-folder-timeline-toggle'));
 const pref='extensions.limecards.timelineExcludedFolders';
 const previous=Services.prefs.getStringPref(pref,'[]');
 const scope=folder=>folder.msgDatabase.dBFolderInfo.getCharProperty('searchFolderUri').split('|');
 const popup=pane.document.getElementById('folderPaneContext');
 const item=pane.document.getElementById('lmc-folder-timeline-toggle');
 try {
  Services.prefs.setStringPref(pref,'[]');
  await wait(()=>scope(timeline()).includes(parent.URI)&&scope(timeline()).includes(child.URI));
  pane.folderPaneContextMenu.setOverrideFolder(parent);
  popup.dispatchEvent(new pane.Event('popupshowing'));
  const excludeLabel=item.label;
  const menuAvailable=!item.hidden&&!!excludeLabel;
  item.dispatchEvent(new pane.Event('command',{bubbles:true}));
  await wait(()=>!scope(timeline()).includes(parent.URI)&&!scope(timeline()).includes(child.URI));
  const otherViewsKeepFolders=[find('important'),find('attention')].every(folder=>scope(folder).includes(parent.URI)&&scope(folder).includes(child.URI));
  pane.folderPaneContextMenu.setOverrideFolder(child);
  popup.dispatchEvent(new pane.Event('popupshowing'));
  const inheritedChildHasNoSecondToggle=item.hidden;
  pane.folderPaneContextMenu.setOverrideFolder(parent);
  popup.dispatchEvent(new pane.Event('popupshowing'));
  const labelChanges=item.label!==excludeLabel;
  item.dispatchEvent(new pane.Event('command',{bubbles:true}));
  await wait(()=>scope(timeline()).includes(parent.URI)&&scope(timeline()).includes(child.URI));
  return {version:addon.version,menuAvailable,subtreeExcluded:true,otherViewsKeepFolders,inheritedChildHasNoSecondToggle,labelChanges,subtreeRestored:true};
 } finally {
  pane.folderPaneContextMenu.clearOverrideFolder();
  Services.prefs.setStringPref(pref,previous);
 }
}

(async()=>{const client=await connect(Number(process.env.THUNDERBIRD_TEST_PORT||28291),process.env.THUNDERBIRD_TEST_PROFILE);try{
 const result=(await client.executeAsync('const done=arguments[arguments.length-1];('+exercise.toString()+')('+JSON.stringify(process.env.XPI_FILE)+').then(done,error=>done({error:String(error),stack:error.stack}));')).value;
 console.log(JSON.stringify(result,null,2));
 assert(!result.error,result.error);
 assert.equal(result.version,'0.5.8');
 for(const key of ['menuAvailable','subtreeExcluded','otherViewsKeepFolders','inheritedChildHasNoSecondToggle','labelChanges','subtreeRestored'])assert.equal(result[key],true,key);
}finally{await client.close();}})().catch(error=>{console.error(error);process.exitCode=1});
