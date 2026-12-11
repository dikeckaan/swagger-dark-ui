/* Swagger Dark UI — one-click fixes for validation issues.
   fixFor(issue, text) inspects an issue produced by js/validate.js (via its
   machine-readable `code`) and, when the repair is unambiguous, returns
   { label, apply() -> newText }. Fixes are plain text edits located through
   the same indentation walk the linter uses, so the rest of the document —
   comments included — is untouched. */
(function () {
  'use strict';

  function U() { return window.SduiSnippets.util; }
  // Exact only: a partial match is the nearest ANCESTOR's line, and editing
  // that line would hit the wrong node (see SduiValidate.locateExact).
  function locate(text, path) { return window.SduiValidate.locateExact(text, path); }

  function lineOps(text) {
    var lines = text.split('\n');
    return {
      lines: lines,
      done: function () { return lines.join('\n'); }
    };
  }

  /* The block owned by the key at `line`: [line+1, end). */
  function ownBlockEnd(lines, line) {
    return U().blockEnd(lines, line + 1, U().indentOf(lines[line]));
  }

  /* Effective indent of the mapping the located line's children live in. */
  function childIndentAt(lines, line) {
    return U().childIndent(lines, line, ownBlockEnd(lines, line));
  }

  /* Find `key` as a DIRECT child (at exactly `indent`) — never a nested
     occurrence inside a sub-block (a schema's own "required:", say). */
  function findInBlock(lines, key, start, end, indent) {
    var re = new RegExp('^(?:- +)?["\']?' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '["\']?\\s*:');
    for (var i = start; i < end; i++) {
      var line = lines[i];
      if (U().isBlank(line)) continue;
      var ind = U().indentOf(line);
      if (ind !== indent) continue;
      if (re.test(line.slice(ind))) return i;
    }
    return -1;
  }

  /* Insert `content` (template with 2-space indents) as a child of the
     mapping at `line`. Returns the new text. */
  function insertChild(text, line, content) {
    var lines = text.split('\n');
    var indent = childIndentAt(lines, line);
    var end = ownBlockEnd(lines, line);
    var at = U().appendAt(lines, line + 1, end);
    // "key: {}" needs the flow value cleared before block children fit.
    if (U().sectionValue(lines[line]) === 'emptyFlow') {
      lines[line] = U().stripEmptyFlow(lines[line]);
      indent = U().indentOf(lines[line]) + 2;
      at = line + 1;
    }
    var insert = U().reindent(content, indent);
    Array.prototype.splice.apply(lines, [at, 0].concat(insert));
    return lines.join('\n');
  }

  /* A fix that adds block children under the key at `line` — or none when
     that key holds a flow mapping ("info: {version: '1'}") or a scalar,
     where indented children would be a YAML error. */
  function childFix(text, line, label, content) {
    if (line === -1) return null;
    if (U().sectionValue(text.split('\n')[line]) === 'flow') return null;
    return { label: label, apply: function () { return insertChild(text, line, content); } };
  }

  function guessScheme(name) {
    if (/basic/i.test(name)) return name + ':\n  type: http\n  scheme: basic\n';
    if (/oauth/i.test(name)) {
      return name + ':\n  type: oauth2\n  flows:\n    clientCredentials:\n' +
        '      tokenUrl: https://auth.example.com/oauth/token\n      scopes:\n        read: Read access\n';
    }
    if (/key/i.test(name)) return name + ':\n  type: apiKey\n  in: header\n  name: X-API-Key\n';
    return name + ':\n  type: http\n  scheme: bearer\n  bearerFormat: JWT\n';
  }

  /* Swagger 2.0 has only basic / apiKey / oauth2 (with a single "flow");
     a bearer token is conventionally an apiKey in the Authorization header. */
  function guessScheme2(name) {
    if (/basic/i.test(name)) return name + ':\n  type: basic\n';
    if (/oauth/i.test(name)) {
      return name + ':\n  type: oauth2\n  flow: application\n' +
        '  tokenUrl: https://auth.example.com/oauth/token\n  scopes:\n    read: Read access\n';
    }
    if (/key/i.test(name)) return name + ':\n  type: apiKey\n  in: header\n  name: X-API-Key\n';
    return name + ':\n  type: apiKey\n  in: header\n  name: Authorization\n';
  }

  var FIXES = {
    'ignored-header': function (issue, text) {
      var line = locate(text, issue.path); // the parameter's "- name: …" line
      if (line === -1) return null;
      return {
        label: 'Remove this parameter',
        apply: function () {
          var lines = text.split('\n');
          var end = ownBlockEnd(lines, line);
          lines.splice(line, end - line);
          var newText = lines.join('\n');
          // If that was the only parameter, drop the now-empty "parameters:"
          // key too — a null value would trade the warning for an error.
          var listPath = issue.path.slice(0, -1);
          var listLine = locate(newText, listPath);
          if (listLine !== -1 && /parameters\s*:\s*$/.test(lines[listLine] || '')) {
            var listEnd = ownBlockEnd(lines, listLine);
            var hasChild = false;
            for (var i = listLine + 1; i < listEnd; i++) {
              if (!U().isBlank(lines[i])) { hasChild = true; break; }
            }
            if (!hasChild) {
              lines.splice(listLine, 1);
              newText = lines.join('\n');
            }
          }
          return newText;
        }
      };
    },

    'add-openapi': function (issue, text) {
      return {
        label: 'Add openapi: 3.0.3',
        apply: function () {
          var lines = text.split('\n');
          lines.unshift('openapi: 3.0.3');
          return lines.join('\n');
        }
      };
    },

    'bump-version': function (issue, text) {
      var to = issue.data && issue.data.to;
      if (!to || !/^3\.\d+\.\d+$/.test(to)) return null;
      var lines = text.split('\n');
      var line = U().findTopKey(lines, 'openapi');
      if (line === -1) return null;
      return {
        label: 'Switch to OpenAPI ' + to,
        apply: function () {
          var ops = lineOps(text);
          ops.lines[line] = ops.lines[line].replace(/:\s*.*$/, ': ' + to);
          return ops.done();
        }
      };
    },

    'quote-value': function (issue, text) {
      var line = locate(text, issue.path);
      if (line === -1) return null;
      return {
        label: 'Quote the value',
        apply: function () {
          var ops = lineOps(text);
          // A trailing " # comment" stays outside the quotes.
          ops.lines[line] = ops.lines[line].replace(/:\s*([^#'"\s].*?)(\s+#.*)?\s*$/, ": '$1'$2");
          return ops.done();
        }
      };
    },

    'missing-info': function (issue, text) {
      return {
        label: 'Add an info block',
        apply: function () {
          var lines = text.split('\n');
          var verLine = U().findTopKey(lines, 'openapi');
          var at = verLine === -1 ? 0 : verLine + 1;
          Array.prototype.splice.apply(lines, [at, 0].concat(['info:', '  title: My API', "  version: '1.0.0'"]));
          return lines.join('\n');
        }
      };
    },

    'missing-title': function (issue, text) {
      return childFix(text, locate(text, ['info']), 'Add a title', 'title: My API\n');
    },

    'missing-version': function (issue, text) {
      return childFix(text, locate(text, ['info']), 'Add a version', "version: '1.0.0'\n");
    },

    'security-undefined': function (issue, text) {
      var name = issue.data && issue.data.name;
      if (!name || !/^[\w.-]+$/.test(name)) return null;
      // Swagger 2.0 declares schemes under a root "securityDefinitions".
      var is2 = U().findTopKey(text.split('\n'), 'swagger') !== -1;
      return {
        label: 'Create scheme "' + name + '"',
        apply: function () {
          var lines = text.split('\n');
          var spot = U().ensureChain(lines, is2 ? ['securityDefinitions'] : ['components', 'securitySchemes']);
          if (spot.error) return text;
          (spot.edits || []).forEach(function (e) { lines[e.at] = e.text; });
          var insert = spot.header.concat(U().reindent(is2 ? guessScheme2(name) : guessScheme(name), spot.indent));
          Array.prototype.splice.apply(lines, [spot.at, 0].concat(insert));
          return lines.join('\n');
        }
      };
    },

    'missing-description': function (issue, text) {
      return childFix(text, locate(text, issue.path), 'Add a description', 'description: OK\n');
    },

    'path-param-required': function (issue, text) {
      var line = locate(text, issue.path);
      if (line === -1) return null;
      return {
        label: 'Set required: true',
        apply: function () {
          var lines = text.split('\n');
          // The located line is the parameter's first line ("- name: id").
          var itemIndent = U().indentOf(lines[line]);
          var end = U().blockEnd(lines, line + 1, itemIndent);
          // Keys of a "- name: x" item live two columns right of the dash
          // (and "required" on the dash line itself is matched via slice).
          var existing = findInBlock(lines, 'required', line, end, itemIndent + 2);
          if (existing === -1) existing = findInBlock(lines, 'required', line, line + 1, itemIndent);
          if (existing !== -1) {
            lines[existing] = lines[existing].replace(/:\s*.*$/, ': true');
          } else {
            lines.splice(line + 1, 0, U().pad(itemIndent + 2) + 'required: true');
          }
          return lines.join('\n');
        }
      };
    },

    'additional-prop': function (issue, text) {
      var key = issue.data && issue.data.key;
      var line = locate(text, issue.path);
      if (line === -1 || !key) return null;
      var lines0 = text.split('\n');
      var dash = (lines0[line].match(/^ *- +/) || [''])[0];
      if (dash) {
        // "- key: v" — the dash belongs to the list ITEM, not to this key:
        // drop the key (and its children, right of the key's column) and
        // move the item's next key up onto the dash line.
        var keyCol = dash.length;
        var kEnd = U().blockEnd(lines0, line + 1, keyCol);
        var next = kEnd;
        while (next < lines0.length && U().isBlank(lines0[next])) next++;
        if (next >= lines0.length || U().indentOf(lines0[next]) !== keyCol) return null; // the item's only key
        return {
          label: 'Remove "' + key + '"',
          apply: function () {
            var lines = text.split('\n');
            lines[next] = dash + lines[next].slice(keyCol);
            lines.splice(line, next - line);
            return lines.join('\n');
          }
        };
      }
      return {
        label: 'Remove "' + key + '"',
        apply: function () {
          var lines = text.split('\n');
          var end = ownBlockEnd(lines, line);
          lines.splice(line, end - line);
          return lines.join('\n');
        }
      };
    },

    'missing-responses': function (issue, text) {
      return childFix(text, locate(text, issue.path), 'Add responses', "responses:\n  '200':\n    description: OK\n");
    },

    'path-no-slash': function (issue, text) {
      var line = locate(text, issue.path);
      if (line === -1) return null;
      return {
        label: 'Add the leading slash',
        apply: function () {
          var ops = lineOps(text);
          ops.lines[line] = ops.lines[line].replace(/^(\s*["']?)/, '$1/');
          return ops.done();
        }
      };
    },

    'empty-media-type': function (issue, text) {
      return childFix(text, locate(text, issue.path), 'Add a schema', 'schema:\n  type: object\n');
    },

    'example-conflict': function (issue, text) {
      var line = locate(text, issue.path);
      if (line === -1) return null;
      return {
        label: 'Remove "example"',
        apply: function () {
          var lines = text.split('\n');
          var end = ownBlockEnd(lines, line);
          var ex = findInBlock(lines, 'example', line + 1, end, childIndentAt(lines, line));
          if (ex === -1) return text;
          lines.splice(ex, U().blockEnd(lines, ex + 1, U().indentOf(lines[ex])) - ex);
          return lines.join('\n');
        }
      };
    }
  };

  function fixFor(issue, text) {
    var make = issue.code && FIXES[issue.code];
    if (!make) return null;
    // The fixes splice YAML block-style lines; in a JSON document they would
    // leave stray commas/braces ("},") behind, so offer none there.
    var first = String(text).replace(/^[\s\uFEFF]+/, '').charAt(0);
    if (first === '{' || first === '[') return null;
    try { return make(issue, text); } catch (e) { return null; }
  }

  window.SduiQuickfix = { fixFor: fixFor };
})();
