# Chrome Web Store listing

Copy these into the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole) for the TreeHub item.

## Package

Upload `dist/chrome.zip` (built with `npm run dist`).

## Store listing tab

**Name** (from the manifest): TreeHub

**Summary** (from the manifest): Code tree for GitHub with pull request review tools, repository bookmarks and a review queue.

**Category**: Developer Tools

**Language**: English

**Description**:

```text
TreeHub adds an IDE-like code tree and pull request review tools to GitHub.

CODE TREE
• Browse any repository as a tree, with file-type icons
• Lazy loading for huge repositories
• Pin, resize and dock the sidebar on the left or right; double-click its edge to fit it to the tree
• Nothing is cut at any width: names wrap where they read well, and the stats of a change move below the name when needed
• Follows GitHub's light and dark themes

PULL REQUEST CHANGES
• Only the files a pull request or commit changes, with additions and deletions per file and folder
• The files you already marked as viewed
• Review conversations in the tree: author, replies, resolved and outdated states
• Click a file or a conversation to jump to it

VIEW FULL FILE
• A "View full" button on each diff shows the entire file with its changes and syntax highlighting
• Existing conversations appear next to their lines
• Select lines with a click, Shift+click or drag, then comment on them or copy their permalink
• Comment on any line or range, start a review or add to your pending review
• Write comments like on GitHub: Markdown toolbar and shortcuts, suggested changes, and a preview rendered by GitHub, with code snippets for permalinks to lines of the repository

PULL REQUEST NAVIGATION
• The repository's open pull requests, with filters: awaiting your review, reviewed by you, no reviews, changes requested, review required, approved

REVIEW QUEUE
• One click on a pull request adds it to your review queue; the icon turns bold while it is queued
• Pull requests you comment on or review join your queue by themselves (this can be switched off)
• For each queued pull request, TreeHub shows what concerns you, each as its own status: review requested, new commits since your review, replies to your review comments and who wrote them, when you were last mentioned, updates since you last looked, approved, approved by you, your other reviews, changes requested, checks, merge conflicts, draft, ready for review, merged, closed
• Refreshed every 10 to 20 minutes; the toolbar icon counts the pull requests that need your attention
• Mark a pull request as finished once you are done reviewing it, merged or not: it comes back by itself on a new review request, reply or mention, or when commits are pushed after your review

BOOKMARKS
• One click bookmarks the current repository; the icon turns bold once bookmarked
• Your bookmarks with their description, language, stars, open pull requests and issues

NOTES AND SEARCH
• Add a note when you queue a pull request or bookmark a repository (or later, from the dashboard): why you follow it, what to check
• Search your notes, pull request titles and repository names from the dashboard: best matches first, matching words highlighted, other forms of words found too

HISTORY
• The repositories and pull requests you open on GitHub, most recent first and grouped by day, so you can find them again
• Kept 30 days after your last visit by default (from 1 to 365 days); pause the recording, remove entries or clear it anytime

ACTIVITY
• What you did on GitHub, day by day: the commits you pushed, the pull requests you opened or merged, your reviews and comments, and the reviews others asked of you
• Each day in numbers, then by pull request, with links to GitHub
• Kept for a year, while GitHub only tells of the last 30 days; pause or clear it anytime

GOALS
• Plan a stretch of time in phases, like your first 90 days in a team: how many pull requests to get merged and to review in each phase, and what to get done by then
• TreeHub counts them on GitHub, in the repositories you choose, and shows whether you are on pace: the numbers of the phase under way, and a chart of the whole plan against its goal
• Write what to get done in the tab, as a list to tick off and drag into order, saved as you write; links to pull requests and issues on GitHub show their state, and links to issues in Apache's Jira their status, with their open subtasks under them and the pull requests Jira links them to, if you allow it; point at one for a card with who it is assigned to
• Share the plan with teammates by their GitHub handles: you write its lists together, and see each other's caret, selection and pointer live

SPRINTS
• Write a sprint plan as one list: a heading for each sprint, with its days, and the items under it; paste one you have, as Markdown or from a document
• Each sprint shows its days, whether it is under way, and how many of its items are done
• Links to issues in Apache's Jira or in your team's Jira Cloud site show their status and the pull requests linked to them, each with its state, if you allow it; point at one for a card with who it is assigned to
• As many plans as you need, each shared with the teammates you name, and written together live

DASHBOARD
• The extension's own page lists your review queue, with filters by status and sorting, your bookmarks, your activity, your goals, your sprint plans and your history, and searches your notes
• Sign in with GitHub: your bookmarks, queue, activity, goals, sprint plans and history follow you across browsers

PRIVACY
The code tree and review tools work on public repositories without any setup or account, and talk only to GitHub. Bookmarks, the review queue, the history, the activity and the goals need you to sign in with GitHub: the TreeHub server then keeps your GitHub handle, your bookmarks and your queued pull requests, with your notes on them and what the dashboard shows of them from GitHub (titles, statuses, details of the repositories), the repositories and pull requests you open, what you did on GitHub (pushes with the titles of your commits, pull requests, reviews, comments without their text), and the goals you set, with the pull requests that count for them, private repositories included. Your GitHub token stays in your browser, which reads GitHub with it, and you can delete your account from the dashboard. Details: https://github.com/peterxcli/treehub/blob/main/PRIVACY.md

TreeHub is open source under the AGPL-3.0: https://github.com/peterxcli/treehub
Based on the open-source edition of Octotree. Not affiliated with or endorsed by Octotree or GitHub.
```

**Graphic assets** (in this folder):

- Store icon: `icon-128.png`
- Screenshots (1280×800), in this order:
  1. `screenshot-1.png`: a pull request, its changes and review conversations in the sidebar
  2. `screenshot-2.png`: View full, commenting on two lines with a Markdown preview (code snippet, suggested change)
  3. `screenshot-3.png`: the review queue in the dashboard
  4. `screenshot-4.png`: the sidebar docked on the right in the dark theme, names wrapping rather than cut
  5. `screenshot-5.png`: the code tree of a repository
- Small promo tile (440×280): `promo-small.png`

**Homepage URL**: https://github.com/peterxcli/treehub

**Support URL**: https://github.com/peterxcli/treehub/issues

## Privacy tab

**Single purpose description**:

```text
TreeHub helps developers navigate and review code on GitHub: a code tree and pull request review tools (changed files, review conversations, full-file diffs, pull request navigation) on GitHub pages, plus repository bookmarks, a review queue that tracks what changed on the pull requests the user follows, a day-by-day view of the user's own activity on GitHub, and goals the user sets for their own pull requests and reviews there.
```

**Permission justifications**:

- `storage`:

  ```text
  Saves the user's settings (sidebar width, docking side, pinning, hotkeys, pull request filter), the optional GitHub access token, the sign-in session, a local copy of the user's bookmarks and review queue (with the user's notes, the statuses of the pull requests and the details of the repositories), so that GitHub pages and the dashboard show them without waiting, and which of the user's GitHub events were read already for the Activity tab (their IDs), not to read them again.
  ```

- `identity`:

  ```text
  Runs "Sign in with GitHub" with chrome.identity.launchWebAuthFlow: the GitHub OAuth authorization page opens in a window, and the result comes back to the extension through its chromiumapp.org redirect URL. Sign-in is optional and only needed for bookmarks and the review queue.
  ```

- `alarms`:

  ```text
  Refreshes the statuses of the pull requests in the user's review queue every 10 to 20 minutes, so the count of pull requests that need attention on the toolbar icon stays current, and reads along with them the user's own activity on GitHub, which GitHub only keeps for 30 days, and how far the user is with the goals they set.
  ```

- Host permission (content script on `https://github.com/*`):

  ```text
  The content script shows the TreeHub sidebar on GitHub pages. It reads the current page to know which repository, branch, pull request or commit to show, and adds the "View full" buttons to pull request diffs. On pull requests, it notices when the user posts a comment (without reading it), to add the pull request to the user's review queue.
  ```

- Optional host permission (`https://issues.apache.org/*`):

  ```text
  Optional, and asked for in the dashboard only when the goals or a sprint plan the user wrote link to issues in Apache's Jira, by a button the user clicks. Then the extension reads the title, status, resolution and assignee's name of those issues and of their subtasks, and the pull requests linked to them, from Jira's public API (issues.apache.org/jira/rest/api/2/search and .../issue/KEY/remotelink), without the user's cookies there, to show them next to the links, as it shows the state of linked GitHub pull requests.
  ```

- Optional host permission (`https://*.atlassian.net/*`):

  ```text
  Optional, and never asked for as a whole: only for the one Jira Cloud site (like example.atlassian.net) that the goals or a sprint plan the user wrote link to, in the dashboard, by a button the user clicks. Such a site is private to the user's team, so the extension reads it as the user, with their sign-in there (credentials: include), and only reads: the title, status, resolution and assignee's name of the linked issues (/rest/api/3/issue and /rest/api/3/search/jql), and the pull requests linked to them (/rest/api/2/issue/KEY/remotelink and the site's development panel data), to show them next to the links. The pattern is a wildcard because each team's site has its own subdomain, which the extension can't know in advance.
  ```

**Are you using remote code?** No, I am not using remote code. (All code, including highlight.js, is bundled in the package.)

**Data usage**, check:

- **Personally identifiable information**: when the user signs in, the TreeHub server stores their GitHub handle, user ID, name and avatar URL from their GitHub profile.
- **Authentication information**: the GitHub token (from signing in, or a personal access token) stored locally and sent only to GitHub's API; when GitHub makes the token from signing in expire, its refresh token, stored locally and sent to the TreeHub server only to renew the token (passed on to GitHub, not stored); the TreeHub session token stored locally and sent only to the TreeHub server.
- **Web history**: while the user is signed in, the GitHub repositories and pull requests they open (repository name, pull request number and title, first and last visit, number of visits), stored by the TreeHub server for the user's history; deleted a set number of days after the last visit (30 by default, 1 to 365), pausable and clearable in the dashboard. Also, for pull requests in the review queue, the time the user last opened them, and the time they finished reviewing them.
- **Website content**: the names of bookmarked repositories and the repository, number and title of queued pull requests, with the notes the user writes on them, stored by the TreeHub server (with a search index of them, for searching them in the dashboard); what the dashboard shows of them, read on GitHub by the extension and stored by the TreeHub server to show the same in all the user's browsers, private repositories included: the author, state, dates, latest commit and statuses of each pull request (with the handles of those who replied to the user and a link to the latest reply, not its text), and the description, language and counts of each repository; review comments the user writes are sent to GitHub when the user previews or adds them. Also, for the Activity tab, what the user did on GitHub, as GitHub lists it for their account, and the reviews others asked of them, read on GitHub by the extension and stored by the TreeHub server, private repositories included: the kind of each action (push, pull request opened or merged, review, comment, issue, release, review request), its time, repository, pull request or issue (number and title), and the branch, the IDs and first message lines of the user's commits, the outcome of a review, or the handle of who asked for the review; not the text of comments; deleted after a year, pausable and clearable in the dashboard. Also, for the Goals tab, the plan the user writes (its days, the repositories that count, how many pull requests to get merged and to review), the lists of what to get done that they write there, and how far they are with it, read on GitHub by the extension and stored by the TreeHub server, private repositories included: the repository, number, title and time of the user's pull requests merged during the plan and of the pull requests they reviewed during it, and the title and state of the pull requests and issues the lists link to, on GitHub and, if the user allows reading it, in Apache's Jira (issues.apache.org, read as any visitor can, with their subtasks, the name of who each is assigned to and their linked pull requests) or in the user's Jira Cloud site (read as the user, signed in there: the title, status and resolution of the linked issues, the name of who each is assigned to, and the addresses and states of the pull requests linked to them); deleted with the plan. The same for the Sprints tab: the name and the list of each sprint plan the user writes, and the title and state of what it links to on GitHub and in these Jiras; deleted with the plan. Only if the user shares their goals or a sprint plan, by naming GitHub handles in its tab, those people can read this and write the lists; while the tab is open, each change of the lists is passed on to the others who have the plan open, and so are, without being stored, where the user is in them (caret, selection, pointer) and the user agent of their browser (to tell apart the browsers that one user has the plan open in). Other page content is only read locally.

Then check all three certifications (not sold to third parties, not used for unrelated purposes, not used for creditworthiness).

**Privacy policy URL**: https://github.com/peterxcli/treehub/blob/main/PRIVACY.md

## Distribution tab

- Payments: free
- Visibility: Public
- Regions: all regions

## Test instructions (optional field for reviewers)

```text
Steps 1-5 need no account or setup.
1. Open https://github.com/apache/ozone/pull/11302/files and move the mouse over the "TreeHub" tab on the left edge of the page (or press Ctrl+Shift+S) to show the sidebar. Click the pin icon to keep it open.
2. The tree lists the files changed by the pull request, with additions/deletions. Click the speech-bubble counts to show review conversations; click a file or conversation to jump to it.
3. Click "View full" in the header of any diff to see the whole file with its changes.
4. Click the pull request icon in the sidebar header (second row) to list open pull requests and try the filters.
5. Click the sidebar icon in the sidebar footer to dock the sidebar on the right.
Bookmarks and the review queue need a GitHub account (any account works):
6. Click the TreeHub toolbar icon to open the dashboard and click "Sign in with GitHub".
7. Back on the pull request, click the review icon in the sidebar header (second row) to add it to the review queue, and the bookmark icon to bookmark the repository. Both turn bold.
8. After each click, a box in the sidebar offers to add a note: type one and click "Save note" (or "Skip").
9. The dashboard lists the queued pull request with its statuses, and the bookmark, with their notes. The Search tab finds them by a word of a note. The account menu has "Delete account".
```
