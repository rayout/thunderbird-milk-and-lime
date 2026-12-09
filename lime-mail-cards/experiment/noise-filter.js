/* SPDX-License-Identifier: MPL-2.0 */
var LimeNoiseFilter = (() => {
  const name = "limeHideNoise";
  const domId = "lmc-hide-noise";

  function create(label) {
    const { QuickFilterManager } = ChromeUtils.importESModule("resource:///modules/QuickFilterManager.sys.mjs");
    const panes = new Map();
    let stopped = false;
    const definition = {
      name, domId,
      appendTerms(creator, terms, enabled) {
        if (!enabled) return;
        const keys = ["noise", "important", "personal", "todo", "needs-reply", "deadline", "waiting", "$label1"];
        for (const [index, key] of keys.entries()) {
          const term = creator.createTerm();
          term.attrib = Ci.nsMsgSearchAttrib.Keywords;
          const value = term.value;
          value.attrib = term.attrib;
          value.str = key;
          term.value = value;
          term.op = index ? Ci.nsMsgSearchOp.Contains : Ci.nsMsgSearchOp.DoesntContain;
          term.booleanAnd = index === 0;
          if (index === 0) term.beginsGrouping = true;
          if (index === keys.length - 1) term.endsGrouping = true;
          terms.push(term);
        }
      },
      reflectInDOM(node, value) { node.checked = !!value; },
    };
    QuickFilterManager.defineFilter(definition);

    function attach(win) {
      if (stopped) return () => {};
      if (panes.has(win)) return panes.get(win);
      const container = win.document.getElementById("quickFilterBarContainer");
      if (!container) return () => {};
      const wrapper = win.document.createElement("label");
      const checkbox = win.document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.id = domId;
      wrapper.append(checkbox, label);
      container.append(wrapper);
      const active = () => !win.gFolder?.isServer && win.gFolder?.getStringProperty("limeTimeline") === "1";
      function reset() {
        const bar = win.quickFilterBar;
        if (bar?.filterer?.filterValues?.[name] != null) {
          bar.filterer.setFilterValue(name, null);
          bar.deferredUpdateSearch();
        }
        checkbox.checked = false;
      }
      function changed() {
        wrapper.hidden = !active();
        if (wrapper.hidden) reset();
        else win.quickFilterBar?.reflectFiltererState(name);
      }
      function input() {
        if (!active()) return;
        const bar = win.quickFilterBar;
        bar.filterer.setFilterValue(name, checkbox.checked ? true : null);
        bar.deferredUpdateSearch();
      }
      checkbox.addEventListener("change", input);
      win.addEventListener("folderURIChanged", changed);
      changed();
      let disposed = false;
      const cleanup = () => {
        if (disposed) return;
        disposed = true;
        reset();
        checkbox.removeEventListener("change", input);
        win.removeEventListener("folderURIChanged", changed);
        wrapper.remove();
        panes.delete(win);
      };
      panes.set(win, cleanup);
      return cleanup;
    }
    return { attach, stop() {
      if (stopped) return;
      stopped = true;
      for (const cleanup of panes.values()) cleanup();
      QuickFilterManager.killFilter(name);
    } };
  }
  return { create };
})();
