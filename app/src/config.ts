// Build-time settings. Override with VITE_* environment variables (see scripts/build.js), e.g.
// VITE_TREEHUB_API=http://localhost:8787 VITE_TREEHUB_DEV_LOGIN=true npm run build

// Vite replaces import.meta.env when building; it is undefined when unit tests run the code in Node
const env: Partial<ImportMetaEnv> = import.meta.env || {};

/** TreeHub backend (Cloudflare Worker). */
export const API_URL = (env.VITE_TREEHUB_API || 'https://treehub-api.peterxcli.workers.dev').replace(/\/+$/, '');

/** Offer the backend's dev sign-in (only works when the backend runs with DEV_AUTH=true). */
export const DEV_LOGIN = env.VITE_TREEHUB_DEV_LOGIN === 'true';

export const GITHUB_API = 'https://api.github.com';

/** Apache's Jira: a plan may link to its issues. As in the manifest (optional_host_permissions). */
export const APACHE_JIRA = 'https://issues.apache.org/jira';

/**
 * How long to wait between two automatic refreshes of the review queue: each time a random time in between, so that
 * the browsers of a user don't keep refreshing at the same moment.
 */
export const REFRESH_MINUTES = {min: 10, max: 20};

/** Automatic refreshes only ask GitHub when the last one, of any browser, is older than this. */
export const STALE_MS = 2 * 60 * 1000;
