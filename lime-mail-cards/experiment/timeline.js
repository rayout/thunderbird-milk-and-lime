/* SPDX-License-Identifier: MPL-2.0 */
var LimeTimeline = (() => {
  const column = "limeCalendarDay";
  const marker = "limeTimeline";

  function dayNumber(date) {
    return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
  }

  function dayKey(date) {
    const value = String(dayNumber(date)).padStart(8, "0");
    return value.slice(0, 4) + "-" + value.slice(4, 6) + "-" + value.slice(6);
  }

  function dayLabel(key, labels, locale, now = new Date()) {
    const day = new Date(now);
    for (const label of [labels.today, labels.yesterday, labels.dayBefore]) {
      if (dayKey(day) === key) return label;
      day.setDate(day.getDate() - 1);
    }
    return new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" }).format(new Date(key + "T12:00:00"));
  }

  function sourceFolders(roots, flags, excluded, projections = new Set(), extraExcluded = new Set()) {
    const mask = flags.Trash | flags.SentMail | flags.Drafts | flags.Queue | flags.Templates | flags.Junk | flags.Archive | flags.Virtual;
    const folders = [];
    function visit(folder) {
      if (folder.flags & mask || excluded.has(folder.URI) || projections.has(folder.URI) || extraExcluded.has(folder.URI)) return;
      if (!folder.isServer && !(folder.flags & flags.ImapNoselect)) folders.push(folder);
      for (const child of folder.subFolders) visit(child);
    }
    for (const root of roots) visit(root);
    return folders;
  }

  function toggleExclusion(exclusions, uri) {
    const updated = new Set(exclusions);
    if (updated.has(uri)) updated.delete(uri);
    else updated.add(uri);
    return [...updated];
  }

  function exclusionState(folder, exclusions) {
    if (exclusions.has(folder.URI)) return 'exact';
    for (let parent = folder.parent; parent && !parent.isServer; parent = parent.parent) {
      if (exclusions.has(parent.URI)) return 'inherited';
    }
    return 'none';
  }

  function reconcileTimelines(folders, column, expectedName, favoriteFlag) {
    const primary = folders.find(item => item.msgDatabase.dBFolderInfo.getCharProperty('customSortCol') === column) ||
      folders.find(item => item.name === expectedName) || folders[0] || null;
    for (const duplicate of folders) {
      if (duplicate === primary) continue;
      duplicate.setStringProperty(marker, '');
      if (duplicate.flags & favoriteFlag) duplicate.clearFlag(favoriteFlag);
    }
    return primary;
  }

  function searchTerms(kind, makeTerm, constants) {
    const keywords = kind === 'important' ? ['important'] : kind === 'attention' ? ['needs-reply', 'todo', 'deadline'] : [];
    const terms = [...(kind === 'important' ? [null] : []), ...keywords].map(keyword => {
      const term = makeTerm();
      term.attrib = keyword === null ? constants.nsMsgSearchAttrib.MsgStatus : constants.nsMsgSearchAttrib.Keywords;
      term.op = keyword === null ? constants.nsMsgSearchOp.Is : constants.nsMsgSearchOp.Contains;
      term.booleanAnd = false;
      const value = term.value;
      value.attrib = term.attrib;
      if (keyword === null) value.status = constants.nsMsgMessageFlags.Marked;
      else value.str = keyword;
      term.value = value;
      return term;
    });
    const recent = () => {
      const term = makeTerm();
      term.attrib = constants.nsMsgSearchAttrib.AgeInDays;
      term.op = constants.nsMsgSearchOp.IsLessThan;
      term.booleanAnd = true;
      const value = term.value;
      value.attrib = term.attrib;
      value.age = 30;
      term.value = value;
      return term;
    };
    return terms.length ? terms.flatMap(term => [term, recent()]) : [recent()];
  }

  function searchString(terms) {
    let condition = "";
    for (const term of terms) {
      if (term.matchAll) return "ALL";
      if (condition) condition += " ";
      condition += (term.booleanAnd ? "AND (" : "OR (") + term.termAsString + ")";
    }
    return condition;
  }

  function configureSearch(wrapped, sources, terms) {
    const scope = sources.map(item => item.URI).join('|');
    const condition = searchString(terms);
    let changed = false;
    if (wrapped.searchFolderURIs !== scope) {
      wrapped.searchFolders = sources;
      changed = true;
    }
    if (wrapped.searchString !== condition) {
      wrapped.searchString = condition;
      changed = true;
    }
    if (wrapped.onlineSearch) {
      wrapped.onlineSearch = false;
      changed = true;
    }
    if (changed) wrapped.cleanUpMessageDatabase();
    return changed;
  }

  function create(labels) {
    const { MailServices } = ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs");
    const { VirtualFolderHelper } = ChromeUtils.importESModule("resource:///modules/VirtualFolderWrapper.sys.mjs");
    const { DBViewWrapper, IDBViewWrapperListener } = ChromeUtils.importESModule("resource:///modules/DBViewWrapper.sys.mjs");
    const { ThreadPaneColumns } = ChromeUtils.importESModule("chrome://messenger/content/ThreadPaneColumns.mjs");
    const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
    const flags = Ci.nsMsgFolderFlags;
    const locale = Services.locale.appLocalesAsBCP47[0];
    let projections = [];
    try {
      const stored = JSON.parse(Services.prefs.getStringPref('extensions.limecards.serverSearchFolders', '[]'));
      if (Array.isArray(stored)) projections = stored.filter(item => item && typeof item.uri === 'string' && ['important','attention'].includes(item.kind));
    } catch {}
    const projectionURIs = new Set(projections.map(item => item.uri));
    const enumerate = (roots, folderFlags, excluded) => sourceFolders(roots, folderFlags, excluded, projectionURIs);
    const timelineExclusions = () => {
      try {
        const stored = JSON.parse(Services.prefs.getStringPref('extensions.limecards.timelineExcludedFolders', '[]'));
        return new Set(Array.isArray(stored) ? stored.filter(item => typeof item === 'string' && item) : []);
      } catch { return new Set(); }
    };
    const localSearches = new Map();
    const refreshURIs = new Set();
    const calendarDays = new Map();
    let folder = null;
    let stopped = false;
    let timer = null;
    const primeQueue = [];
    let priming = null;
    const panes = new Map();

    function primeNext() {
      if (stopped || priming || !primeQueue.length) return;
      const target = primeQueue.shift();
      if ([...panes.keys()].some(win => win.gFolder?.URI === target.URI)) {
        setTimeout(primeNext, 0);
        return;
      }
      const listener = new IDBViewWrapperListener();
      if (Cc['@mozilla.org/messenger;1']) listener.messenger = Cc['@mozilla.org/messenger;1'].createInstance(Ci.nsIMessenger);
      listener.msgWindow = Cc['@mozilla.org/messenger/msgwindow;1'].createInstance(Ci.nsIMsgWindow);
      listener.threadPaneCommandUpdater = null;
      const view = new DBViewWrapper(listener);
      const finish = () => {
        if (priming?.view !== view) return;
        clearTimeout(priming.timeout);
        priming = null;
        try { view.close(); } catch {}
        setTimeout(primeNext, 0);
      };
      listener.onMessagesLoaded = complete => { if (complete) setTimeout(finish, 0); };
      priming = { view, timeout: setTimeout(finish, 30000) };
      try { view.open(target); } catch (error) {
        console.error("Lime Mail Cards: search counter", error);
        finish();
      }
    }

    function primeSearch(target) {
      if (priming?.view.displayedFolder === target || primeQueue.includes(target)) return;
      primeQueue.push(target);
      setTimeout(primeNext, 250);
    }

    function reconcile() {
      timer = null;
      if (stopped) return;
      const servers = [...MailServices.accounts.allServers].filter(server => ["imap", "pop3", "none"].includes(server.type));
      if (!servers.length) return;
      const excluded = new Set();
      for (const identity of MailServices.accounts.allIdentities) {
        for (const property of ["archivesFolderURI", "fccFolderURI", "draftsFolderURI", "templatesFolderURI"]) {
          if (identity[property]) excluded.add(identity[property]);
        }
      }
      const roots = servers.map(server => server.rootFolder);
      const sources = enumerate(roots, flags, excluded);
      const timelineSources = sourceFolders(roots, flags, excluded, projectionURIs, timelineExclusions());
      let local = MailServices.accounts.localFoldersServer;
      if (!local) {
        MailServices.accounts.createLocalMailAccount();
        local = MailServices.accounts.localFoldersServer;
      }
      const root = local.rootFolder;
      if (!sources.length) return;
      for (const kind of ['important', 'attention']) {
        if (!labels[kind]) continue;
        let search = [...root.subFolders].find(item => item.flags & flags.Virtual && item.getStringProperty('limeLocalSearch') === kind);
        const terms = searchTerms(kind, () => Cc['@mozilla.org/messenger/searchTerm;1'].createInstance(Ci.nsIMsgSearchTerm), Ci);
        if (!search) {
          let name = labels[kind];
          for (let suffix = 2; root.containsChildNamed(name); suffix++) name = labels[kind] + ' (' + suffix + ')';
          search = VirtualFolderHelper.createNewVirtualFolder(name, root, sources, searchString(terms), false).virtualFolder;
          search.setStringProperty('limeLocalSearch', kind);
          search.setFlag(flags.Favorite);
          primeSearch(search);
        } else {
          const wrapped = VirtualFolderHelper.wrapVirtualFolder(search);
          if (configureSearch(wrapped, sources, terms)) {
            refreshURIs.add(search.URI);
            primeSearch(search);
          }
        }
        localSearches.set(kind, search);
      }
      MailServices.accounts.saveVirtualFolders();
      folder = reconcileTimelines(
        [...root.subFolders].filter(item => item.flags & flags.Virtual && item.getStringProperty(marker) === "1"),
        column,
        labels.name,
        flags.Favorite
      );
      if (folder && ["Почта по дням", "Mail by day"].includes(folder.name) && !root.containsChildNamed(labels.name)) {
        folder.rename(labels.name, null);
        folder = [...root.subFolders].find(item => item.flags & flags.Virtual && item.getStringProperty(marker) === "1");
      }
      if (!folder) {
        if (!timelineSources.length) return;
        let name = labels.name;
        for (let suffix = 2; root.containsChildNamed(name); suffix++) name = labels.name + " (" + suffix + ")";
        const terms = searchTerms('timeline', () => Cc['@mozilla.org/messenger/searchTerm;1'].createInstance(Ci.nsIMsgSearchTerm), Ci);
        folder = VirtualFolderHelper.createNewVirtualFolder(name, root, timelineSources, searchString(terms), false).virtualFolder;
        folder.setStringProperty(marker, "1");
        folder.setFlag(flags.Favorite);
        primeSearch(folder);
      } else {
        const wrapped = VirtualFolderHelper.wrapVirtualFolder(folder);
        const terms = searchTerms('timeline', () => Cc['@mozilla.org/messenger/searchTerm;1'].createInstance(Ci.nsIMsgSearchTerm), Ci);
        if (configureSearch(wrapped, timelineSources, terms)) {
          refreshURIs.add(folder.URI);
          primeSearch(folder);
          MailServices.accounts.saveVirtualFolders();
          for (const win of panes.keys()) {
            if (win.gFolder?.URI !== folder.URI) continue;
            const filterer = win.quickFilterBar.filterer;
            win.threadPane.saveSelection();
            win.gViewWrapper.close({ leavingFolder: false });
            win.gViewWrapper.open(folder);
            win.quickFilterBar.filterer = filterer;
            win.quickFilterBar.updateSearch();
            win.quickFilterBar.reflectFiltererState();
          }
        }
      }
    }

    function schedule() {
      if (!stopped && timer === null) timer = setTimeout(() => {
        try { reconcile(); } catch (error) { console.error("Lime Mail Cards: timeline folders", error); }
      }, 150);
    }

    const calendarDay = header => {
      const seconds = header.dateInSeconds;
      let value = calendarDays.get(seconds);
      if (!value) {
        const date = new Date(seconds * 1000);
        value = { number: dayNumber(date), key: dayKey(date) };
        calendarDays.set(seconds, value);
      }
      return value;
    };
    ThreadPaneColumns.addCustomColumn(column, {
      name: labels.name, hidden: true, sortable: true,
      textCallback: header => calendarDay(header).key,
      sortCallback: header => calendarDay(header).number,
    });
    const listener = { folderAdded: schedule, folderDeleted: schedule, folderMoveCopyCompleted: schedule, folderRenamed: schedule };
    const notifications = Ci.nsIMsgFolderNotificationService;
    MailServices.mfn.addListener(listener, notifications.folderAdded | notifications.folderDeleted | notifications.folderMoveCopyCompleted | notifications.folderRenamed);
    const flagListener = { onFolderIntPropertyChanged(item, property) {
      if (property === "FolderFlag") schedule();
    } };
    MailServices.mailSession.AddFolderListener(flagListener, Ci.nsIFolderListener.intPropertyChanged);
    Services.prefs.addObserver("mail.identity.", schedule);
    Services.prefs.addObserver("mail.server.", schedule);
    Services.prefs.addObserver("extensions.limecards.timelineExcludedFolders", schedule);
    try { reconcile(); } catch (error) { console.error("Lime Mail Cards: timeline initialization", error); }

    function attach(win) {
      const tree = win.document.getElementById("threadTree");
      const folderTree = win.document.getElementById('folderTree');
      const folderMenu = win.document.getElementById('folderPaneContext');
      const exclusionItem = win.document.createXULElement('menuitem');
      exclusionItem.id = 'lmc-folder-timeline-toggle';
      exclusionItem.hidden = true;
      folderMenu?.append(exclusionItem);
      const menuFolder = () => win.folderPaneContextMenu?.activeFolder || (() => {
        const uri = folderTree?.querySelector('.context-menu-target')?.uri || folderTree?.selectedRow?.uri;
        return uri ? MailServices.folderLookup.getFolderForURL(uri) : null;
      })();
      const excludedMask = flags.Trash | flags.SentMail | flags.Drafts | flags.Queue | flags.Templates |
        flags.Junk | flags.Archive | flags.Virtual | flags.ImapNoselect;
      const updateExclusionItem = event => {
        if (event.target !== folderMenu) return;
        const selected = menuFolder();
        const exclusions = timelineExclusions();
        exclusionItem.hidden = !selected || selected.isServer || !!(selected.flags & excludedMask) ||
          exclusionState(selected, exclusions) === 'inherited';
        if (!exclusionItem.hidden) exclusionItem.label = exclusions.has(selected.URI) ? labels.include : labels.exclude;
      };
      const toggleFolder = () => {
        const selected = menuFolder();
        const exclusions = timelineExclusions();
        if (!selected || selected.isServer || selected.flags & excludedMask || exclusionState(selected, exclusions) === 'inherited') return;
        Services.prefs.setStringPref('extensions.limecards.timelineExcludedFolders', JSON.stringify(
          toggleExclusion(exclusions, selected.URI)
        ));
      };
      folderMenu?.addEventListener('popupshowing', updateExclusionItem);
      exclusionItem.addEventListener('command', toggleFolder);
      const madeUnselectable = new Set();
      const hideProjections = () => {
        for (const row of folderTree?.querySelectorAll('li') || []) {
          const hidden = projectionURIs.has(row.uri);
          row.toggleAttribute('data-lmc-hidden-search', hidden);
          if (hidden && !row.classList.contains('unselectable')) {
            row.classList.add('unselectable'); madeUnselectable.add(row);
          } else if (!hidden && madeUnselectable.delete(row)) row.classList.remove('unselectable');
        }
      };
      const folderObserver = new win.MutationObserver(hideProjections);
      if (folderTree) folderObserver.observe(folderTree, {childList:true, subtree:true});
      hideProjections();
      let pending = null;
      let frame = null;
      let refreshed = false;
      const active = () => folder && win.gFolder?.URI === folder.URI;
      function render() {
        frame = null;
        observer.disconnect();
        try {
          tree.toggleAttribute("data-lmc-timeline", !!active());
          if (!active() || !win.gViewWrapper?.showGroupedBySort || win.gDBView?.curCustomColumn !== column) return;
          for (const row of tree.querySelectorAll('tr[data-properties~="dummy"]')) {
            const header = win.gDBView.getMsgHdrAt(row.index);
            const subject = row.querySelector(".subject, .subject-line, .subjectcol-column .cell-text");
            if (!header || !subject) continue;
            const label = dayLabel(dayKey(new Date(header.dateInSeconds * 1000)), labels, locale);
            if (subject.textContent !== label) subject.textContent = label;
            if (row.getAttribute("aria-label") !== label) row.setAttribute("aria-label", label);
          }
        } finally { observer.observe(tree, { childList: true, subtree: true, characterData: true }); }
      }
      function requestRender() {
        if (frame === null) frame = win.requestAnimationFrame(render);
      }
      const observer = new win.MutationObserver(requestRender);
      function configure() {
        pending = null;
        const projection = projections.find(item => item.uri === win.gFolder?.URI);
        const replacement = projection && localSearches.get(projection.kind);
        if (replacement) { win.displayFolder(replacement.URI); return; }
        if (!refreshed && refreshURIs.has(win.gFolder?.URI)) {
          refreshed = true;
          const current = win.gFolder;
          const filterer = win.quickFilterBar.filterer;
          win.threadPane.saveSelection();
          win.gViewWrapper.close({ leavingFolder: false });
          win.gViewWrapper.open(current);
          win.quickFilterBar.filterer = filterer;
          win.quickFilterBar.updateSearch();
          win.quickFilterBar.reflectFiltererState();
        }
        if (!active() || !win.gDBView) { requestRender(); return; }
        const view = win.gViewWrapper;
        if (!view.showGroupedBySort || win.gDBView.curCustomColumn !== column) {
          win.gDBView.curCustomColumn = column;
          view.beginViewUpdate();
          view._sort = [[Ci.nsMsgViewSortType.byCustom, Ci.nsMsgViewSortOrder.descending, column]];
          view.showGroupedBySort = true;
          view._threadExpandAll = true;
          view._viewFlags |= Ci.nsMsgViewFlagsType.kExpandAll;
          view.endViewUpdate();
          win.gDBView.viewFlags = view._viewFlags;
          win.threadPane.updateListRole(false);
        }
        requestRender();
      }
      function changed() {
        if (pending !== null) win.clearTimeout(pending);
        pending = win.setTimeout(configure, 0);
      }
      win.addEventListener("folderURIChanged", changed);
      win.addEventListener("focus", requestRender);
      const dateTimer = win.setInterval(requestRender, 60000);
      observer.observe(tree, { childList: true, subtree: true, characterData: true });
      changed();
      const cleanup = () => {
        if (pending !== null) win.clearTimeout(pending);
        if (frame !== null) win.cancelAnimationFrame(frame);
        win.clearInterval(dateTimer);
        observer.disconnect();
        folderObserver.disconnect();
        folderMenu?.removeEventListener('popupshowing', updateExclusionItem);
        exclusionItem.remove();
        for (const row of folderTree?.querySelectorAll('[data-lmc-hidden-search]') || []) row.removeAttribute('data-lmc-hidden-search');
        for (const row of madeUnselectable) row.classList.remove('unselectable');
        madeUnselectable.clear();
        win.removeEventListener("folderURIChanged", changed);
        win.removeEventListener("focus", requestRender);
        tree.removeAttribute("data-lmc-timeline");
        if (active() && win.gDBView?.curCustomColumn === column) {
          win.gViewWrapper.beginViewUpdate();
          win.gViewWrapper._sort = [[Ci.nsMsgViewSortType.byDate, Ci.nsMsgViewSortOrder.descending, "dateCol"]];
          win.gViewWrapper.showUnthreaded = true;
          win.gViewWrapper.endViewUpdate();
        }
        panes.delete(win);
      };
      panes.set(win, cleanup);
      return cleanup;
    }

    return { attach, sourceFolders: enumerate, stop() {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      primeQueue.length = 0;
      if (priming) {
        clearTimeout(priming.timeout);
        try { priming.view.close({ leavingFolder: false }); } catch {}
        priming = null;
      }
      MailServices.mfn.removeListener(listener);
      MailServices.mailSession.RemoveFolderListener(flagListener);
      Services.prefs.removeObserver("mail.identity.", schedule);
      Services.prefs.removeObserver("mail.server.", schedule);
      Services.prefs.removeObserver("extensions.limecards.timelineExcludedFolders", schedule);
      for (const cleanup of panes.values()) cleanup();
      if (folder) {
        const info = folder.msgDatabase.dBFolderInfo;
        if (info.getCharProperty("customSortCol") === column) {
          info.sortType = Ci.nsMsgViewSortType.byDate;
          info.sortOrder = Ci.nsMsgViewSortOrder.descending;
          info.viewFlags = 0;
          info.setCharProperty("customSortCol", "");
        }
      }
      ThreadPaneColumns.removeCustomColumn(column);
    } };
  }

  return { dayNumber, dayKey, dayLabel, sourceFolders, toggleExclusion, exclusionState, reconcileTimelines, searchTerms, searchString, configureSearch, create };
})();
