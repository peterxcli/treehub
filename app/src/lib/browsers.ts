// Which browser a user agent names, and on what system: what tells the browsers apart that have the lists of a plan
// open, when one user has it open in several.

// The more particular first: Edge, Opera and Vivaldi say that they are Chrome too, and Chrome that it is Safari
const BROWSERS: Array<[RegExp, string]> = [
  [/\bEdg(?:e|A|iOS)?\/(\d+)/, 'Edge'],
  [/\bOPR\/(\d+)/, 'Opera'],
  [/\bVivaldi\/(\d+)/, 'Vivaldi'],
  [/\b(?:Firefox|FxiOS)\/(\d+)/, 'Firefox'],
  // ... also without a window, as "HeadlessChrome"
  [/(?:Chrome|CriOS)\/(\d+)/, 'Chrome'],
  [/\bVersion\/(\d+)\S* (?:Mobile\/\S+ )?Safari\//, 'Safari']
];
// ... as for the systems: Android says that it is Linux, and an iPhone that it is like a Mac
const SYSTEMS: Array<[RegExp, string]> = [
  [/Android/, 'Android'],
  [/iPhone|iPad|iPod/, 'iOS'],
  [/CrOS/, 'ChromeOS'],
  [/Windows/, 'Windows'],
  [/Macintosh|Mac OS X/, 'macOS'],
  [/Linux|X11/, 'Linux']
];

/** A browser by its user agent, like "Chrome 143 on macOS": what is known of it, which may be nothing. */
export function browserOf(agent: string): string {
  const found = BROWSERS.flatMap(([pattern, name]) => {
    const version = pattern.exec(agent);
    return version ? [`${name} ${version[1]}`] : [];
  });
  const system = SYSTEMS.find(([pattern]) => pattern.test(agent));
  return [found[0], system && system[1]].filter(Boolean).join(' on ');
}
