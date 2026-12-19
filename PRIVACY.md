# TreeHub privacy policy

Effective date: December 19, 2026

TreeHub is a browser extension that adds a code tree, pull request review tools, repository bookmarks, a pull request review queue, a history of the repositories and pull requests you open, a day-by-day view of your own activity, and goals you set for your pull requests and reviews to github.com. Bookmarks, the review queue, the history, the activity and the goals are optional and need you to sign in with GitHub; they are kept by the TreeHub server, a Cloudflare Worker operated by TreeHub's developer. TreeHub does not sell or share your data with any third party.

## Without signing in

- **GitHub access token (optional).** If you enter a personal access token in TreeHub's settings, it is stored in your browser's extension storage on your device. It is sent only to GitHub (`api.github.com`), to authenticate the requests TreeHub makes on your behalf.
- **Settings.** Your preferences (for example the sidebar width, docking side, hotkeys and pull request filter) are stored in your browser's extension storage on your device.
- **GitHub page content.** TreeHub reads the GitHub page you are viewing, inside your browser, to know which repository, branch, pull request or commit to show and which files you marked as viewed. It is not sent anywhere.
- **Requests to GitHub.** To show the code tree, pull request changes, review conversations, file contents and the list of pull requests, TreeHub requests them from GitHub, directly from your browser. Review comments you write in TreeHub are sent to GitHub only when you click a button to preview or add them. GitHub's handling of these requests is covered by the [GitHub General Privacy Statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement).

Nothing is sent to the TreeHub server until you sign in.

## When you sign in with GitHub

- **Signing in.** You authorize the TreeHub OAuth app on GitHub, which gives the TreeHub server a one-time code. The server exchanges it for a GitHub access token (with the `repo` scope), reads your public GitHub profile with it, and passes the token back to your browser. The server does not store or log the token.
- **Your GitHub token** is stored in your browser's extension storage and sent only to GitHub, like a personal access token. TreeHub uses it for the features above and to read the pull requests of your review queue and the repositories you bookmarked, to search GitHub for the pull requests involving you that changed, to tell which of those you finished reviewing need you again, to read your own activity, and to count the pull requests that your goals are about (see below). GitHub can make this token expire (after 8 hours) and give a refresh token with it, also stored in your browser: to renew the token, TreeHub sends the refresh token to the TreeHub server, which holds TreeHub's GitHub app secret and asks GitHub for a new token. As when you sign in, the server passes these tokens between GitHub and your browser without storing or logging them.
- **Your TreeHub session** is a signed token stored in your browser's extension storage and sent only to the TreeHub server. It expires after 30 days; while you use TreeHub, it is exchanged for a new one once half of that has passed, so that you stay signed in.
- **What the TreeHub server stores** (in a Cloudflare D1 database):
  - your GitHub handle, which identifies you, and your GitHub user ID, name and avatar URL, from your GitHub profile;
  - when you created your TreeHub account and when you last signed in;
  - your bookmarks: the names of the repositories you bookmarked, when, the note you wrote on each, if any, and the details of the repository that the dashboard shows: its description, main language, numbers of stars, open issues and open pull requests, when it was last pushed to, and whether it is private or archived;
  - your review queue: the repository, number and title of each pull request you added, the note you wrote on it, if any, when you added it, when you last opened it, and, if you marked your review as finished, when and the latest commit the pull request had then. Also what the dashboard shows of the pull request: its author, whether it is open, a draft, merged or closed, when it was last updated, its latest commit, and its statuses for you (see below). TreeHub records when you last opened a pull request when you open it on github.com, and only for queued pull requests;
  - when your review queue was last refreshed;
  - a search index of your bookmarks and queued pull requests (repository names, pull request titles and your notes), for searching them in the dashboard. It changes with them, and their entries are deleted with them;
  - your history: the repositories and pull requests you open on github.com while signed in (the repository name, the pull request number and title), when you first and last opened each, and how many times. An entry is deleted a set number of days after you last opened it: 30 by default, from 1 to 365 in the History tab of the dashboard, where you can also pause the recording, remove entries or clear the history;
  - your history settings: how many days entries are kept, and whether the recording is paused;
  - your activity: what you did on GitHub, as GitHub lists it for your account (the last 30 days at first, then what follows), and the reviews others asked of you. For each: what it was (a push, a new branch or tag, a pull request you opened, merged or closed, a review and how many comments came with it, a comment, an issue, a release, a review request), when, the repository, the number and title of the pull request or issue, a link to it on GitHub, and, depending on what it was, the branch, the first line of the message and the ID of your commits, the outcome of your review, the name of the tag or release, or the GitHub handle of the person who asked for your review. This includes private repositories. Each entry is deleted after a year. In the Activity tab of the dashboard you can pause it (nothing is read or stored meanwhile, also not later) or clear it. Your browser remembers which of these it read already (GitHub's IDs of them), in its extension storage, not to read them again;
  - until when your activity was read, when you last cleared or resumed it, and whether it is paused;
  - your goals, if you set any in the Goals tab of the dashboard: the plan as you wrote it (its name, its days, the repositories that count, and how many pull requests to get merged and to review), the lists of what to get done, with what you ticked off (as a document made of each change that was written to them, by you or by those you share the plan with), and how far you are with it, read on GitHub by your browser: the repository, number and title of each pull request of yours that was merged during the plan, and of each pull request of others that you reviewed during the plan, with when, and the title and state (open, draft, merged or closed) of the pull requests and issues on GitHub that your lists link to. This includes private repositories. If you let TreeHub read Apache's Jira (see below), also the title, status and resolution of the issues there that your lists link to, and of their subtasks, and until when they were read. Also when this was last read, and the GitHub handles of the people you share the plan with. All of it is deleted when you delete your goals.
- **Sharing your goals (optional).** Your goals are yours alone unless you share them: "Share", in the Goals tab, takes the GitHub handles of the people to share them with. Once they are signed in to TreeHub, they can read all of the above about your goals (the plan, its lists, your merged and reviewed pull requests during it, private repositories included, and what GitHub and Jira say of the links), and write the lists, until you take their handle away. While the Goals tab is open, your browser stays connected to the TreeHub server, which passes each change of the lists on to the others who have the same plan open, yours or one shared with you, along with your GitHub handle and where you are in the lists: your caret, what you selected, and where your pointer is over them. Where you are is passed on as it happens and not stored.
- **Statuses** of queued pull requests (review requests, new commits, replies, mentions, checks and so on) are computed in your browser from GitHub's data, then stored by the TreeHub server, so that all your browsers show the same: the kind of each status and its date, and for replies to your comments, the GitHub handles of the people who replied and a link to the latest reply. This includes pull requests and repositories that are private. The text of comments, the code and the descriptions of pull requests are not sent to the TreeHub server, for the activity either: of a comment, only that you made it, where and when.
- **Pull requests you comment on** join your review queue. On a pull request page, TreeHub notices that you typed in a comment box and posted it (it never reads what you type), then asks GitHub whether you commented on or reviewed the pull request since you opened it; if so, it adds the pull request to your queue. You can switch this off in TreeHub's settings.
- **Apache's Jira (optional).** If your lists link to issues in Apache's Jira (`issues.apache.org`), the Goals tab offers to show their titles and statuses. Only if you allow it there, and confirm it to your browser, your browser asks Apache's Jira for the title, status and resolution of those issues and of their subtasks, along with reading GitHub: for all of them the first time, then for those that changed. It asks as any visitor can: it sends the keys of the issues (like `HDDS-1234`), and neither your sign-in nor your cookies there. How the Apache Software Foundation handles these requests is covered by its [privacy policy](https://privacy.apache.org/policies/privacy-policy-public.html). To withdraw this, remove the site from what TreeHub may read, in your browser's settings of the extension.
- **Hosting.** Cloudflare, which hosts the TreeHub server, processes its requests, including your IP address, and keeps request logs for a short time, as described in [Cloudflare's privacy policy](https://www.cloudflare.com/privacypolicy/).

## What TreeHub does not do

- It has no analytics, tracking, advertising or remotely hosted code.
- It does not sell or transfer your data to third parties, and does not use it for any purpose other than TreeHub's single purpose: adding a code tree, pull request review tools, bookmarks, a review queue, a history, your activity and your goals to GitHub.
- It does not use your data to determine creditworthiness or for lending purposes.

TreeHub's use of data complies with the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including the Limited Use requirements.

## Removing your data

- **Delete your account**: in the TreeHub dashboard, open the account menu and choose "Delete account". This deletes your account, bookmarks, review queue (with your notes), history, activity and goals from the TreeHub server and signs you out.
- **History**: in the History tab of the dashboard, remove entries, clear the whole history, pause the recording, or choose how many days entries are kept.
- **Activity**: in the Activity tab of the dashboard, clear it, which deletes all of it from the TreeHub server for good, or pause it.
- **Goals**: in the Goals tab of the dashboard, choose "Edit", then "Delete", which deletes the plan, its lists, who it is shared with and how far you are with it from the TreeHub server. To stop sharing it only, choose "Share" and take the handles away.
- **Sign out** (dashboard or sidebar settings) deletes your GitHub token and session from your browser. "Sign out everywhere" also ends your sessions in your other browsers.
- **Revoke the GitHub authorization** of TreeHub in your [GitHub settings](https://github.com/settings/applications).
- Clear the token field in TreeHub's settings to delete a personal access token. Uninstalling TreeHub deletes everything it stored in your browser.

## Changes to this policy

If TreeHub's handling of data changes, this policy will be updated before the change is released, and the change will be announced in the release notes of the extension.

## Contact

Questions and requests: [open an issue](https://github.com/peterxcli/treehub/issues).
