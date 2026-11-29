import assert from "node:assert/strict";
import test from "node:test";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";

const {outputFiles} = await build({
  entryPoints: [fileURLToPath(new URL("../src/cno.ts", import.meta.url))],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "es2024",
  write: false,
  define: {"import.meta.use": "__sucraseUse"},
  banner: {js: "const __sucraseUse = () => ({});"},
});
const {transformCnoCode} = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);

test("decorated class expressions work as grouped new callees", () => {
  const source = `
    const decorated = (value: any) => value;
    const events: string[] = [];
    const instance = new (@decorated class Example {
      constructor() {
        events.push(new.target === Example ? "new-target" : "wrong-target");
      }
    });
    return {events, name: instance.constructor.name};
  `;
  const code = transformCnoCode(
    `const result = (() => {\n${source}\n})();`,
    "decorated-new-callee.ts",
    true,
    false,
    "React.createElement",
    "React.Fragment",
  );
  const result = new Function(`${code}\nreturn result;`)();
  assert.deepEqual(result, {events: ["new-target"], name: "Example"});
});
