const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// The sources are plain browser scripts; evaluate them in a sandbox to reach what they define.
const context = vm.createContext({window: {}});
for (const file of ['libs/ondemand/highlight.js', 'src/util.highlight.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, {filename: file});
}
const {hljs} = context.window;
hljs.registerLanguage('protobuf', context.protobufLanguage);

/** Highlights Protocol Buffers, with the colored parts as <class:text>. */
function highlight(code) {
  const {value} = hljs.highlight(code, {language: 'proto', ignoreIllegals: true});
  return value
    .replace(/<span class="hljs-([^"]*)">/g, '\u0001$1:')
    .replace(/<\/span>/g, '\u0002')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\u0001/g, '‹')
    .replace(/\u0002/g, '›');
}

test('the types, fields and numbers of a message are colored', () => {
  assert.equal(highlight('message OMRequest {'), '‹keyword:message› ‹title class_:OMRequest› {');
  assert.equal(
    highlight('  required Type cmdType = 1; // Type of the command'),
    '  ‹keyword:required› ‹type:Type› cmdType = ‹number:1›; ‹comment:// Type of the command›'
  );
  assert.equal(
    highlight('optional hadoop.hdds.UUID uuid = 3;'),
    '‹keyword:optional› ‹type:hadoop.hdds.UUID› uuid = ‹number:3›;'
  );
  assert.equal(
    highlight('map<string, .foo.KeyInfo> keys = 5;'),
    '‹type:map›<‹type:string›, ‹type:.foo.KeyInfo›> keys = ‹number:5›;'
  );
});

test('the values of an enum are colored', () => {
  assert.equal(highlight('enum Type {'), '‹keyword:enum› ‹title class_:Type› {');
  assert.equal(highlight('  SetObjectRetention = 163;'), '  SetObjectRetention = ‹number:163›;');
  assert.equal(highlight('  UNKNOWN = -0x1;'), '  UNKNOWN = ‹number:-0x1›;');
});

test('fields named like a keyword are not colored as one', () => {
  for (const name of ['message', 'type', 'option', 'optional', 'service', 'package', 'map', 'to', 'returns']) {
    assert.equal(highlight(`string ${name} = 1;`), `‹type:string› ${name} = ‹number:1›;`);
  }
});

test('options are colored', () => {
  assert.equal(
    highlight('option java_package = "org.apache";'),
    '‹keyword:option› ‹attr:java_package› = ‹string:"org.apache"›;'
  );
  assert.equal(highlight('option optimize_for = SPEED;'), '‹keyword:option› ‹attr:optimize_for› = ‹literal:SPEED›;');
  assert.equal(
    highlight('optional Kind kind = 5 [default = DISK, (my.opt).a = true];'),
    '‹keyword:optional› ‹type:Kind› kind = ‹number:5› ' +
      '[‹attr:default› = ‹literal:DISK›, ‹attr:(my.opt).a› = ‹literal:true›];'
  );
});

test('the methods of a service are colored', () => {
  assert.equal(
    highlight('rpc submit(OMRequest) returns (stream hdds.OMResponse);'),
    '‹keyword:rpc› ‹title function_:submit›(‹title class_:OMRequest›) ' +
      '‹keyword:returns› (‹keyword:stream ›‹title class_:hdds.OMResponse›);'
  );
});

test('a comment over several lines is colored to its end', () => {
  assert.equal(
    highlight('/*\n * message Old {\n */\nsyntax = "proto3";'),
    '‹comment:/*\n * message Old {\n */›\n‹keyword:syntax› = ‹string:"proto3"›;'
  );
});
