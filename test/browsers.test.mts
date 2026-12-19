// Which browser a user agent names: what shows of the others who have the lists of a plan open.
import test from 'node:test';
import assert from 'node:assert/strict';
import {browserOf} from '../app/src/lib/browsers.ts';

const CHROME = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

test('a browser is named by its user agent, with its system', () => {
  assert.equal(browserOf(`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROME}`), 'Chrome 143 on macOS');
  assert.equal(browserOf(`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME}`), 'Chrome 143 on Windows');
  assert.equal(browserOf(`Mozilla/5.0 (X11; Linux x86_64) ${CHROME}`), 'Chrome 143 on Linux');
  assert.equal(browserOf(`Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${CHROME}`), 'Chrome 143 on ChromeOS');
  // Those that say they are Chrome too
  assert.equal(browserOf(`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Edg/142.0.0.0`), 'Edge 142 on Windows');
  assert.equal(browserOf(`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROME} OPR/120.0.0.0`), 'Opera 120 on macOS');
  assert.equal(browserOf(`Mozilla/5.0 (X11; Linux x86_64) ${CHROME} Vivaldi/7.5`), 'Vivaldi 7 on Linux');
  assert.equal(browserOf('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/143.0.0.0 Safari/537.36'), 'Chrome 143 on Linux');
  // Others
  assert.equal(browserOf('Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'), 'Firefox 140 on Linux');
  assert.equal(browserOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15'), 'Safari 18 on macOS');
  // A phone says that it is like something else
  assert.equal(browserOf('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'), 'Chrome 143 on Android');
  assert.equal(browserOf('Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'), 'Safari 18 on iOS');
});

test('what a user agent does not say is left out', () => {
  assert.equal(browserOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), 'macOS');
  assert.equal(browserOf('Chrome/143.0.0.0'), 'Chrome 143');
  assert.equal(browserOf('node'), '');
  assert.equal(browserOf(''), '');
});
