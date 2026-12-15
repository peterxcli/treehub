function isValidTimeStamp(timestamp) {
  return !isNaN(parseFloat(timestamp)) && isFinite(timestamp);
}

/**
 * Formats a date relative to now, e.g. "3 months ago".
 * @param {string|number|Date} date
 * @param {number=} now
 */
function timeAgo(date, now = Date.now()) {
  const seconds = Math.round((new Date(date).getTime() - now) / 1000);
  if (isNaN(seconds)) return '';
  if (Math.abs(seconds) < 45) return 'just now';

  const units = [
    ['year', 365 * 24 * 3600],
    ['month', 30 * 24 * 3600],
    ['week', 7 * 24 * 3600],
    ['day', 24 * 3600],
    ['hour', 3600],
    ['minute', 60]
  ];
  const [unit, size] = units.find(([, size]) => Math.abs(seconds) >= size) || units[units.length - 1];
  const value = Math.round(seconds / size) || -1;
  return new Intl.RelativeTimeFormat('en', {numeric: 'auto'}).format(value, unit);
}

/**
 * Returns the hex-encoded SHA-256 of a string. GitHub uses it to build diff anchors (#diff-<sha256(path)>).
 * @param {string} str
 * @return {Promise<string>}
 */
async function sha256Hex(str) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Escapes text to be inserted in HTML.
 * @param {string} text
 */
function escapeHtml(text) {
  const entities = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;'};
  return String(text).replace(/[&<>"']/g, (char) => entities[char]);
}

/**
 * Removes HTML tags from a string, e.g. to show an error message as text.
 * @param {string} html
 */
function stripTags(html) {
  return String(html || '').replace(/<[^>]*>/g, '');
}

/**
 * The JSON body of a failed response. GitHub's API answers errors in JSON, also to requests of text, which
 * jQuery doesn't parse.
 * @param {!Object} jqXHR
 * @return {*} undefined if the body isn't JSON
 */
function errorJson(jqXHR) {
  if (jqXHR.responseJSON !== undefined) return jqXHR.responseJSON;
  try {
    return JSON.parse(jqXHR.responseText);
  } catch (err) {
    return undefined;
  }
}

/**
 * Splits a file or folder name where it reads well split across lines: after the "/" of merged folders, after "_" and
 * "-", before the extension, and between the words of camelCase names (OMKeyInfo: OM, Key, Info).
 * @param {string} name
 * @return {!Array<string>}
 */
function splitName(name) {
  return name.split(/(?<=[/_-])|(?=\.)|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/);
}

/**
 * Whether a credential issued and expiring at these times (RFC 3339) has passed half its lifetime, when it is renewed
 * (as pastHalfLife in app/src/lib/credentials.ts).
 */
function pastHalfLife(issuedAt, expiresAt, now = Date.now()) {
  const issued = Date.parse(issuedAt);
  const expires = Date.parse(expiresAt);
  return !isNaN(issued) && !isNaN(expires) && now > issued + (expires - issued) / 2;
}

/**
 * The part of a tree or blob URL after /owner/name/tree/ (or blob/), decoded segment by segment: the ref, then the
 * path ("refs/heads/main/src" for /o/r/tree/refs%2Fheads%2Fmain/src).
 */
function refPathOf(pathname) {
  return pathname
    .split('/')
    .slice(4)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch (err) {
        return segment;
      }
    })
    .join('/');
}

/**
 * The longest of `refs` (branch, tag or commit names) that `refPath` (refPathOf) starts with, in whole segments:
 * "feature/x" for "feature/x/src", but not for "feature/x-2/src". Null when none fits.
 */
function longestRefOf(refPath, refs) {
  const fitting = refs.filter((ref) => ref && (refPath === ref || refPath.startsWith(ref + '/')));
  return fitting.sort((a, b) => b.length - a.length)[0] || null;
}

/**
 * The commits of a pull request whose changes a page shows, from the end of its URL: /pull/<number>/<page>/<commits>.
 * - commits/<sha> and changes/<sha> show one commit, but files/<sha> all commits up to it;
 * - files/<start>..<end> and changes/<start>..<end> show the commits after start up to end. BASE as start is where the
 *   pull request starts from, HEAD as end its last commit.
 * @param {string} page "commits", "changes" or "files"
 * @param {string} commits
 * @return {?{commit: string}|{start: ?string, end: ?string}} start is null for BASE, end for HEAD. Null for anything
 *   else.
 */
function parsePullCommits(page, commits) {
  const sha = /^[0-9a-f]{7,40}$/i;
  if (sha.test(commits)) return page === 'files' ? {start: null, end: commits} : {commit: commits};
  if (page === 'commits') return null;
  const [start, end, ...rest] = commits.split('..');
  if (rest.length || !(start === 'BASE' || sha.test(start)) || !(end === 'HEAD' || sha.test(end))) return null;
  return {start: start === 'BASE' ? null : start, end: end === 'HEAD' ? null : end};
}

/**
 * Explains why GitHub refused to add a comment, when another access token can fix it: a token that GitHub doesn't
 * accept or that may not write, or an organization that restricts OAuth apps (TreeHub's sign-in), which doesn't
 * concern personal access tokens. Null for other errors, e.g. a rate limit or a line that isn't in the diff.
 * @param {{status: number=, type: string=, apiMessage: string=}} err of the adapter: the HTTP status, the type of
 *   a GraphQL error (GraphQL refuses with HTTP 200) and what GitHub says
 * @return {?string}
 */
function describeCommentRefusal(err) {
  const says = (err && err.apiMessage) || '';
  if (/OAuth App access restrictions/i.test(says)) {
    const org = (says.match(/the [`'"]?([\w.-]+)[`'"]? organization/i) || [])[1];
    return (
      `${org ? `The ${org} organization` : 'The organization of this repository'} lets only the apps it approved ` +
      'write to its repositories, and TreeHub\'s sign-in isn\'t one of them. Personal access tokens aren\'t concerned.'
    );
  }
  if (!err || /rate limit/i.test(says)) return null;
  if (err.status === 401) return `GitHub doesn't accept the access token${says ? ` (${says})` : ''}.`;
  if (err.status === 403 || err.status === 404 || err.type === 'FORBIDDEN' || err.type === 'INSUFFICIENT_SCOPES') {
    return (
      `GitHub refused the comment${says ? ` (${says})` : ''}: the access token may not write to the pull requests ` +
      'of this repository.'
    );
  }
  return null;
}

window.isValidTimeStamp = isValidTimeStamp;
window.timeAgo = timeAgo;
window.sha256Hex = sha256Hex;
window.escapeHtml = escapeHtml;
window.stripTags = stripTags;
window.errorJson = errorJson;
window.splitName = splitName;
window.pastHalfLife = pastHalfLife;
window.refPathOf = refPathOf;
window.longestRefOf = longestRefOf;
window.parsePullCommits = parsePullCommits;
window.describeCommentRefusal = describeCommentRefusal;
