const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

async function renderBlock() {
  const states = [], effects = [], requests = [];
  let index = 0, mounted = false;
  const filename = path.join(__dirname, "../app/components/LastSeenBlock.tsx");
  const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const context = { exports: {}, console, setInterval() {}, clearInterval() {},
    async fetch(url) {
      requests.push(url);
      return { json: async () => ({ "10x": 3, "20x": 6, "50x": 10 }) };
    },
    require(id) {
      if (id === "react") return { ...React, default: React,
        useState(initial) {
          const slot = index++;
          if (!mounted) states[slot] = initial;
          return [states[slot], value => { states[slot] = value; }];
        },
        useEffect(effect) { if (!mounted) effects.push(effect); },
      };
      if (id === "../lib/apiBase") return { apiUrl: value => value };
      return require(id);
    },
  };
  vm.runInNewContext(code, context, { filename });
  renderToStaticMarkup(React.createElement(context.exports.default));
  mounted = true;
  const cleanups = effects.map(effect => effect());
  await new Promise(resolve => setImmediate(resolve));
  index = 0;
  const html = renderToStaticMarkup(React.createElement(context.exports.default));
  cleanups.forEach(cleanup => cleanup());
  assert.deepEqual(requests.sort(), ["/api/last-seen"]);
  return html;
}

test("last-seen retains the multiplier ages without duplicating the 2x rate", async () => {
  const html = await renderBlock();
  assert.ok(html.includes("≥ 10x</div>"));
  assert.ok(html.includes(">3</div>"));
  assert.ok(!html.includes("2x % (50)"));
});
