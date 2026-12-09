// Only an offline, disposable profile with no real accounts is accepted.
const assert = require('node:assert/strict');
const connect = require('./marionette.cjs');
async function exercise(addonPath) {
  const {MailServices} = ChromeUtils.importESModule('resource:///modules/MailServices.sys.mjs');
  const {AddonManager} = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
  if (!Services.io.offline || [...MailServices.accounts.allServers].some(s=>s.type!=='none')) throw Error('Offline synthetic profile required');
  const wait = async fn => { const end=Date.now()+8000; while(!fn()) { if(Date.now()>end) throw Error('Timed out: '+fn); await new Promise(r=>setTimeout(r,40)); } };
  if (![...MailServices.accounts.allServers].length) MailServices.accounts.createLocalMailAccount();
  const root=MailServices.accounts.localFoldersServer.rootFolder;
  const folder=(parent,name,flag=0)=>{if(!parent.containsChildNamed(name))parent.createSubfolder(name,null);const f=parent.getChildNamed(name);if(flag)f.setFlag(flag);return f;};
  const flags=Ci.nsMsgFolderFlags;
  const inbox=folder(root,'Входящие — образец',flags.Inbox);
  const projects=folder(root,'Рабочие проекты');
  const project=folder(projects,'Обсуждения');
  const archive=folder(root,'Архив — образец',flags.Archive);
  const excluded=[folder(archive,'2026'),folder(root,'Спам — образец',flags.Junk),folder(root,'Корзина — образец',flags.Trash),folder(root,'Отправленные — образец',flags.SentMail),folder(root,'Черновики — образец',flags.Drafts)];
  const add=(f,id,days,hour,read=false,subject=id,replyTo='')=>{
    const encoded = value => '=?UTF-8?B?' + btoa(unescape(encodeURIComponent(value))) + '?=';
    const date=new Date();date.setDate(date.getDate()-days);date.setHours(hour,15,0,0);
    const existing=[...f.messages].find(h=>h.messageId===id+'@example.invalid');
    if(existing){existing.subject=encoded(subject);existing.author=encoded('Анна Смирнова')+' <anna@example.invalid>';existing.date=date.valueOf()*1000;existing.markRead(read);return existing;}
    f.QueryInterface(Ci.nsIMsgLocalMailFolder).addMessage('From - '+date.toUTCString()+'\nFrom: '+encoded('Анна Смирнова')+' <anna@example.invalid>\nTo: Test <test@example.invalid>\nSubject: '+encoded(subject)+'\nMessage-ID: <'+id+'@example.invalid>\n'+(replyTo?'References: <'+replyTo+'@example.invalid>\nIn-Reply-To: <'+replyTo+'@example.invalid>\n':'')+'Date: '+date.toUTCString()+'\nMIME-Version: 1.0\nContent-Type: text/plain; charset=UTF-8\n\nSynthetic message for timeline testing.\n');
    const h=[...f.messages].find(h=>h.messageId===id+'@example.invalid');h.markRead(read);h.setStringProperty('preview','Пример письма из '+f.name);return h;
  };
  add(inbox,'today',0,12,false,'Встреча команды в понедельник');
  const todayReply=add(project,'today-reply',0,10,true,'Re: План работ на следующую неделю','yesterday');
  const yesterday=add(project,'yesterday',1,16,false,'План работ на следующую неделю');
  add(inbox,'yesterday-other',1,14,true,'Отдельная переписка за вчера');
  add(inbox,'day-before',2,11,true,'Материалы для обсуждения');
  add(project,'older',5,9,true,'Итоги прошедшей недели');
  todayReply.setStringProperty('preview','Уже прочитанный ответ');
  yesterday.setStringProperty('preview','Первое непрочитанное письмо цепочки');
  for(const header of project.messages)if(header.messageId.startsWith('latest-reply-'))header.markRead(true);
  excluded.forEach((f,i)=>add(f,'excluded-'+i,0,8));
  const file=Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile);file.initWithPath(addonPath);
  const pane=document.getElementById('tabmail').currentAbout3Pane;
  pane.displayFolder(inbox.URI);
  const addon=await AddonManager.installTemporaryAddon(file);
  await new Promise(r=>setTimeout(r,700));
  const timeline=[...root.subFolders].find(f=>f.getStringProperty('limeTimeline')==='1');
  if(!timeline)return {created:false};
  pane.paneLayout.messagePaneSplitter.isCollapsed=true;
  pane.displayFolder(timeline.URI);
  await wait(()=>pane.gViewWrapper?.showGroupedBySort&&pane.gDBView?.curCustomColumn==='limeCalendarDay'&&pane.gDBView.rowCount>0);
  await new Promise(r=>setTimeout(r,700));
  const rows=Array.from({length:pane.gDBView.rowCount},(_,i)=>({dummy:!!(pane.gDBView.getFlagsAt(i)&0x20000000),id:pane.gDBView.getMsgHdrAt(i).messageId}));
  const expectedLabels=Services.locale.appLocaleAsBCP47.startsWith('ru')?['Сегодня','Вчера','Позавчера']:['Today','Yesterday','Day before yesterday'];
  const labels=[];
  for(let i=0;i<rows.length;i++)if(rows[i].dummy){
    pane.threadTree.scrollToIndex(i,true);await wait(()=>pane.threadTree.getRowAtIndex(i));await new Promise(r=>setTimeout(r,80));
    labels.push(pane.threadTree.getRowAtIndex(i)?.querySelector('.subject, .subject-line, .subjectcol-column .cell-text')?.textContent);
  }
  const before=[...inbox.messages,...project.messages].map(h=>[h.messageId,h.isRead]);
  pane.threadTree.selectedIndex=-1;
  const {VirtualFolderHelper}=ChromeUtils.importESModule('resource:///modules/VirtualFolderWrapper.sys.mjs');
  const scope=VirtualFolderHelper.wrapVirtualFolder(timeline).searchFolders.map(f=>f.name);
  return {created:true,grouped:pane.gViewWrapper.showGroupedBySort,rows,labels,expectedLabels,scope,before,uri:timeline.URI,version:addon.version};
}
(async()=>{
  const c=await connect(Number(process.env.THUNDERBIRD_TEST_PORT||28289),process.env.THUNDERBIRD_TEST_PROFILE);
  try {
    const r=(await c.executeAsync('const done=arguments[arguments.length-1];('+exercise.toString()+')('+JSON.stringify(process.env.XPI_FILE)+').then(done,e=>done({error:String(e),stack:e.stack}));')).value;
    console.log(JSON.stringify(r,null,2));assert(!r.error,r.error);assert(r.created,'Timeline folder is created');assert(r.grouped);
    assert.equal(r.rows.filter(row=>!row.dummy && ['today@example.invalid','today-reply@example.invalid','yesterday@example.invalid','yesterday-other@example.invalid','day-before@example.invalid','older@example.invalid'].includes(row.id)).length,6);
    assert(r.rows.every(row=>!row.id.startsWith('excluded-')));
    for(const label of r.expectedLabels)assert(r.labels.includes(label),label);
  } finally { await c.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
