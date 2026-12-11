const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const scope = {};
const file = path.join(__dirname, '../experiment/mail-rules.js');
if (fs.existsSync(file)) vm.runInNewContext(fs.readFileSync(file, 'utf8'), scope);
const config = {
  gitlabSenders: ['git@example.test'], redmineSenders: ['tasks@example.test'],
  sentrySenders: ['alerts@example.test'], identities: ['alex@example.test'],
  aliases: ['Alex Example', '@alex'],
};
function classify(message, settings = config) {
  assert.equal(typeof scope.LimeMailRules?.classify, 'function');
  return JSON.parse(JSON.stringify(scope.LimeMailRules.classify({
    from: 'git@example.test', subject: '', body: '', headers: {}, tags: [], ...message,
  }, settings)));
}
const empty = {tags: [], reason: '', protected: false};
const result = (tag, reason) => ({tags: [tag], reason, protected: tag !== 'noise'});
const gitlab = body => `${body}\n\n-- \nView it on GitLab: https://git.example.test/group/app/-/issues/10\nYou're receiving this email because of your account on git.example.test.`;
const redmine = (changes, description = '', summary = '* Assigned to: Another Person') =>
  `Уведомление сервера "tasks.example.test"\nЗадача #10 была обновлена (Another Person).\n\n${changes}\n\n----------------------------------------\nЗадача #10: Synthetic task\nhttps://tasks.example.test/issues/10\n${summary}\n----------------------------------------\n${description}`;

test('unknown or lookalike senders cannot activate service rules', () => {
  for (const from of ['outsider@example.test', 'git@example.test.evil', 'git@example.test, attacker@example.test', '']) {
    assert.deepEqual(classify({from, headers: {'x-gitlab-notificationreason': 'assigned'}}), empty);
  }
  assert.deepEqual(classify({headers: {'x-gitlab-notificationreason': 'assigned'}}, {}), empty);
});
test('structured personal GitLab reasons take precedence over generated noise', () => {
  for (const [reason, tag] of [['review_requested', 'todo'], ['assigned', 'todo'], ['mentioned', 'personal']]) {
    assert.deepEqual(classify({headers: {'x-gitlab-notificationreason': reason}, body: gitlab('Milestone changed to Sprint 3')}), result(tag, `gitlab_${reason}`));
  }
});
test('existing protected native labels prevent noise', () => {
  for (const tag of ['important', '$label1', 'personal', 'todo', 'needs-reply', 'deadline', 'lime-important', 'lime-personal', 'lime-todo', 'lime-needs-reply', 'lime-deadline', 'waiting', 'lmc-important', 'lmc-todo', 'lmc-waiting']) {
    assert.deepEqual(classify({tags: [tag], body: gitlab('Milestone changed to Sprint 3')}), {...empty, protected: true});
  }
});
test('only complete generated GitLab milestone updates become noise', () => {
  assert.deepEqual(classify({body: gitlab('Milestone changed to Sprint 3 ( https://git.example.test/milestone/3 )')}), result('noise', 'gitlab_milestone'));
  for (const body of ['Milestone changed to Sprint 3', gitlab('Alex commented:\nMilestone changed to Sprint 3'), gitlab('Milestone changed to Sprint 3\nPlease investigate'), gitlab('Milestone changed to Sprint 3, please investigate')]) {
    assert.deepEqual(classify({body}), empty);
  }
});
test('closed and merged GitLab generated events become noise without personal signals', () => {
  for (const [body, reason] of [
    ['Issue was closed by Another Person\nIssue #10: https://git.example.test/issues/10', 'gitlab_closed'],
    ['Issue was closed by Another Person with merge request !3 (https://git.example.test/merge_requests/3)\nIssue #10: https://git.example.test/issues/10', 'gitlab_closed'],
    ['Merge request !3 was merged by Another Person\nhttps://git.example.test/merge_requests/3', 'gitlab_merged'],
  ]) assert.deepEqual(classify({body: gitlab(body)}), result('noise', reason));
  assert.deepEqual(classify({body: gitlab('Merge request !3 was merged by @alex')}), result('personal', 'gitlab_mentioned'));
});
test('open-thread approvals, resolved discussions, arbitrary comments and other assignments stay visible', () => {
  for (const body of ['Another Person approved this merge request.', 'All discussions were resolved.', 'Reassigned Issue 10\nAnother Person was added as an assignee.', 'Thanks!', 'Please review by Friday?', 'Another Person commented:\nIssue was closed by Another Person']) {
    assert.deepEqual(classify({body: gitlab(body)}), empty);
  }
});
test('successful pipeline headers allow noise only without incident, recovery or release signals', () => {
  const headers = {'x-gitlab-pipeline-status': 'success'};
  assert.deepEqual(classify({headers, subject: 'Pipeline #10 succeeded', body: 'All jobs passed.'}), result('noise', 'gitlab_pipeline_success'));
  for (const subject of ['Pipeline has been fixed', 'Pipeline recovered', 'Production pipeline succeeded', 'Deploy succeeded', 'Release complete', 'Security scan passed', 'Previous error fixed', 'Пайплайн восстановлен', 'Выкладка завершена', 'Продакшн доступен']) {
    const answer = classify({headers, subject});
    assert.deepEqual(answer.tags, [], subject);
    assert.equal(answer.protected, true, subject);
  }
  assert.deepEqual(classify({headers, body: 'Deployment to production succeeded'}), {...empty, protected: true});
  assert.deepEqual(classify({headers: {'x-gitlab-pipeline-status': 'failed'}, body: gitlab('Milestone changed to Sprint 3')}), {...empty, protected: true});
});
test('Redmine assignment targets exact own names or addresses only in new changes', () => {
  for (const target of ['Alex Example', 'alex@example.test']) {
    assert.deepEqual(classify({from: 'tasks@example.test', body: redmine(`Параметр Назначена изменился с Another Person на ${target}`)}), result('todo', 'redmine_assigned'));
  }
  for (const changes of ['Параметр Назначена изменился с Alex Example на Another Person', 'Параметр Назначена изменился с Another Person на Alex Example Jr']) {
    assert.deepEqual(classify({from: 'tasks@example.test', body: redmine(changes)}), empty);
  }
});
test('Redmine direct handle mentions are personal only in new unquoted notes', () => {
  assert.deepEqual(classify({from: 'tasks@example.test', body: redmine('@alex, please look at the patch.')}), result('personal', 'redmine_mentioned'));
  for (const changes of ['@alexander please look', '> @alex please look', '[quote]\n@alex please look\n[/quote]', '```\n@alex\n```', 'Thanks!', 'Can you review this tomorrow?']) {
    assert.deepEqual(classify({from: 'tasks@example.test', body: redmine(changes)}), empty);
  }
});
test('Redmine historical task descriptions and summary assignees cannot create actions', () => {
  assert.deepEqual(classify({from: 'tasks@example.test', body: redmine('Параметр Версия изменился на 2.0', '@alex please act\nПараметр Назначена изменился на Alex Example', '* Назначена: Alex Example')}), result('noise', 'redmine_metadata'));
  assert.deepEqual(classify({from: 'tasks@example.test', body: redmine('A fresh ordinary comment', '@alex please act')}), empty);
});
test('Redmine metadata noise requires every new line to be a supported generated change', () => {
  for (const changes of ['Параметр Версия изменился на 2.0', 'Параметр Приоритет изменился с Низкий на Нормальный\nПараметр Оценка времени изменился с 1 на 2']) {
    assert.deepEqual(classify({from: 'tasks@example.test', body: redmine(changes)}), result('noise', 'redmine_metadata'));
  }
  for (const changes of ['Параметр Версия изменился на 2.0\nA new note', 'Параметр Версия изменился на 2.0\n@alex please act', 'Параметр Назначена изменился на Another Person', 'Параметр Статус изменился с Открыта на Закрыта', 'Параметр Срок завершения изменился на 2026-11-01']) {
    assert.equal(classify({from: 'tasks@example.test', body: redmine(changes)}).tags.includes('noise'), false);
  }
  assert.deepEqual(classify({from: 'tasks@example.test', body: 'Параметр Версия изменился на 2.0'}), empty);
});
test('Redmine unbounded or quoted update sections cannot activate generated rules', () => {
  for (const body of [redmine('Параметр Версия изменился на 2.0').split('----------------------------------------')[0], redmine('Параметр Версия изменился на 2.0').replace('Задача #10 была обновлена', 'A person quoted: Задача #10 была обновлена')]) {
    assert.deepEqual(classify({from: 'tasks@example.test', body}), empty);
  }
});
test('Sentry protects explicit production errors without assigning important', () => {
  for (const environment of ['production', 'prod']) for (const level of ['error', 'fatal']) {
    assert.deepEqual(classify({from: 'alerts@example.test', body: `Tags\n----\n* environment = ${environment}\n* level = ${level}\nException\nRuntimeException: unavailable`}), {...empty, protected: true});
  }
  for (const body of ['* environment = develop\n* level = error', '* environment = production\n* level = warning', '* environment = staging\nRuntimeException: production data not available', 'Repeated alert', '* environment = not-production\n* level = error']) {
    assert.deepEqual(classify({from: 'alerts@example.test', body}), empty);
  }
});
test('the classifier is pure and bounds local body parsing', () => {
  const message = {from: 'tasks@example.test', headers: {}, tags: [], body: redmine('Ordinary note') + ' '.repeat(33000) + '@alex'};
  const before = JSON.stringify([message, config]);
  assert.deepEqual(classify(message), empty);
  assert.equal(JSON.stringify([message, config]), before);
});

test('protected native labels block noise without suppressing a new explicit action', () => {
  assert.deepEqual(classify({tags: ['important'], headers: {'x-gitlab-notificationreason': 'assigned'}}), result('todo', 'gitlab_assigned'));
  assert.deepEqual(classify({from: 'tasks@example.test', tags: ['personal'], body: redmine('Параметр Назначена изменился на Alex Example')}), result('todo', 'redmine_assigned'));
});


test('GitLab direct handle mentions are personal only in current unquoted text', () => {
  assert.deepEqual(classify({body: gitlab('Another Person commented:\n@alex please check.')}), result('personal', 'gitlab_mentioned'));
  for (const body of ['Another Person commented:\n> @alex please check', 'Another Person commented:\n@alexander please check', 'Another Person commented:\n```\n@alex\n```']) {
    assert.deepEqual(classify({body: gitlab(body)}), empty);
  }
});

const digestConfig = {...config, noiseSenders: ['news@example.test', 'alerts@example.test'], newsletterTopics: ['Engineering', 'Research']};
const newsletter = {from: 'news@example.test', subject: 'Новости Engineering за 23.10', body: 'Подписка оформлена\nЧитать дальше\nУправление рассылками'};
test('newsletters require an exact sender, approved topic, generated dated subject and body markers', () => {
  for (const subject of ['Новости Engineering за 23.10', 'Новости Research с 20.10 по 23.10', 'Новости  Engineering   за 23.10']) {
    assert.deepEqual(classify({...newsletter, subject}, digestConfig), result('noise', 'newsletter_digest'));
  }
  for (const message of [
    {...newsletter, from: 'news@example.test.evil'}, {...newsletter, subject: 'Новости Other за 23.10'},
    {...newsletter, subject: 'Re: Новости Engineering за 23.10'}, {...newsletter, body: 'Подписка оформлена'},
    {...newsletter, subject: 'A personal update'}, {...newsletter, body: 'Управление рассылками'},
  ]) assert.deepEqual(classify(message, digestConfig), empty);
  assert.deepEqual(classify(newsletter, config), empty);
  assert.deepEqual(classify(newsletter, {...digestConfig, newsletterTopics: []}), empty);
});

test('noise sender whitelists never override personal labels or explicit direct mentions', () => {
  assert.deepEqual(classify({...newsletter, tags: ['todo']}, digestConfig), {...empty, protected: true});
  assert.deepEqual(classify({...newsletter, body: newsletter.body + '\n@alex please act'}, digestConfig), {...empty, protected: true});
  assert.deepEqual(classify({...newsletter, subject: 'Production is down'}, digestConfig), empty);
});

test('Sentry weekly reports require the sender whitelist and matching organization markers', () => {
  const weekly = {from: 'alerts@example.test', subject: 'Weekly Report for example: October 15th, 2026 - October 22nd, 2026', body: 'Weekly Update for example\nTotal Project Errors\nTotal Project Transactions'};
  assert.deepEqual(classify(weekly, digestConfig), result('noise', 'sentry_weekly_report'));
  assert.deepEqual(classify({...weekly, body: '  Weekly Update for example  \n Total Project Errors \n Total Project Transactions '}, digestConfig), result('noise', 'sentry_weekly_report'));
  assert.deepEqual(classify(weekly, {...digestConfig, sentrySenders: []}), result('noise', 'sentry_weekly_report'));
  for (const message of [
    {...weekly, subject: '[Sentry] 3 new alerts since yesterday'},
    {...weekly, body: 'Weekly Update for another\nTotal Project Errors\nTotal Project Transactions'},
    {...weekly, body: 'Weekly Update for example\nTotal Project Errors'},
  ]) assert.deepEqual(classify(message, digestConfig), empty);
  assert.deepEqual(classify(weekly, config), empty);
  assert.deepEqual(classify({...weekly, body: weekly.body + '\n* environment = production\n* level = error'}, digestConfig), {...empty, protected: true});
});

test('GitLab issue creation descriptions cannot turn historical handles into personal mentions', () => {
  for (const body of ['Another Person created an issue: #10\nDescription copied from a previous task: @alex please check.', 'Another Person created a merge request: !10\nOld description: @alex please check.']) {
    assert.deepEqual(classify({body: gitlab(body)}), {...empty, protected: true});
  }
});
test('weekly whitelists cannot hide explicit production errors even without a configured Sentry source', () => {
  assert.deepEqual(classify({from: 'alerts@example.test', subject: 'Weekly Report for example: Oct 15th, 2026 - Oct 22nd, 2026', body: 'Weekly Update for example\nTotal Project Errors\nTotal Project Transactions\n* environment = production\n* level = error'}, {...digestConfig, sentrySenders: []}), {...empty, protected: true});
});


test('a horizontal rule inside a fresh Redmine note cannot hide the note as task history', () => {
  const changes = 'Параметр Версия изменился на 2.0\n\n----------------------------------------\n@alex, please investigate the regression.';
  assert.deepEqual(classify({from: 'tasks@example.test', body: redmine(changes)}), empty);
  assert.deepEqual(classify({from: 'tasks@example.test', body: redmine('Параметр Версия изменился на 2.0').replace('Задача #10: Synthetic task', 'A free-form note')}), empty);
});

test('assignment tracking uses exact service, account, project and object IDs', () => {
  const {topicFor} = scope.LimeMailRules;
  const git = {'x-gitlab-project-id':'7', 'x-gitlab-issue-id':'23'};
  const key = (headers, account = 'one') => topicFor('git@example.test', headers, config, account)?.key;
  assert.ok(key(git));
  assert.notEqual(key(git), key(git, 'two'));
  assert.notEqual(key(git), key({...git, 'x-gitlab-project-id':'8'}));
  assert.notEqual(key(git), key({'x-gitlab-project-id':'7', 'x-gitlab-mergerequest-id':'23'}));
  for (const invalid of [{}, {'x-gitlab-issue-id':'23'}, {...git, 'x-gitlab-issue-id':'23 45'}, {...git, 'x-gitlab-mergerequest-id':'23'}]) {
    assert.equal(key(invalid), undefined);
  }
  assert.equal(topicFor('unknown@example.test', git, config, 'one'), null);
  const redmineTopic = (host, login) => topicFor('tasks@example.test', {
    'x-redmine-host':host, 'x-redmine-issue-id':'10', 'x-redmine-issue-assignee':login,
  }, config, 'one');
  const topic = redmineTopic('tasks.example.test', 'ALeX');
  assert.equal(topic.assigned, true);
  assert.equal(redmineTopic('tasks.example.test', 'alex2').assigned, false);
  assert.notEqual(topic.key, redmineTopic('other.example.test', 'alex').key);
});

test('GitLab follow-ups require a discussion on a tracked issue or merge request', () => {
  const headers = {'x-gitlab-discussion-id':'discussion'};
  const body = gitlab('Sam commented: https://git.example.test/notes/4\n\nAny news?');
  assert.deepEqual(classify({body, headers, followed:true}), result('personal', 'gitlab_followup'));
  assert.deepEqual(classify({body, headers}), empty);
  assert.deepEqual(classify({body:gitlab('All reviewers were removed.'), followed:true}), empty);
  assert.deepEqual(classify({body, headers, followed:true, from:'other@example.test'}), empty);
});

test('Redmine custom trackers distinguish new comments from changes, quotes and history', () => {
  const support = changes => redmine(changes, 'Old question', '* Assigned to: Alex Example')
    .replace('Задача #10:', 'Support #10:');
  const check = (body, id = '10') => classify({from:'tasks@example.test', followed:true, body, headers:{'x-redmine-issue-id':id}});
  for (const changes of ['Any news?', 'Параметр Статус изменился на Открыта\n\nAny news?']) {
    assert.deepEqual(check(support(changes)), result('personal', 'redmine_followup'));
  }
  for (const changes of ['', '> Old question', 'Параметр Статус изменился на Закрыта', '* Status changed from Open to Closed', 'Параметр Назначена изменился на Another Person']) {
    assert.deepEqual(check(support(changes)), empty);
  }
  assert.deepEqual(check(support('Any news?'), '11'), empty);
  assert.deepEqual(check(support('Any news?').replace('Support #10:', 'Support #11:')), empty);
  assert.deepEqual(check(support('Параметр Назначена изменился на Alex Example')), result('todo', 'redmine_assigned'));
});

test('GitLab review requests and discussion text never change assignee periods', () => {
  const settings = {aliases:['Alex Example','@alex'], identities:['alex@example.test']};
  const reassignment = 'Reassigned Issue 2\n\nhttps://git.example.test/issues/2\n\n';
  const removed = 'Alex Example was removed as an assignee.';
  const change = (body, extra = {}) => scope.LimeMailRules.gitlabAssignment({
    headers:{'x-gitlab-issue-id':'23', ...extra}, body,
  }, settings);
  assert.equal(change('New issue', {'x-gitlab-notificationreason':'assigned'}), true);
  assert.equal(change('Review', {'x-gitlab-notificationreason':'review_requested'}), null);
  assert.equal(change(reassignment + 'Sam was added as an assignee.\n' + removed), false);
  assert.equal(change(reassignment + 'All assignees were removed.'), false);
  assert.equal(change(reassignment + 'Alex Example Jr was removed as an assignee.'), null);
  assert.equal(change(reassignment + 'Sam was added as an assignee.'), null);
  assert.equal(change(reassignment + removed, {'x-gitlab-discussion-id':'quote'}), null);
  assert.equal(change(removed), null);
  assert.equal(change('All reviewers were removed.'), null);
  assert.equal(change('Reassigned merge request 9\nhttps://git.example.test/mr/9\n' + removed,
    {'x-gitlab-issue-id':'', 'x-gitlab-mergerequest-id':'79'}), false);
});
