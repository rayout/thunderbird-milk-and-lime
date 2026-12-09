const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const scope = { Date, Intl };
const file = path.join(__dirname, '../experiment/timeline.js');
if (fs.existsSync(file)) vm.runInNewContext(fs.readFileSync(file, 'utf8'), scope);
const timeline = () => { assert(scope.LimeTimeline, 'Timeline is available'); return scope.LimeTimeline; };
const labels = {today:'Сегодня', yesterday:'Вчера', dayBefore:'Позавчера'};

test('calendar groups use local midnight, including month/year and DST boundaries', () => {
  process.env.TZ = 'Europe/Moscow';
  assert.equal(timeline().dayNumber(new Date('2026-10-22T21:05:00Z')), 20261023);
  assert.equal(timeline().dayKey(new Date('2026-10-22T21:05:00Z')), '2026-10-23');
  const now = new Date('2027-01-01T00:05:00+03:00');
  assert.equal(timeline().dayLabel('2027-01-01', labels, 'ru', now), 'Сегодня');
  assert.equal(timeline().dayLabel('2026-12-31', labels, 'ru', now), 'Вчера');
  assert.equal(timeline().dayLabel('2026-12-30', labels, 'ru', now), 'Позавчера');
  assert.match(timeline().dayLabel('2026-12-29', labels, 'ru', now), /29.*декабря.*2026/);
  process.env.TZ = 'America/New_York';
  assert.equal(timeline().dayLabel('2026-03-07', labels, 'ru', new Date('2026-03-09T00:05:00-04:00')), 'Позавчера');
});

test('all working subfolders are included but excluded folder subtrees and virtual copies are not', () => {
  const flags = {Trash:1, SentMail:2, Drafts:4, Queue:8, Templates:16, Junk:32, Archive:64, Virtual:128, ImapNoselect:256};
  const folder = (URI, mask = 0, subFolders = []) => ({URI, flags:mask, subFolders, isServer:false});
  const inbox = folder('inbox');
  const project = folder('projects/active');
  const roots = [{isServer:true, subFolders:[inbox, folder('projects',256,[project]),
    folder('archive',64,[folder('archive/2026')]), folder('custom-archive',0,[folder('custom-archive/child')]),
    ...[1,2,4,8,16,32,128].map(mask=>folder('excluded-'+mask,mask,[folder('child-'+mask)]))]}];
  assert.deepEqual(Array.from(timeline().sourceFolders(roots,flags,new Set(['custom-archive'])),f=>f.URI), ['inbox','projects/active']);
  roots[0].subFolders.push(folder('new-folder'));
  assert.deepEqual(Array.from(timeline().sourceFolders(roots,flags,new Set(['custom-archive'])),f=>f.URI), ['inbox','projects/active','new-folder']);
});

test('server search projections are excluded by exact URI without excluding namesakes', () => {
  const item=URI=>({URI,flags:0,subFolders:[],isServer:false});
  const root={isServer:true,subFolders:[item('imap://a/important'),item('imap://b/important'),item('imap://a/Inbox')]};
  assert.deepEqual(Array.from(timeline().sourceFolders([root],{},new Set(),new Set(['imap://a/important'])),f=>f.URI),['imap://b/important','imap://a/Inbox']);
});

test('timeline-only exclusions remove an exact folder subtree without changing the shared source set', () => {
  const item=(URI,subFolders=[])=>({URI,flags:0,subFolders,isServer:false});
  const system=item('imap://a/Inbox/System',[item('imap://a/Inbox/System/Zabbix')]);
  const root={isServer:true,subFolders:[item('imap://a/Inbox'),system,item('imap://a/Other/System')]};
  const shared=Array.from(timeline().sourceFolders([root],{},new Set()),f=>f.URI);
  const feed=Array.from(timeline().sourceFolders([root],{},new Set(),new Set(),new Set([system.URI])),f=>f.URI);
  assert.deepEqual(shared,['imap://a/Inbox','imap://a/Inbox/System','imap://a/Inbox/System/Zabbix','imap://a/Other/System']);
  assert.deepEqual(feed,['imap://a/Inbox','imap://a/Other/System']);
});

test('folder exclusion toggle adds and removes only the selected folder', () => {
  assert.deepEqual(Array.from(timeline().toggleExclusion(new Set(['imap://a/Keep']), 'imap://a/System')), [
    'imap://a/Keep', 'imap://a/System',
  ]);
  assert.deepEqual(Array.from(timeline().toggleExclusion(new Set(['imap://a/Keep', 'imap://a/System']), 'imap://a/System')), [
    'imap://a/Keep',
  ]);
});

test('a child already hidden by an excluded parent is inherited, not a second exclusion', () => {
  const root={URI:'imap://a',isServer:true,parent:null};
  const parent={URI:'imap://a/System',isServer:false,parent:root};
  const child={URI:'imap://a/System/Sentry',isServer:false,parent};
  assert.equal(timeline().exclusionState(parent,new Set([parent.URI])),'exact');
  assert.equal(timeline().exclusionState(child,new Set([parent.URI])),'inherited');
  assert.equal(timeline().exclusionState(child,new Set()),'none');
});

test('an older active timeline wins over a duplicate and the duplicate is retired without deletion', () => {
  const folder=(name,customSortCol)=>({
    name,flags:1,marker:'1',favoriteCleared:false,
    msgDatabase:{dBFolderInfo:{getCharProperty:key=>key==='customSortCol'?customSortCol:''}},
    setStringProperty(key,value){if(key==='limeTimeline')this.marker=value;},
    clearFlag(){this.favoriteCleared=true;this.flags=0;},
  });
  const duplicate=folder('Feed','');
  const previous=folder('Лента','limeCalendarDay');
  assert.equal(timeline().reconcileTimelines([duplicate,previous],'limeCalendarDay','Feed',1),previous);
  assert.equal(previous.marker,'1');
  assert.equal(previous.favoriteCleared,false);
  assert.equal(duplicate.marker,'');
  assert.equal(duplicate.favoriteCleared,true);
});

test('local searches combine native star and exact keyword terms with OR', () => {
  const constants={nsMsgSearchAttrib:{MsgStatus:1,Keywords:2,AgeInDays:5},nsMsgSearchOp:{Is:3,Contains:4,IsLessThan:6},nsMsgMessageFlags:{Marked:8}};
  const makeTerm=()=>({value:{}});
  const important=timeline().searchTerms('important',makeTerm,constants);
  assert.deepEqual(JSON.parse(JSON.stringify(important)),[
    {value:{attrib:1,status:8},attrib:1,op:3,booleanAnd:false},
    {value:{attrib:5,age:30},attrib:5,op:6,booleanAnd:true},
    {value:{attrib:2,str:'important'},attrib:2,op:4,booleanAnd:false},
    {value:{attrib:5,age:30},attrib:5,op:6,booleanAnd:true},
  ]);
  const attention=timeline().searchTerms('attention',makeTerm,constants);
  assert.deepEqual(Array.from(attention.filter(t=>t.attrib===2),t=>t.value.str),['needs-reply','todo','deadline']);
  assert(attention.filter(t=>t.attrib===2).every(t=>t.booleanAnd===false&&t.op===4));
  assert.deepEqual(JSON.parse(JSON.stringify(timeline().searchTerms('timeline',makeTerm,constants))),[
    {value:{attrib:5,age:30},attrib:5,op:6,booleanAnd:true},
  ]);
  assert.equal(timeline().searchString([
    {termAsString:'status,is,flagged'},
    {termAsString:'age in days,is less than,30',booleanAnd:true},
    {termAsString:'tag,contains,important'},
    {termAsString:'age in days,is less than,30',booleanAnd:true},
  ]),'OR (status,is,flagged) AND (age in days,is less than,30) OR (tag,contains,important) AND (age in days,is less than,30)');
});

test('an unchanged local search keeps its warm message database open', () => {
  let cleanups=0;
  const wrapper={
    searchFolderURIs:'folder-a|folder-b',
    searchString:'OR (Keywords,contains,todo)',
    onlineSearch:false,
    cleanUpMessageDatabase(){cleanups++;},
  };
  const sources=[{URI:'folder-a'},{URI:'folder-b'}];
  const terms=[{booleanAnd:false,matchAll:false,termAsString:'Keywords,contains,todo'}];
  assert.equal(timeline().configureSearch(wrapper,sources,terms),false);
  assert.equal(cleanups,0);
});

test('a changed local search updates its definition and closes the old database once', () => {
  let cleanups=0;
  const wrapper={
    searchFolderURIs:'folder-a',
    searchString:'OR (Keywords,contains,todo)',
    onlineSearch:true,
    cleanUpMessageDatabase(){cleanups++;},
  };
  const sources=[{URI:'folder-a'},{URI:'folder-b'}];
  const terms=[{booleanAnd:false,matchAll:false,termAsString:'Keywords,contains,deadline'}];
  assert.equal(timeline().configureSearch(wrapper,sources,terms),true);
  assert.deepEqual(wrapper.searchFolders,sources);
  assert.equal(wrapper.searchString,'OR (Keywords,contains,deadline)');
  assert.equal(wrapper.onlineSearch,false);
  assert.equal(cleanups,1);
});
