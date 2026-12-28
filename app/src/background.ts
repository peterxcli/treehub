// Background service worker: answers requests of the dashboard and the sidebar (lib/messages.ts), refreshes the
// review queue periodically and shows how many pull requests need attention on the toolbar icon.
import {REFRESH_MINUTES, STALE_MS} from './config.ts';
import * as hub from './lib/hub.ts';
import type {Reply, Request} from './lib/messages.ts';

const TIMER = 'treehub.refresh';
const DASHBOARD = chrome.runtime.getURL('dashboard.html');

/** Starts the wait for the next automatic refresh over, for another random time. */
async function restartTimer(): Promise<void> {
  const {min, max} = REFRESH_MINUTES;
  await chrome.alarms.create(TIMER, {delayInMinutes: min + Math.random() * (max - min)});
}

/** Refreshes the review queue, then waits for the next time, however it went. */
async function refresh(ifOlderThanMs?: number): Promise<void> {
  // Already now, in case the browser stops this worker meanwhile
  await restartTimer();
  try {
    await hub.pull({ifOlderThanMs});
  } finally {
    await restartTimer();
  }
}

function autoRefresh(): void {
  refresh(STALE_MS).catch((err) => console.warn('[TreeHub] refresh failed:', err));
}

/** Focuses the dashboard if it is open, else opens it. */
async function openDashboard(view?: string): Promise<void> {
  const url = view ? `${DASHBOARD}#${view}` : DASHBOARD;
  const contexts = await chrome.runtime.getContexts({contextTypes: [chrome.runtime.ContextType.TAB]});
  const open = contexts.find((context) => context.documentUrl && context.documentUrl.split('#')[0] === DASHBOARD);
  if (open && open.tabId >= 0) {
    await chrome.tabs.update(open.tabId, view ? {active: true, url} : {active: true});
    if (open.windowId >= 0) await chrome.windows.update(open.windowId, {focused: true});
  } else {
    await chrome.tabs.create({url});
  }
}

async function handle(request: Request): Promise<unknown> {
  switch (request.type) {
    case 'treehub:signIn':
      return hub.signIn(request.devLogin);
    case 'treehub:signOut':
      return hub.signOut(request.everywhere);
    case 'treehub:deleteAccount':
      return hub.deleteAccount();
    case 'treehub:sync':
      return hub.sync();
    case 'treehub:refresh':
      return refresh(request.ifOlderThanMs);
    case 'treehub:refreshRepos':
      return hub.refreshRepos(request.force);
    case 'treehub:setBookmark':
      return hub.setBookmark(request.repo, request.on, request.note);
    case 'treehub:setQueued':
      return hub.setQueued({repo: request.repo, number: request.number}, request.on, {
        title: request.title,
        seen: request.seen,
        note: request.note
      });
    case 'treehub:setFinished':
      return hub.setFinished(
        {repo: request.repo, number: request.number, asOf: request.asOf, headOid: request.headOid},
        request.finished
      );
    case 'treehub:setNote':
      return hub.setNote({repo: request.repo, number: request.number}, request.note, request.was);
    case 'treehub:search':
      return hub.search(request.text, request.limit);
    case 'treehub:queueIfCommented':
      return hub.queueIfCommented({repo: request.repo, number: request.number}, request.since);
    case 'treehub:seen':
      return hub.markSeen({repo: request.repo, number: request.number}, request.force);
    case 'treehub:openDashboard':
      return openDashboard(request.view);
    case 'treehub:explainCredentials':
      return hub.explainResponse(request.response, request.source);
    case 'treehub:tokenAccepted':
      return hub.recordTokenAccepted(request.source, request.scopes);
    case 'treehub:dismissSigninProblem':
      return hub.dismissSigninProblem();
    case 'treehub:githubToken':
      return hub.currentGitHubToken();
    case 'treehub:recordView':
      return hub.recordView({kind: request.kind, repo: request.repo, number: request.number}, request.title);
    case 'treehub:listHistory':
      return hub.listHistory({limit: request.limit, cursor: request.cursor, kind: request.kind});
    case 'treehub:deleteHistoryEntry':
      return hub.deleteHistoryEntry({kind: request.kind, repo: request.repo, number: request.number});
    case 'treehub:clearHistory':
      return hub.clearHistory();
    case 'treehub:getHistorySettings':
      return hub.getHistorySettings();
    case 'treehub:setHistorySettings':
      return hub.setHistorySettings({retentionDays: request.retentionDays, paused: request.paused});
    case 'treehub:listActivity':
      return hub.listActivity({limit: request.limit, cursor: request.cursor});
    case 'treehub:refreshActivity':
      return hub.refreshActivity(request.ifOlderThanMs);
    case 'treehub:clearActivity':
      return hub.clearActivity();
    case 'treehub:setActivityPaused':
      return hub.setActivityPaused(request.paused);
    case 'treehub:getGoals':
      return hub.getGoals(request.of);
    case 'treehub:refreshGoals':
      return hub.refreshGoals(request.ifOlderThanMs, request.linked);
    case 'treehub:shareGoals':
      return hub.shareGoals(request.guests);
    case 'treehub:saveGoals':
      return hub.saveGoals(request.plan, request.version);
    case 'treehub:deleteGoals':
      return hub.deleteGoals();
    case 'treehub:listSprints':
      return hub.listSprints();
    case 'treehub:getSprint':
      return hub.getSprint(request.id);
    case 'treehub:refreshSprint':
      return hub.refreshSprint(request.id, request.ifOlderThanMs, request.linked);
    case 'treehub:createSprint':
      return hub.createSprint(request.title);
    case 'treehub:renameSprint':
      return hub.renameSprint(request.id, request.title);
    case 'treehub:shareSprint':
      return hub.shareSprint(request.id, request.guests);
    case 'treehub:deleteSprint':
      return hub.deleteSprint(request.id);
  }
  throw new Error(`Unknown request: ${(request as {type?: string}).type}`);
}

chrome.runtime.onMessage.addListener((request: Request, sender, sendResponse: (reply: Reply) => void) => {
  if (sender.id !== chrome.runtime.id || !request || typeof request.type !== 'string') return false;
  if (!request.type.startsWith('treehub:')) return false;
  handle(request).then(
    (result) => sendResponse({ok: true, result: result ?? null}),
    (err) =>
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        code: err && err.code,
        // Why the credentials were refused, e.g. an expired session (lib/credentials.ts)
        problem: err && err.problem
      })
  );
  return true; // responds asynchronously
});

chrome.action.onClicked.addListener(() => {
  void openDashboard();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === TIMER) autoRefresh();
});

chrome.runtime.onInstalled.addListener(() => {
  void hub.updateBadge();
  autoRefresh();
});

chrome.runtime.onStartup.addListener(() => {
  void hub.updateBadge();
  autoRefresh();
});
