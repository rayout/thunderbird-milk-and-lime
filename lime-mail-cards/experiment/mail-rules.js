/* SPDX-License-Identifier: MPL-2.0 */
var LimeMailRules = (() => {
  const protectedTags = new Set(['important', '$label1', 'personal', 'todo', 'needs-reply', 'deadline', 'waiting']);
  const incident = /\b(?:fail(?:ed|ure)?|errors?|exception|fatal|production|prod|security|recover(?:ed|y)?|fixed|deploy(?:ment|ed)?|release)\b|ошиб|сбо[йя]|восстанов|безопасност|продакш|выклад|релиз/iu;
  const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const normalized = value => String(value || '').trim().toLowerCase();
  const answer = (tag, reason) => ({tags: [tag], reason, protected: tag !== 'noise'});

  function mentions(text, aliases) {
    return aliases.filter(alias => alias.startsWith('@')).some(alias =>
      new RegExp(`(^|[^\\p{L}\\p{N}_@])${escape(alias)}(?![\\p{L}\\p{N}_.-])`, 'iu').test(text));
  }

  function newNotes(text) {
    let quote = false;
    let code = false;
    return text.split('\n').filter(line => {
      if (/^\s*\[quote(?:=[^\]]*)?\]/iu.test(line)) { quote = true; return false; }
      if (/^\s*\[\/quote\]/iu.test(line)) { quote = false; return false; }
      if (/^\s*(?:```|~~~)/u.test(line)) { code = !code; return false; }
      return !quote && !code && !/^\s*>/u.test(line);
    }).join('\n');
  }

  // Server IDs survive subject changes. The account and sender isolate different installations.
  function topicFor(from, headers, config, account) {
    const field = name => normalized(headers[name]);
    const id = name => /^\d{1,20}$/u.test(field(name)) ? field(name) : '';
    if (config.gitlabSenders?.includes(from)) {
      const project = id('x-gitlab-project-id');
      const issue = id('x-gitlab-issue-id');
      const mr = id('x-gitlab-mergerequest-id');
      if (project && Boolean(issue) !== Boolean(mr)) {
        return {gitlab:true, key: JSON.stringify([account, from, project, issue ? 'issue' : 'mr', issue || mr])};
      }
    }
    if (config.redmineSenders?.includes(from)) {
      const host = field('x-redmine-host');
      const issue = id('x-redmine-issue-id');
      if (issue && host && host.length <= 255 && !/\s/u.test(host)) {
        const assignee = field('x-redmine-issue-assignee');
        const assigned = Boolean(assignee) && (config.aliases || []).some(alias => normalized(alias).replace(/^@/u, '') === assignee);
        return {key: JSON.stringify([account, from, host, 'redmine', issue]), assigned};
      }
    }
    return null;
  }

  // Only service notifications can change an assignment. A comment may quote their text.
  function gitlabAssignment(message, config) {
    const headers = message.headers;
    const reason = normalized(headers['x-gitlab-notificationreason']);
    if (reason === 'assigned') return true;
    if (reason || headers['x-gitlab-discussion-id']) return null;
    const lines = message.body.replace(/\r\n?/g, '\n').trim().split(/\n--[ \t]*\n/u)[0]
      .split('\n').map(line => line.trim()).filter(Boolean);
    const title = headers['x-gitlab-issue-id'] ? /^Reassigned Issue #?\d+$/u : /^Reassigned merge request !?\d+$/u;
    if (!title.test(lines[0]) || !/^https?:\/\/\S+$/u.test(lines[1])) return null;
    const names = [...config.aliases, ...config.identities].map(normalized).filter(Boolean);
    for (const line of lines.slice(2)) {
      if (line === 'All assignees were removed.') return false;
      const removed = line.match(/^(.+) was removed as an assignee\.$/u);
      if (removed && names.includes(normalized(removed[1]))) return false;
    }
    return null;
  }

  function classify(message = {}, config = {}) {
    const hasProtectedTag = (message.tags || []).some(tag => protectedTags.has(normalized(tag).replace(/^(?:lime|lmc)-/, '')));
    const none = {tags: [], reason: '', protected: hasProtectedTag};
    const protect = {...none, protected: true};
    const noise = reason => hasProtectedTag ? protect : answer('noise', reason);
    const from = normalized(message.from);
    if (!from) return none;
    const source = ['gitlab', 'redmine', 'sentry', 'noise'].find(name =>
      (config[`${name}Senders`] || []).some(sender => normalized(sender) === from));
    if (!source) return none;
    const headers = message.headers || {};
    const subject = String(message.subject || '');
    const body = String(message.body || '').slice(0, 32768).replace(/\r\n?/g, '\n').trim();
    const aliases = (config.aliases || []).map(normalized).filter(Boolean);
    const identities = (config.identities || []).map(normalized).filter(Boolean);

    if (source === 'gitlab') {
      const reason = normalized(headers['x-gitlab-notificationreason']);
      if (reason === 'review_requested' || reason === 'assigned') return answer('todo', `gitlab_${reason}`);
      if (reason === 'mentioned') return answer('personal', 'gitlab_mentioned');
      const main = body.split(/\n--[ \t]*\nView it on GitLab:/u);
      const content = main[0].trim();
      const status = normalized(headers['x-gitlab-pipeline-status']);
      if (/^[^\n]+ (?:created|opened) (?:an issue|a merge request)\b/u.test(content)) return protect;
      if (mentions(newNotes(content), aliases)) return answer('personal', 'gitlab_mentioned');
      if (message.followed && normalized(headers['x-gitlab-discussion-id'])) return answer('personal', 'gitlab_followup');
      if (incident.test(`${subject}\n${content}`) || ['failed', 'failure', 'error'].includes(status)) return protect;
      if (status === 'success') return noise('gitlab_pipeline_success');
      if (main.length !== 2) return none;
      if (/^Milestone changed to [^\n]+ \( ?https?:\/\/[^\s)]+ ?\)$/u.test(content)) return noise('gitlab_milestone');
      const lines = content.split('\n').map(line => line.trim()).filter(Boolean);
      const restIsLinks = lines.slice(1).every(line => /^(?:(?:Issue|Merge request) [#!]\d+: )?https?:\/\/\S+$/u.test(line));
      if (!restIsLinks) return none;
      if (/^Issue was closed by [^\n]+$/u.test(lines[0] || '')) return noise('gitlab_closed');
      if (/^Merge request !\d+ was (?:merged|closed)(?: by [^\n]+)?$/u.test(lines[0] || '')) {
        return noise(/ was merged/u.test(lines[0]) ? 'gitlab_merged' : 'gitlab_closed');
      }
      return none;
    }

    if (source === 'redmine') {
      // Only the generated update section is new; the task summary and description are history.
      const sections = body.split(/\n-{8,}(?:\n|$)/u);
      if (sections.length < 3) return none;
      const summary = sections[1].trim().match(/^[^#\n]+ #(\d+): [^\n]+\nhttps?:\/\/\S+(?:\n|$)/u);
      if (!summary) return none;
      const lines = sections[0].split('\n');
      if (/^Уведомление сервера "[^"\n]+"$/u.test(lines[0] || '')) lines.shift();
      const update = (lines.shift() || '').match(/^(?:Задача #(\d+) была обновлена \([^\n]+\)\.|Issue #(\d+) has been updated by [^\n]+\.)$/u);
      if (!update || (update[1] || update[2]) !== summary[1] ||
          (headers['x-redmine-issue-id'] && normalized(headers['x-redmine-issue-id']) !== summary[1])) return none;
      const changes = lines.map(line => line.trim()).filter(Boolean);
      const fresh = newNotes(changes.join('\n'));
      for (const line of fresh.split('\n')) {
        const target = line.match(/^Параметр Назначена изменился (?:с .+ на |на )(.+)$/u)?.[1] ||
          line.match(/^[*-]?\s*Assigned to (?:changed from .+ to |set to )(.+)$/u)?.[1];
        if (target && [...identities, ...aliases].includes(normalized(target))) return answer('todo', 'redmine_assigned');
      }
      if (mentions(fresh, aliases)) return answer('personal', 'redmine_mentioned');
      const fieldChange = /^[*-]?\s*(?:Параметр .+ (?:изменился|удален|добавлен)|Файл .+ добавлен|.+ (?:changed from |set to |deleted$|added$))/u;
      if (message.followed && fresh.split('\n').some(line => line && !fieldChange.test(line))) {
        return answer('personal', 'redmine_followup');
      }
      if (incident.test(`${subject}\n${fresh}`)) return protect;
      if (changes.length && changes.every(line =>
        /^Параметр (?:Версия|Приоритет|Оценка времени|Трудозатраты|Контрольная точка) изменился (?:с .+ на .+|на .+)$/u.test(line) ||
        /^[*-]?\s*(?:Target version|Priority|Estimated time) (?:changed from .+ to .+|set to .+)$/u.test(line))) {
        return noise('redmine_metadata');
      }
      return none;
    }

    if (/^[ \t]*\*?[ \t]*environment[ \t]*[=:][ \t]*(?:production|prod)[ \t]*$/imu.test(body) &&
        /^[ \t]*\*?[ \t]*level[ \t]*[=:][ \t]*(?:error|fatal)[ \t]*$/imu.test(body)) {
      return protect;
    }
    if ((config.noiseSenders || []).some(sender => normalized(sender) === from)) {
      if (mentions(newNotes(body), aliases)) return protect;
      const title = subject.replace(/\s+/gu, ' ').trim();
      const topic = title.match(/^Новости (.+?) (?:за \d{2}\.\d{2}|с \d{2}\.\d{2} по \d{2}\.\d{2})$/u)?.[1];
      if (topic && (config.newsletterTopics || []).some(value => normalized(value).replace(/\s+/gu, ' ') === normalized(topic)) &&
          /Подписка оформлена/iu.test(body) && /Управление рассылками/iu.test(body)) {
        return noise('newsletter_digest');
      }
      const month = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
      const date = `${month} \\d{1,2}(?:st|nd|rd|th), \\d{4}`;
      const organization = title.match(new RegExp(`^Weekly Report for ([^:]+): ${date} - ${date}$`, 'u'))?.[1];
      if (organization && new RegExp(`(?:^|\\n)[ \\t]*Weekly Update for ${escape(organization)}[ \\t]*(?:\\n|$)`, 'u').test(body) &&
          /Total Project Errors/u.test(body) && /Total Project Transactions/u.test(body)) {
        return noise('sentry_weekly_report');
      }
    }
    return none;
  }

  return {classify, topicFor, gitlabAssignment};
})();
