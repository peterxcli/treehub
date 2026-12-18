/**
 * The Protocol Buffers language for highlight.js, whose build in libs/ondemand doesn't have it. Colors what GitHub
 * does. Most keywords can also name fields ("string message = 1"), so each is matched where it has its meaning.
 * @param {!Object} hljs
 * @return {!Object} the definition, for hljs.registerLanguage
 */
function protobufLanguage(hljs) {
  // The name of a type, maybe with its package: "Type", "hadoop.hdds.UUID", ".foo.Bar"
  const TYPE = /\.?\b[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/;
  // The name of an option: "deprecated", "(my.opt).field"
  const OPTION = /(?:\([\w.]+\)|\b[A-Za-z_]\w*)(?:\.(?:\([\w.]+\)|\w+))*/;
  const values = [
    hljs.C_LINE_COMMENT_MODE,
    hljs.C_BLOCK_COMMENT_MODE,
    hljs.QUOTE_STRING_MODE,
    hljs.APOS_STRING_MODE,
    {scope: 'literal', match: /\b(?:true|false|inf|nan)\b(?!\s*[=:])/},
    {scope: 'number', match: /-?\b(?:0[xX][\da-fA-F]+|\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)\b/},
    // In the value of an option: {get: "/v1"}
    {scope: 'attr', match: /\b[A-Za-z_]\w*(?=\s*:)/}
  ];
  // After a field: [deprecated = true, (my.opt) = {a: [1, 2]}]
  const options = {
    begin: /\[/,
    end: /\]/,
    contains: [
      'self',
      ...values,
      {scope: 'attr', match: hljs.regex.concat(OPTION, /(?=\s*=)/)},
      // The value of an enum: [default = DISK]
      {scope: 'literal', match: /\b[A-Za-z_]\w*\b(?!\s*[=:.(])/}
    ]
  };

  return {
    name: 'Protocol Buffers',
    aliases: ['proto'],
    contains: [
      ...values,
      options,
      {scope: 'keyword', match: /\b(?:syntax|edition)(?=\s*=\s*["'])/},
      {match: [/\bimport/, /\s+/, /(?:public|weak|option)\b/], scope: {1: 'keyword', 3: 'keyword'}},
      {scope: 'keyword', match: /\bimport(?=\s*["'])/},
      {match: [/\bpackage/, /\s+/, TYPE], scope: {1: 'keyword', 3: 'string'}},
      {
        match: [/\boption/, /\s+/, OPTION, /\s*=\s*/, /(?:[A-Za-z_]\w*\b)?/],
        scope: {1: 'keyword', 3: 'attr', 5: 'literal'}
      },
      {match: [/\b(?:message|enum|service|extend)/, /\s+/, TYPE, /(?=\s*\{)/], scope: {1: 'keyword', 3: 'title.class'}},
      {match: [/\brpc/, /\s+/, /\w+/], scope: {1: 'keyword', 3: 'title.function'}},
      {match: [/\boneof/, /\s+/, /\w+/, /(?=\s*\{)/], scope: {1: 'keyword'}},
      // The request of a method, then its response
      {
        match: [/\(\s*/, /(?:stream\s+(?=[\w.]))?/, TYPE, /(?=\s*\)\s*(?:returns\b|[;{]|$))/],
        scope: {2: 'keyword', 3: 'title.class'}
      },
      {scope: 'keyword', match: /\breturns(?=\s*\()/},
      {scope: 'keyword', match: /\b(?:optional|required|repeated)(?=\s+[\w.])/},
      {
        match: [/\bmap/, /\s*<\s*/, TYPE, /\s*,\s*/, TYPE, /(?=\s*>)/],
        scope: {1: 'type', 3: 'type', 5: 'type'}
      },
      // A field
      {match: [TYPE, /\s+/, /\w+/, /(?=\s*=\s*\d)/], scope: {1: 'type'}},
      {match: [/\bto/, /\s+/, /(?:max|-?\d+)\b/], scope: {1: 'keyword', 3: 'number'}},
      {scope: 'keyword', match: /\b(?:reserved|extensions)(?=\s+[-\d"'A-Za-z_])/}
    ]
  };
}
