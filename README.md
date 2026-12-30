# TreeHub

Browser extension that adds an IDE-like code tree, pull request review tools, repository bookmarks and a pull request review queue, with notes you can search, to GitHub.

<img src="docs/screenshots/overview.png" width="1280" alt="TreeHub's sidebar next to a pull request: the files it changes, with their additions and deletions, and its review conversations">

## Features

### Code tree

Browse repositories as a tree with file-type icons. Huge repositories are lazy-loaded.

<img src="docs/screenshots/code-tree.png" width="1000" alt="The code tree of a repository in the sidebar">

### Pull request changes

Only the files a pull request (or commit) changes, with additions and deletions per file and folder, the files you marked as viewed, and the review conversations with their author, replies and resolved/outdated state. Click a file or a conversation to jump to it.

<img src="docs/screenshots/pull-request-changes.png" width="540" alt="The files changed by a pull request, with their additions and deletions, viewed files and a review conversation">

### View full file

A "View full" button on each pull request diff shows the entire file with its changes, syntax highlighting and conversations. Click line numbers to select lines (Shift+click or drag for a range), then comment on them or copy their permalink. In long files, a minimap beside the file marks where the changes and conversations are: click or drag it to scroll there. The buttons at the top go to the previous or next change (or press P and N), and to the top or bottom of the file (Home and End). Next to them, choose between a unified and a split view.

It also works on the changes of one commit, or of a range of commits, picked on the "Files changed" page. Your comments go on the same lines in the latest diff of the pull request; when a line changed since, the comment is posted on the file, with a link to the line you commented on.

<img src="docs/screenshots/view-full.png" width="1232" alt="The View full dialog: the entire file with its changes, two lines selected with Comment and Copy permalink">

The comment box works like GitHub's: a Markdown toolbar and shortcuts, suggested changes, and a Preview tab rendered by GitHub, where permalinks to lines of the repository show as code snippets (also in conversations). GitHub only accepts line comments on lines of the diff, within one hunk for several lines, so comments on other lines are posted as file comments linking to them.

<img src="docs/screenshots/comment-write.png" width="832" alt="The comment box: Write and Preview tabs, a Markdown toolbar and a comment with a permalink and a suggestion">

<img src="docs/screenshots/comment-preview.png" width="896" alt="The preview of the comment: the permalink as a code snippet and the suggested change">

### Pull request navigation

The open pull requests of the repository, with review filters (awaiting your review, reviewed by you, no reviews, changes requested, review required, approved).

<img src="docs/screenshots/pull-request-list.png" width="720" alt="The repository's open pull requests, with the review filters">

### Sidebar

Pin, resize and dock it on the left or right; double-click its edge to fit it to the tree. At any width, nothing is cut: names wrap where they read well (after the / of merged folders, between the words of names), the stats of a change go below the name when they don't fit next to it, and levels indent less in a narrow sidebar. Follows GitHub's light and dark themes.

<img src="docs/screenshots/sidebar-dark.png" width="760" alt="The sidebar docked on the right, in GitHub's dark theme">

### Bookmarks

Click the bookmark icon in the sidebar to bookmark the current repository. It turns bold once bookmarked; click it again to remove the bookmark. The dashboard lists them, and can add them too.

<img src="docs/screenshots/bookmarks.png" width="1100" alt="The bookmarks in the dashboard">

### Review queue

On a pull request, click the review icon in the sidebar to follow it (bold when queued). TreeHub then tracks, for you, independent statuses of each queued pull request: review requested, new commits since your review, replies to your review comments (and who replied), when you were last mentioned, updates since you last looked, approved, approved by you, your other reviews, changes requested, checks, merge conflicts, draft, ready for review, merged and closed. Queued pull requests are refreshed every 10 to 20 minutes, and the toolbar icon counts those that need your attention.

Pull requests stay under "To review" in the dashboard, and can need your attention, until you say you are finished with them, even once they are merged or closed. Finish one with its check button, whatever its state on GitHub: it moves to "Finished". It comes back by itself when you get a review request, a reply or a mention, or when commits are pushed after your review; other activity, like merging it, leaves it there. You can also put it back yourself, from the dashboard or with the review icon on the pull request.

The queue follows GitHub like a replica follows a log. The TreeHub server keeps what the dashboard shows of each pull request, and until when GitHub's changes are in it. A refresh, automatic or with the Refresh button, goes on from there:

1. The browser gets the latest from the TreeHub server, perhaps from a refresh of your other browser.
2. It searches GitHub for your pull requests that changed since then, and reads those of your queue again. It also reads the ones to review, as their checks and merge conflicts can change without showing in the search. Finished pull requests, and those nobody updated for 3 months, are only read when the search finds them. The search finds pull requests you took part in or were asked to review: one you only follow keeps showing what was last read once you finish it, until you open it.
3. It saves what changed on the server, with the new time, all at once. If nothing changed, only the time moves.

If another browser saved a refresh in between, the server refuses the second one: that browser shows what the first one saved, and waits for its next refresh. Each browser waits a random time between 10 and 20 minutes, so they rarely meet. Your browsers do the reading, as the server has no access to GitHub: while none is open, nothing is refreshed.

Your own changes, like finishing a review, are made again by themselves if another browser changed the same pull request meanwhile. If both changed a note, TreeHub asks you which to keep.

A pull request you comment on or review joins your queue by itself, to follow the replies: after you post on a pull request page, TreeHub asks GitHub whether you commented (it never reads what you type). Switch it off in the settings ("Add pull requests I comment on to my review queue").

<img src="docs/screenshots/review-queue.png" width="1100" alt="The review queue in the dashboard: filters by status and the statuses of each pull request">

### Notes and search

When you bookmark a repository or queue a pull request, the sidebar offers to add a note: why you follow it, what to check (<kbd>⌘</kbd>+<kbd>Enter</kbd> saves it, <kbd>Esc</kbd> skips). The dashboard's add forms take a note too, and the note button of each bookmark or queued pull request adds, edits or removes it later.

<img src="docs/screenshots/note-prompt.png" width="560" alt="The sidebar after bookmarking a repository, offering to add a note">

The Search tab of the dashboard (or <kbd>/</kbd>) searches your notes, the titles of your queued pull requests and the names of the repositories. Results come best first (ranked with BM25, a note counting more than a title, and a title more than a repository name) with the matching words highlighted. Words are found in other forms too ("review" finds "reviewing"), the last one while you type it, and Chinese, Japanese and Korean text as well.

<img src="docs/screenshots/search.png" width="1100" alt="Searching for checksum: two queued pull requests and a bookmark, with the word highlighted in their titles and notes">

### Credential problems explained

When GitHub refuses TreeHub's token (expired or revoked, missing scope, no access to the repository, organization single sign-on or app restrictions, rate limit), a popup says why, with the token, its scopes and when GitHub last accepted it, and how to fix it. An expired TreeHub sign-in shows its expiry date.

<img src="docs/screenshots/credential-problem.png" width="900" alt="A popup explaining that GitHub doesn't accept the token anymore, with the request, the token and how to fix it">

### History

While you are signed in, TreeHub remembers the repositories and pull requests you open, most recent first. Each entry is kept 30 days after your last visit by default (1 to 365 days); pause the recording, remove entries or clear the history in the dashboard.

<img src="docs/screenshots/history.png" width="1100" alt="The history in the dashboard: repositories and pull requests, most recent first">

### Activity

The Activity tab of the dashboard shows what you did on GitHub, day by day: the commits you pushed (to a repository, or to a pull request of yours or of someone else), the pull requests you opened, merged or closed, your reviews and comments, your issues and releases, and the reviews others asked of you. Each day starts with its numbers ("5 commits · 2 reviews · 7 comments"), then lists what happened by pull request, with links to GitHub.

GitHub only tells of the last 30 days, so TreeHub reads it along with the review queue and keeps it on the server, for a year. It starts with those 30 days. A push counts your own commits: merging the main branch into yours, or bringing a fork up to date, doesn't count the commits of others. Of a comment, only where and when is kept, not its text. Pause or clear the activity in the tab.

### Goals

The Goals tab of the dashboard is for a plan over a stretch of time, in phases, like your first 90 days in a team: how many pull requests to get merged and to review in each phase, and what to get done by then. TreeHub counts your merged pull requests and the pull requests of others that you reviewed, in the repositories you choose, and shows whether you are on pace: the numbers of the phase under way, a chart of the whole plan against its goal, and each phase with its numbers.

What to get done is a list that you write in the tab itself, as it shows: a line with a checkbox for each thing, which Tab puts under the one above, and links by their text. Paste an address to link to it, or a list from a document to take it over with its links. Lines can also be bullets or headings, and text bold or code: the buttons above the list do it, and so does Markdown as you type it (`- `, `# `, `[ ] `, `**bold**`, `` `code` ``). A link written as `[text](address "title")` shows its title when the pointer is on it. Click a checkbox to tick a line off. To move a line with what is under it, drag it by the handle that shows left of it: a line shows where it goes, and moving the pointer to the side puts it under the item above, or out of it. The keys do it too (Alt+Shift+↑ or ↓, or the buttons above the list). There is nothing to save: what you write is kept as you write it, also while the server can't be reached, until it is back.

A link to a pull request or an issue on GitHub shows its title and state, and an icon that turns while TreeHub reads it. So does a link to an issue in Apache's Jira (issues.apache.org), with its status there, once you allow TreeHub to read it: the tab asks you. After the status come the pull requests that Jira links the issue to, each with its number and state ("#11653 Merged"): click one to open it. With the pointer on the link, a card shows what more is known of the issue: its status, who it is assigned to, and its pull requests. If the issue has subtasks, those that aren't resolved are put under the item, in Jira's order, once: move them, or take away those you don't want. "Subtasks", above the list, chooses which of them are under the item, resolved ones too: tick them and save. The server keeps the issues, and TreeHub only asks Jira for those that changed since.

A link to an issue of your team's Jira Cloud site (`your-team.atlassian.net/browse/KEY-1`) works the same, without subtasks. That Jira isn't public, so TreeHub reads it as you: allow it in the tab, and be signed in to the site in the same browser. It finds the pull requests among the links of the issue and in its development panel.

"Share" shows your plan to the people you name by their GitHub handles: in their own Goals tab they see it with your numbers, and write its lists with you. The lists are one document that everyone writes at once (a CRDT, [Yjs](https://github.com/yjs/yjs)): what two people change at the same moment is merged, the same for both. While others have the plan open, you see who they are and which browser each is in (like "Chrome 143 on macOS": you may have the plan open in several yourself), their caret, what they select and where their pointer is in the lists, each in a color. Only you change the plan itself, and who it is shared with.

A pull request counts once as reviewed: on the day of your first review during the plan. TreeHub reads all this on GitHub along with the review queue, and keeps the plan and how far you are on the server.

### Sprints

The Sprints tab of the dashboard is for sprint plans: what to get done over the next sprints, written as one list. A heading is a sprint, and says its days:

```markdown
# S1 — January 13–27, 2027

- [ ] [HDDS-1234. Read faster](https://issues.apache.org/jira/browse/HDDS-1234) · [TEAM-12](https://your-team.atlassian.net/browse/TEAM-12)
  - [ ] Link the merged pull request, and its test
  - **Note** — a bullet under an item, not something to tick
- [x] Write the design
```

Paste a plan like this one, as Markdown or copied from a document, or write it in the tab: it is the same editor as the lists of the goals, live and shared in the same way. Above the plan, each sprint has a card: its days, whether it is under way ("Now · 5 days left"), and how many of its items are ticked. A click on the card goes to the sprint. Print the page, or save it as a PDF, to pass the plan on: it comes without the buttons and the tools.

Each linked issue shows its status, and the pull requests that Jira links it to, so a plan that pairs an upstream issue with your team's ticket shows at a glance which pull requests are open and which are merged. Make as many plans as you need, and share each with the people you name.

### Dashboard

The extension's own page (toolbar icon, or the home icon in the sidebar) lists your review queue, with filters by status, your bookmarks, your activity, your goals and your history, and searches your notes. If you get signed out without asking (e.g. the sign-in expired), the sidebar says so and the toolbar icon shows an orange "!".

<img src="docs/screenshots/signed-out.png" width="760" alt="The sidebar saying that TreeHub signed you out, with Sign in again">

Bookmarks, the review queue, the activity, the goals and the history need you to sign in with GitHub (dashboard, or the sidebar settings). A sign-in lasts 30 days and is renewed while you use TreeHub, once half of it has passed. They are kept by the TreeHub server ([`server/`](server)), so they follow you across browsers.

## Access token

TreeHub uses the GitHub API. Without a token it works on public repositories, within GitHub's limit of 60 API requests per hour. Signing in with GitHub gives TreeHub a token (with the `repo` scope). You can instead enter a [personal access token](https://github.com/settings/tokens/new?scopes=repo&description=TreeHub%20browser%20extension) in TreeHub's settings (gear icon); it is used in place of the one from signing in. A token lets TreeHub:

- browse private repositories and raise the API limit,
- see viewed and resolved states everywhere, and use the "…you" pull request filters,
- add review comments from the "View full" dialog.

Use a classic token with the `repo` scope (or `public_repo` for public repositories only), or a fine-grained token with read access to contents and metadata, and read and write access to pull requests. The token is stored only in your browser and sent only to GitHub.

Some organizations (`apache`, for one) let only the OAuth apps they approved write to their repositories. Signed in to TreeHub, you can then browse their public repositories, but GitHub refuses your comments. Personal access tokens aren't concerned: when GitHub refuses a comment, the "View full" dialog asks for one, comments with it, and keeps it in the settings once GitHub accepts it.

## Hotkeys

Pin or unpin the sidebar with <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>s</kbd> (macOS) or <kbd>Ctrl</kbd>+<kbd>⇧</kbd>+<kbd>s</kbd>. Change them in the settings; separate several hotkeys with a comma. Supported modifiers: `⇧`, `shift`, `option`, `⌥`, `alt`, `ctrl`, `control`, `command` and `⌘`. Supported special keys: `backspace`, `tab`, `clear`, `enter`, `return`, `esc`, `escape`, `space`, `up`, `down`, `left`, `right`, `home`, `end`, `pageup`, `pagedown`, `del`, `delete` and `f1` through `f19`.

## Privacy

Without signing in, TreeHub talks only to GitHub and collects nothing. When you sign in, the TreeHub server keeps your GitHub handle and profile, your bookmarks, your queued pull requests, when you last opened them and when you finished reviewing them, your notes on them, and what the dashboard shows of them from GitHub (titles, statuses, details of the repositories), private ones included; your GitHub token stays in your browser (the server only passes it on when you sign in, and when it renews a token that GitHub made expire), which reads GitHub and computes the statuses. See the [privacy policy](PRIVACY.md).

## Development

Requires Node.js 18+.

```bash
npm install
npm run build     # builds the extension into build/chrome
npm start         # rebuilds on changes
npm test          # unit tests
npm run typecheck
npm run lint
```

Then load `build/chrome` as an unpacked extension (`chrome://extensions` → Developer mode → Load unpacked). `npm run dist` zips it into `dist/chrome.zip`, the Chrome Web Store package. TreeHub targets Chrome 116 and later, and github.com.

The code tree and review tools are a content script (`src/`, jQuery). The dashboard and the background service worker (`app/`) use Vue, TypeScript and Vite; the API types are generated from `server/proto`. The backend is a Go Cloudflare Worker with D1 ([`server/README.md`](server/README.md)). To use a local backend, run it with `DEV_AUTH=true` and build the extension against it:

```bash
VITE_TREEHUB_API=http://localhost:8787 VITE_TREEHUB_DEV_LOGIN=true npm run build
```

The backend only signs in the extension IDs listed in its `ALLOWED_EXTENSION_IDS`; an unpacked build has an ID derived from its folder, shown on `chrome://extensions`.

## Releasing

Publishing a [GitHub release](https://github.com/peterxcli/treehub/releases/new) with a tag like `v1.2.3` builds TreeHub with that version, attaches the package to the release and submits it to the Chrome Web Store ([workflow](.github/workflows/publish.yml)). It also deploys the backend of that tag to Cloudflare, after applying its new database migrations. Pre-releases are skipped. The version must be higher than the one in the store.

The workflow needs, in the repository settings:

- secret `CWS_SERVICE_ACCOUNT`: JSON key of a Google Cloud service account, with the Chrome Web Store API enabled in its project and its email added in the Account section of the [Developer Dashboard](https://chrome.google.com/webstore/devconsole) ([guide](https://developer.chrome.com/docs/webstore/service-accounts)),
- variables `CWS_PUBLISHER_ID` and `CWS_EXTENSION_ID`,
- secret `CLOUDFLARE_API_TOKEN`: a Cloudflare API token that can edit the Workers scripts and the D1 databases of the account (the "Edit Cloudflare Workers" template, plus D1: Edit),
- variable `CLOUDFLARE_ACCOUNT_ID`: the ID of the Cloudflare account of the Worker.

Check the setup without publishing anything by running the workflow manually (Actions → Publish → Run workflow). Tick "Deploy the server" there to deploy the backend of the chosen branch between releases. The Chrome Web Store setup can also be checked locally:

```bash
CWS_SERVICE_ACCOUNT_FILE=key.json CWS_PUBLISHER_ID=... CWS_EXTENSION_ID=... npm run publish:chrome -- --status
```

## License and credits

TreeHub is free software licensed under the [GNU Affero General Public License v3.0](LICENSE).

It is a modified version of the open-source edition of [Octotree](https://github.com/ovity/octotree) by Buu Nguyen and the Octotree team. Changes by peterxcli since 2026-09-29: pull request review features, sidebar docking, Manifest V3, a new build, and the TreeHub name and icon. TreeHub is not affiliated with or endorsed by Octotree or GitHub.

Bundled libraries: [jQuery](https://jquery.com), [jQuery UI](https://jqueryui.com), [jsTree](https://www.jstree.com), [keymaster](https://github.com/madrobby/keymaster), [file-icons](https://github.com/file-icons), [highlight.js](https://highlightjs.org), [Octicons](https://primer.style/octicons), [Vue](https://vuejs.org) and [Protobuf-ES](https://github.com/bufbuild/protobuf-es), under their own licenses.
