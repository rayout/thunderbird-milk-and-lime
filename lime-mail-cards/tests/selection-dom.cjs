const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const browser = require('./browser.cjs');
const source = fs.readFileSync(path.join(__dirname, '../experiment/cards.js'), 'utf8');

const script = async function () {
  const results = [];
  const check = (name, pass) => results.push({name, pass: Boolean(pass)});
  const tick = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  try {
    const tree = document.getElementById('threadTree');
    const rows = [...tree.querySelectorAll('tr')];
    const table = tree.querySelector('table');
    rows.forEach((row, i) => { row.id = 'row-' + i; row.setAttribute('data-properties', 'read'); });
    let reads = 0;
    const data = {key:'local#1', displayName:'Alice', preview:'Original', unread:false};
    const stop = LimeCards.attach(window, {readRow:() => { reads++; return data; }, missingPreview:''});
    await tick();
    const initialReads = reads;
    for (let i = 0; i < 12; i++) {
      const previous = rows[(i + 23) % 24], current = rows[i];
      previous.classList.remove('selected', 'current');
      previous.setAttribute('aria-selected', 'false');
      current.classList.add('selected', 'current');
      current.setAttribute('aria-selected', 'true');
      table.classList.toggle('all-selected', false);
      table.classList.toggle('some-selected', true);
      table.classList.toggle('multi-selected', false);
      current.id = 'row-' + i;
      current.querySelector('.subject').textContent = 'Subject';
      current.querySelector('.sender').textContent = 'Alice';
      current.setAttribute('data-properties', 'read');
      await tick();
    }
    check('selection and unchanged native content do not reprocess message data', reads === initialReads);
    check('native selection and existing preview remain visible', rows[11].classList.contains('selected') && rows[11].querySelector('.lmc-preview').textContent === 'Original');
    results.push({name:'row reads across 12 selection changes: ' + (reads - initialReads), pass:true});

    rows[0].querySelector('.subject').firstChild.data = 'Subject';
    await tick();
    check('unchanged text node does not refresh cards', reads === initialReads);
    data.preview = 'Text node updated';
    rows[0].querySelector('.subject').firstChild.data = 'Changed';
    await tick();
    check('changed text node still refreshes previews', rows[0].querySelector('.lmc-preview').textContent === 'Text node updated');

    data.preview = 'Updated'; data.unread = true;
    rows[0].classList.add('selected', 'expanded');
    await tick();
    check('mixed selection and expansion still refresh message data', rows[0].querySelector('.lmc-preview').textContent === 'Updated' && rows[0].classList.contains('lmc-unread'));

    data.preview = 'Tagged';
    rows[0].setAttribute('tags', 'important');
    await tick();
    check('tag changes still refresh message data', rows[0].querySelector('.lmc-preview').textContent === 'Tagged');

    data.preview = 'Recycled';
    rows[0].querySelector('.subject').textContent = 'New subject';
    await tick();
    check('native row content changes still refresh previews', rows[0].querySelector('.lmc-preview').textContent === 'Recycled');

    const readsBeforeCompact = reads;
    tree.classList.add('cards-row-compact');
    await tick();
    check('compact mode still removes card decorations', !tree.querySelector('.lmc-preview'));
    tree.classList.remove('cards-row-compact');
    await tick();
    check('returning to cards restores decorations', reads > readsBeforeCompact && Boolean(rows[0].querySelector('.lmc-preview')));
    stop();
  } catch (error) {
    check(error.message, false);
  }
  await fetch('/result', {method:'POST', body:JSON.stringify(results)});
};

const row = '<tr class="card-layout"><td><div class="card-container"><div class="thread-card-column"><span class="sender">Alice</span><span class="subject">Subject</span></div></div></td></tr>';
const html = '<!doctype html><div id="threadTree" rows="thread-card"><table><tbody>' + row.repeat(24) + '</tbody></table></div><script>' + source + '\n(' + script.toString() + ')();</script>';
browser(html).then(results => {
  results.forEach(r => console.log((r.pass ? 'PASS ' : 'FAIL ') + r.name));
  assert(results.length && results.every(r => r.pass), 'Selection DOM checks failed');
}).catch(error => { console.error(error.message); process.exitCode = 1; });
