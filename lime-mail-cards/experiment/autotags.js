/* SPDX-License-Identifier: MPL-2.0 */
var LimeAutoTags = (() => {
  const keys = ['noise', 'important', 'personal', 'todo'];
  const pref = 'extensions.limecards.autoTags';
  const correctionsPref = 'extensions.limecards.autoCorrections';
  const topicsPref = 'extensions.limecards.assignedTopics';
  const statusPref = 'extensions.limecards.autoTagStatus';
  const property = 'lmcAutoTags';
  const arrays = ['gitlabSenders', 'redmineSenders', 'sentrySenders', 'noiseSenders', 'newsletterTopics', 'aliases'];

  function normalizeConfig(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        (input.enabled !== undefined && typeof input.enabled !== 'boolean')) throw Error('Invalid auto-tag settings');
    const config = {enabled: input.enabled === true};
    for (const name of arrays) {
      const values = input[name] ?? [];
      if (!Array.isArray(values) || values.length > 200 || values.some(value =>
        typeof value !== 'string' || value.length > 320 || /[\r\n\x00]/.test(value))) throw Error('Invalid auto-tag list');
      config[name] = [...new Set(values.map(value => value.trim()).filter(Boolean)
        .map(value => name.endsWith('Senders') ? value.toLowerCase() : value))];
      if (name.endsWith('Senders') && config[name].some(value => !/^[^\s<>@]+@[^\s<>@]+$/.test(value))) throw Error('Invalid sender');
    }
    return config;
  }

  function reconcile(current, previous, correction, result) {
    const blocked = new Set(correction.blocked || []);
    const pinned = new Set(correction.pinned || []);
    for (const key of keys) if (previous[key] && !current.includes(key)) blocked.add(key);
    const desired = result.tags.filter(key => keys.includes(key) && !blocked.has(key));
    const add = desired.filter(key => !current.includes(key));
    const remove = keys.filter(key => previous[key] && current.includes(key) && !desired.includes(key) && !pinned.has(key));
    const owned = {};
    for (const key of desired) if (!pinned.has(key) && (previous[key] || add.includes(key))) owned[key] = result.reason;
    return {add, remove, owned, correction: {blocked: [...blocked], pinned: [...pinned]}};
  }

  // A single timestamp cannot distinguish a review request from an assignment.
  function assignmentHistory(stored) {
    const topics = new Map();
    function record(key, date, assigned) {
      if (!Number.isSafeInteger(date) || date <= 0 || typeof assigned !== 'boolean') return false;
      const events = topics.get(key) || [];
      const existing = events.find(event => event.date === date);
      if (existing) {
        // GitLab dates have second precision. A removal wins an ambiguous tie.
        if (!existing.assigned || assigned) return false;
        existing.assigned = false;
      } else {
        events.push({date, assigned});
        events.sort((a, b) => a.date - b.date);
        topics.set(key, events);
      }
      return true;
    }
    for (const [key, events] of Object.entries(stored)) {
      if (Array.isArray(events)) for (const event of events) record(key, event?.date, event?.assigned);
    }
    return {
      record,
      active(key, date) {
        return topics.get(key)?.findLast(event => event.date <= date)?.assigned === true;
      },
      serialize() { return JSON.stringify(Object.fromEntries(topics)); },
    };
  }

  function create({rules, sourceFolders, localize}) {
    const {MailServices} = ChromeUtils.importESModule('resource:///modules/MailServices.sys.mjs');
    const {MimeParser} = ChromeUtils.importESModule('resource:///modules/mimeParser.sys.mjs');
    const {setTimeout, clearTimeout} = ChromeUtils.importESModule('resource://gre/modules/Timer.sys.mjs');
    const parse = value => { try { const result = JSON.parse(value); return result && typeof result === 'object' && !Array.isArray(result) ? result : {}; } catch { return {}; } };
    let config;
    try { config = normalizeConfig(parse(Services.prefs.getStringPref(pref, '{}'))); }
    catch { config = normalizeConfig(); }
    const corrections = parse(Services.prefs.getStringPref(correctionsPref, '{}'));
    const savedTopics = parse(Services.prefs.getStringPref(topicsPref, '{}'));
    const topics = assignmentHistory(savedTopics);
    let topicsChanged = Object.values(savedTopics).some(value => !Array.isArray(value));
    const pendingComments = new Map();
    const queue = new Map();
    const pendingFolders = new Set();
    const ownChanges = new Set();
    let stopped = false, timer = null, worker = false, requested = false, generation = 0;
    let status = {running:false, scanned:0, matched:0, changed:0, unavailable:0, errors:0};
    const id = header => header.folder.URI + '#' + header.messageKey;
    const correctionId = header => header.messageId || id(header);
    const tags = header => header.getStringProperty('keywords').split(/\s+/).filter(Boolean);
    const saveStatus = () => Services.prefs.setStringPref(statusPref, JSON.stringify(status));
    const yieldUI = () => new Promise(resolve => Services.tm.dispatchToMainThread(resolve));

    function sources() {
      const excluded = new Set();
      for (const identity of MailServices.accounts.allIdentities) for (const key of ['archivesFolderURI', 'fccFolderURI', 'draftsFolderURI', 'templatesFolderURI']) {
        if (identity[key]) excluded.add(identity[key]);
      }
      return sourceFolders([...MailServices.accounts.allServers].filter(server => ['none','imap','pop3'].includes(server.type)).map(server => server.rootFolder), Ci.nsMsgFolderFlags, excluded);
    }

    function ensureTags() {
      const colors = {noise:'#8B8B8B', important:'#E15845', personal:'#9A59B5', todo:'#D98D21'};
      for (const key of keys) if (!MailServices.tags.isValidKey(key)) MailServices.tags.addTagForKey(key, localize('autoTag_' + key), colors[key], '');
    }

    function read(header) {
      if (!['none','pop3'].includes(header.folder.server.type) && !(header.flags & Ci.nsMsgMessageFlags.Offline)) return null;
      const size = Math.max(header.messageSize, header.offlineMessageSize || 0);
      if (!size) return null;
      const stream = Cc['@mozilla.org/binaryinputstream;1'].createInstance(Ci.nsIBinaryInputStream);
      stream.setInputStream(header.folder.getMsgInputStream(header));
      let raw = '';
      const limit = Math.min(size, 262144);
      try {
        // Mbox Available can exceed the current message; never cross its stored size.
        const buffer = new ArrayBuffer(limit);
        const count = stream.readArrayBuffer(limit, buffer);
        const bytes = new Uint8Array(buffer, 0, count);
        for (let offset = 0; offset < count; offset += 8192) raw += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
      }
      finally { stream.close(); }
      const headers = {};
      const parsed = MimeParser.extractHeaders(raw);
      for (const name of ['x-gitlab-notificationreason','x-gitlab-pipeline-status','list-id','auto-submitted',
        'x-gitlab-project-id','x-gitlab-issue-id','x-gitlab-mergerequest-id','x-gitlab-discussion-id',
        'x-redmine-host','x-redmine-issue-id','x-redmine-issue-assignee']) {
        headers[name] = (parsed.getRawHeader(name) || []).join(' ');
      }
      const parts = new Map();
      const attachments = [];
      MimeParser.parseSync(raw, {
        startPart(number, partHeaders) {
          const disposition = (partHeaders.getRawHeader('content-disposition') || []).join(' ');
          if (/^attachment\b|;\s*filename\*?(?:\d+\*?)?\s*=/i.test(disposition) || partHeaders.contentType.has('name')) attachments.push(number);
          if (attachments.some(parent => number === parent || number.startsWith(parent + '.')) || number.includes('$')) return;
          const type = partHeaders.contentType.type;
          if (['text/plain','text/html'].includes(type)) parts.set(number, {type, text:'', truncated:false});
        },
        deliverPartData(number, data) {
          const part = parts.get(number);
          if (part) {
            const limit = part.type === 'text/html' ? 262144 : 32768;
            part.truncated ||= part.text.length + data.length > limit;
            part.text = (part.text + data).slice(0,limit);
          }
        },
      }, {bodyformat:'decode', strformat:'unicode', charset:header.charset || 'UTF-8', decodeSubMessages:false});
      let selected = [...parts.values()].filter(part => part.type === 'text/plain');
      let body = selected.map(part => part.text).join('\n');
      if (!body) {
        selected = [...parts.values()].filter(part => part.type === 'text/html');
        const html = selected.map(part => part.text).join('\n');
        if (html) body = Cc['@mozilla.org/parserutils;1'].getService(Ci.nsIParserUtils).convertToPlainText(html, 0, 0);
      }
      return {headers, body:body.slice(0,32768), truncated:raw.length < size || body.length > 32768 || selected.some(part => part.truncated)};
    }

    function apply(header, retirementOnly = false) {
      status.scanned++;
      const retired = parse(header.getStringProperty?.(property));
      if (retired.important === 'sentry_production_error') {
        const key = correctionId(header);
        const correction = Object.hasOwn(corrections, key) ? corrections[key] : {};
        ownChanges.add(id(header));
        try {
          if (tags(header).includes('important') && !(correction.pinned || []).includes('important')) {
            header.folder.removeKeywordsFromMessages([header], 'important');
            status.changed++;
          }
          delete retired.important;
          header.setStringProperty(property, JSON.stringify(retired));
        } finally { ownChanges.delete(id(header)); }
      }
      if (retirementOnly) return;
      const address = MailServices.headerParser.parseDecodedHeader(header.mime2DecodedAuthor || '');
      const from = address.length === 1 ? address[0].email.toLowerCase() : '';
      if (!arrays.filter(name => name.endsWith('Senders')).some(name => config[name].includes(from))) return;
      const message = read(header);
      if (!message) { status.unavailable++; return; }
      const current = tags(header);
      const topic = rules.topicFor?.(from, message.headers, config, header.folder.server.key);
      const settings = {...config, identities:[...MailServices.accounts.allIdentities]
        .flatMap(identity => [identity.email, identity.fullName]).filter(Boolean)};
      if (topic?.gitlab) {
        const change = rules.gitlabAssignment(message, settings);
        if (topics.record(topic.key, header.dateInSeconds, change)) topicsChanged = true;
      }
      // Redmine states the current assignee. GitLab discussions are resolved after this batch.
      const result = rules.classify({...message, from, followed:topic?.gitlab || topic?.assigned,
        subject:header.mime2DecodedSubject, tags:current}, settings);
      if (result.reason === 'gitlab_followup') {
        pendingComments.set(id(header), {header, key:topic.key, result});
        return;
      }
      if (topic && result.tags.includes('todo')) result.tags.push('personal');
      // A truncated notification can omit a human comment or an incident marker.
      if (message.truncated && result.tags.includes('noise')) return;
      applyTags(header, current, result);
    }

    function applyTags(header, current, result) {
      if (result.tags.length) status.matched++;
      const previous = parse(header.getStringProperty(property));
      const key = correctionId(header);
      const correction = Object.hasOwn(corrections, key) ? corrections[key] : {};
      const plan = reconcile(current, previous, correction, result);
      if (JSON.stringify(correction.blocked || []) !== JSON.stringify(plan.correction.blocked)) {
        Object.defineProperty(corrections, key, {value:plan.correction, writable:true, enumerable:true, configurable:true});
        Services.prefs.setStringPref(correctionsPref, JSON.stringify(corrections));
      }
      ownChanges.add(id(header));
      try {
        if (plan.remove.length) header.folder.removeKeywordsFromMessages([header], plan.remove.join(' '));
        if (plan.add.length) header.folder.addKeywordsToMessages([header], plan.add.join(' '));
        if (plan.remove.length || plan.add.length) status.changed++;
        if (Object.keys(plan.owned).length || Object.keys(previous).length) header.setStringProperty(property, JSON.stringify(plan.owned));
      } finally { ownChanges.delete(id(header)); }
    }

    function process(header, allowed, retirementOnly = false) {
      try {
        if (!header?.folder || !allowed.has(header.folder.URI)) return;
        const current = header.folder.msgDatabase.getMsgHdrForKey(header.messageKey);
        if (!current || current.messageId !== header.messageId) return;
        apply(current, retirementOnly);
      } catch { status.errors++; }
    }

    async function run() {
      timer = null;
      if (worker || stopped || !config.enabled) return;
      worker = true; status.running = true;
      try {
        ensureTags();
        while (!stopped && config.enabled && (requested || pendingFolders.size || queue.size)) {
          const folders = sources();
          const allowed = new Set(folders.map(folder => folder.URI));
          const version = generation;
          const fullScan = requested;
          const ready = new Set(pendingFolders);
          pendingFolders.clear();
          if (fullScan || ready.size) {
            requested = false;
            if (fullScan) status = {running:true, scanned:0, matched:0, changed:0, unavailable:0, errors:0};
            const cutoff = new Date(); cutoff.setMonth(cutoff.getMonth()-2); cutoff.setHours(0,0,0,0);
            let count = 0;
            for (const folder of folders) {
              if (stopped || !config.enabled || version !== generation) break;
              if (!fullScan && !ready.has(folder.URI)) continue;
              try {
                for (const header of folder.messages) {
                  if (stopped || !config.enabled || version !== generation) break;
                  const recent = header.dateInSeconds * 1000 >= cutoff.getTime();
                  if (recent || parse(header.getStringProperty?.(property)).important === 'sentry_production_error') {
                    process(header, allowed, !recent);
                  }
                  if (++count % 25 === 0) { saveStatus(); await yieldUI(); }
                }
              } catch { status.errors++; }
            }
          }
          let count = 0;
          for (const [key, header] of queue) {
            if (stopped || !config.enabled || version !== generation) break;
            queue.delete(key); process(header, allowed);
            if (++count % 25 === 0) await yieldUI();
          }
          // Discovery order can differ from delivery order across folders. Keep only
          // references to discussion headers until all assignment events are known.
          for (const {header, key, result} of pendingComments.values()) {
            if (stopped || !config.enabled || version !== generation) break;
            try {
              const current = header.folder.msgDatabase.getMsgHdrForKey(header.messageKey);
              if (!current || current.messageId !== header.messageId || !allowed.has(current.folder.URI)) continue;
              applyTags(current, tags(current), topics.active(key, current.dateInSeconds) ? result : {tags:[]});
            } catch { status.errors++; }
            if (++count % 25 === 0) await yieldUI();
          }
          pendingComments.clear();
        }
      } catch { status.errors++; }
      finally {
        pendingComments.clear();
        worker = false; status.running = false;
        if (topicsChanged) {
          Services.prefs.setStringPref(topicsPref, topics.serialize());
          topicsChanged = false;
        }
        saveStatus();
      }
    }

    function schedule() {
      if (!worker && timer === null && !stopped && config.enabled) timer = setTimeout(run, 1500);
    }
    function enqueue(header) {
      if (stopped || !config.enabled || !header?.folder) return;
      queue.set(id(header), header); schedule();
    }
    function scan() {
      if (!stopped && config.enabled) { requested = true; status.running = true; schedule(); }
      return settings();
    }
    function settings() { return {config, status:{...status}}; }
    function configure(input) {
      config = normalizeConfig(input); generation++;
      Services.prefs.setStringPref(pref, JSON.stringify(config));
      if (config.enabled) scan();
      else {
        requested = false; queue.clear(); pendingFolders.clear();
        if (timer !== null) clearTimeout(timer);
        timer = null; status.running = false; saveStatus();
      }
      return settings();
    }

    const listener = {
      msgAdded:enqueue,
      msgsClassified(headers) { for (const header of headers) enqueue(header); },
      msgsMoveCopyCompleted(move, old, folder, headers) { for (const header of headers || []) enqueue(header); },
      msgPropertyChanged(header, name, oldValue, newValue) {
        if (name !== 'keywords' || ownChanges.has(id(header))) return;
        const oldTags = oldValue.split(/\s+/), newTags = newValue.split(/\s+/);
        const changed = keys.filter(key => oldTags.includes(key) !== newTags.includes(key));
        if (!changed.length) return;
        const key = correctionId(header);
        const correction = Object.hasOwn(corrections, key) ? corrections[key] : {blocked:[], pinned:[]};
        const blocked = new Set(correction.blocked || []), pinned = new Set(correction.pinned || []);
        for (const tag of changed) {
          if (newTags.includes(tag)) { blocked.delete(tag); pinned.add(tag); }
          else { blocked.add(tag); pinned.delete(tag); }
        }
        Object.defineProperty(corrections, key, {value:{blocked:[...blocked],pinned:[...pinned]},writable:true,enumerable:true,configurable:true});
        Services.prefs.setStringPref(correctionsPref, JSON.stringify(corrections));
        const owned = parse(header.getStringProperty(property));
        for (const tag of changed) delete owned[tag];
        header.setStringProperty(property, JSON.stringify(owned));
        enqueue(header);
      },
    };
    const notifications = Ci.nsIMsgFolderNotificationService;
    MailServices.mfn.addListener(listener, notifications.msgAdded | notifications.msgsClassified | notifications.msgsMoveCopyCompleted | notifications.msgPropertyChanged);
    const offlineListener = {
      onFolderPropertyFlagChanged(header, name, oldFlags, newFlags) {
        const offline = Ci.nsMsgMessageFlags.Offline;
        if (name === 'Status' && !(oldFlags & offline) && (newFlags & offline)) enqueue(header);
      },
      onFolderEvent(folder, event) {
        if (event !== 'FolderLoaded' || stopped || !config.enabled) return;
        // An inbox can still be loading its database during the startup scan.
        pendingFolders.add(folder.URI); schedule();
      },
    };
    MailServices.mailSession.AddFolderListener(offlineListener, Ci.nsIFolderListener.propertyFlagChanged | Ci.nsIFolderListener.event);
    scan();
    return {settings, configure, scan,
      reason(header, key) {
        const reason = parse(header.getStringProperty(property))[key];
        return typeof reason === 'string' && reason ? localize('autoReason_' + reason) : '';
      },
      stop() {
        stopped = true; generation++; requested = false; queue.clear(); pendingFolders.clear();
        if (timer !== null) clearTimeout(timer);
        MailServices.mfn.removeListener(listener);
        MailServices.mailSession.RemoveFolderListener(offlineListener);
      },
    };
  }
  return {normalizeConfig, reconcile, assignmentHistory, create};
})();
