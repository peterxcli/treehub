// Sprint plans: what to get done over some sprints, written as one list (lib/items.ts) whose headings are the
// sprints. Pure functions: which days a heading says its sprint goes over, and how far each heading is with what is
// under it.
import {isListed, type Issues, type Item, type LinksRead} from './goals.ts';

/** A sprint plan, as it is listed: what names it and its list, its title, and whose it is (their login on GitHub). */
export interface SprintPlanInfo {
  id: string;
  title: string;
  owner: string;
  createdAt: string;
}

/** A sprint plan with what the backend keeps for it: what GitHub and Jira say of what its list links to. */
export interface SprintPlan extends SprintPlanInfo, Issues {
  progress?: LinksRead;
  /** When the progress was read on GitHub */
  checkedAt?: string;
  /** Who its owner shares it with: their logins on GitHub, in lower case. Only told to the owner */
  sharedWith: string[];
}

/** The most sprint plans a user has (maxSprintPlans in server/internal/api/sprints.go). */
export const MAX_SPRINT_PLANS = 50;
export const MAX_SPRINT_TITLE = 100;

/** Whether a plan was read on GitHub no longer ago than that. */
export const isFreshSprint = (plan: SprintPlan, withinMs: number): boolean => !!plan.checkedAt && Date.now() - Date.parse(plan.checkedAt) < withinMs;

// ---------- Days ----------

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// "January 13", "Jan. 13th", with "2027" or ", 2027" after it; "2027-01-13"; and the day alone that ends a stretch
// in the same month, "27" or "27, 2027"
const NAMED = String.raw`(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?`;
const DATED = String.raw`(\d{4})-(\d{2})-(\d{2})`;
const LAST = String.raw`(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?`;
const DAYS = new RegExp(String.raw`\b(?:${DATED}|${NAMED})\s*(?:[-–—]|to|through|until)\s*(?:${DATED}|${NAMED}|${LAST})(?!\d)`, 'i');

/** A stretch of days, each YYYY-MM-DD: from the first to the last, which is of it. */
export interface Days {
  first: string;
  last: string;
  /** What the text says before and after them: "S7" of "S7 — January 13–27, 2027" */
  rest: string;
}

/** A day of a year, when there is such a day. */
function day(year: number, month: number, date: number): string | undefined {
  const time = Date.UTC(year, month, date);
  const made = new Date(time);
  return made.getUTCFullYear() === year && made.getUTCMonth() === month && made.getUTCDate() === date ? made.toISOString().slice(0, 10) : undefined;
}

/**
 * The days that a text says something goes over, like the heading of a sprint: "January 13–27, 2027", "December 30,
 * 2026 – January 13, 2027", "Jan 13 to Jan 27" or "2027-01-13 – 2027-01-27". A year that only one of the two days
 * has is that of the other too, or the one next to it when the stretch goes over New Year. Without any year, it is
 * the stretch nearest to `today` (YYYY-MM-DD).
 */
export function daysIn(text: string, today: string): Days | undefined {
  const found = DAYS.exec(text);
  if (!found) return undefined;
  const [, y1, m1, d1, name1, date1, year1, y2, m2, d2, name2, date2, year2, date3, year3] = found;
  const month = (name: string) => MONTHS.indexOf(name.toLowerCase());
  const from = y1 ? {year: Number(y1), month: Number(m1) - 1, date: Number(d1)} : {year: year1 ? Number(year1) : undefined, month: month(name1), date: Number(date1)};
  let to: {year?: number; month: number; date: number};
  if (y2) to = {year: Number(y2), month: Number(m2) - 1, date: Number(d2)};
  else if (name2) to = {year: year2 ? Number(year2) : undefined, month: month(name2), date: Number(date2)};
  else to = {year: year3 ? Number(year3) : undefined, month: from.month, date: Number(date3)};

  // The last day is after the first: over New Year, it is of the year after
  const wraps = to.month < from.month || (to.month === from.month && to.date < from.date) ? 1 : 0;
  // Without what sets the days apart: a dash, a colon, brackets
  const edge = String.raw`[\s\-–—:·|,()[\]]+`;
  const bare = (part: string) => part.replace(new RegExp(`^${edge}|${edge}$`, 'g'), '').replace(/\s+/g, ' ');
  const rest = [text.slice(0, found.index), text.slice(found.index + found[0].length)].map(bare).filter(Boolean).join(' · ');
  const between = (first: number): Days | undefined => {
    const [start, end] = [day(first, from.month, from.date), day(first + wraps, to.month, to.date)];
    return start && end ? {first: start, last: end, rest} : undefined;
  };
  if (from.year !== undefined && to.year !== undefined) {
    const [start, end] = [day(from.year, from.month, from.date), day(to.year, to.month, to.date)];
    return start && end && start <= end ? {first: start, last: end, rest} : undefined;
  }
  if (from.year !== undefined) return between(from.year);
  if (to.year !== undefined) return between(to.year - wraps);
  // How far from today each would be: none, when today is in it
  const now = Date.parse(today);
  const away = ({first, last}: Days) => Math.max(0, Date.parse(first) - now, now - Date.parse(last));
  const year = Number(today.slice(0, 4));
  return [year - 1, year, year + 1].flatMap((each) => between(each) || []).sort((a, b) => away(a) - away(b))[0];
}

// ---------- Sections ----------

/**
 * A heading of a plan with what is under it: the rows up to the next heading that is as large or larger. So a
 * smaller heading under it is of it too.
 */
export interface Section {
  /** Which row the heading is */
  row: number;
  title: string;
  /** How large the heading is: 1 for the largest */
  level: number;
  /** The days its sprint goes over, when the heading says */
  days?: Days;
  /** Where today is to these days; and how many days are left of them with today, or how many until they start */
  state?: 'now' | 'past' | 'later';
  left?: number;
  /** How many items with text are under it, and how many of them are ticked */
  total: number;
  done: number;
}

/** How many items with text there are in rows, and how many of them are ticked. */
export function countOf(rows: Item[]): {total: number; done: number} {
  const items = rows.filter((row) => row.done !== undefined && row.parts.some(({text}) => text.trim()));
  return {total: items.length, done: items.filter((row) => row.done).length};
}

/** The sections of a plan, in its order, as of `today` (YYYY-MM-DD). */
export function sectionsOf(rows: Item[], today: string): Section[] {
  const sections: Section[] = [];
  rows.forEach((row, index) => {
    if (isListed(row) || !row.kind) return;
    const level = Number(row.kind[1]);
    let end = index + 1;
    while (end < rows.length && !(rows[end].kind && !isListed(rows[end]) && Number(rows[end].kind![1]) <= level)) end++;
    const title = row.parts.map(({text}) => text).join('').trim();
    const days = daysIn(title, today);
    const section: Section = {row: index, title, level, ...countOf(rows.slice(index + 1, end))};
    if (days) {
      const until = (to: string) => Math.round((Date.parse(to) - Date.parse(today)) / DAY_MS);
      section.days = days;
      section.state = today < days.first ? 'later' : today > days.last ? 'past' : 'now';
      if (section.state !== 'past') section.left = section.state === 'now' ? until(days.last) + 1 : until(days.first);
    }
    sections.push(section);
  });
  return sections;
}
