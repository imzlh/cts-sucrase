import assert from "node:assert/strict";
import test from "node:test";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";

const {outputFiles} = await build({
  entryPoints: [fileURLToPath(new URL("../src/parser/index.ts", import.meta.url))],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const {parse} = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`,
);

function contextsFor(source) {
  const file = parse(source, false, true, false);
  return file.decoratedClasses.map(({nameContext}) => {
    if (nameContext === null) return null;
    if (nameContext.kind === "default") return "default";
    if (nameContext.kind === "identifier") {
      const token = file.tokens[nameContext.token];
      return source.slice(token.start, token.end);
    }
    return {
      key: source.slice(
        file.tokens[nameContext.startToken].start,
        file.tokens[nameContext.endToken - 1].end,
      ),
      isClassField: nameContext.isClassField,
    };
  });
}

test("object prototype setters preserve the anonymous name established by the native oracle", () => {
  for (const key of [
    "__proto__",
    '"__proto__"',
    String.raw`"\u005f_proto__"`,
    String.raw`"__pro\x74o__"`,
    String.raw`"__pr\oto__"`,
    String.raw`"__proto_\u{5f}"`,
  ]) {
    const source = `const object = {${key}: @d class {}};`;
    assert.equal(Function(`${source.replace("@d ", "")} return Object.getPrototypeOf(object).name;`)(), "", key);
    assert.deepEqual(contextsFor(source), [null], source);
  }
});

test("computed object and class proto keys retain normal property name contexts", () => {
  const source = `const object = {["__proto__"]: @d class {}};
    class Outer { __proto__ = @d class {}; static ["__proto__"] = @d class {}; }`;
  assert.deepEqual(Function(`${source.replaceAll("@d ", "")}
    return [object.__proto__.name, new Outer().__proto__.name, Outer.__proto__.name];`)(),
  ["__proto__", "__proto__", "__proto__"]);
  assert.deepEqual(contextsFor(source), [
    {key: '["__proto__"]', isClassField: false},
    {key: "__proto__", isClassField: true},
    {key: '["__proto__"]', isClassField: true},
  ]);
});

test("nested assignments name only the anonymous class directly on their right side", () => {
  const source = `let Inner;
    const Outer = (Inner ||= @d class { static child = @d class {}; });
    const {item: {Nested = @d class {}} = {}} = {};
    function read({item: {Parameter = @d class {}} = {}} = {}) { return Parameter.name; }`;
  assert.deepEqual(Function(`${source.replaceAll("@d ", "")}
    return [Outer.name, Inner.name, Outer.child.name, Nested.name, read()];`)(),
  ["Inner", "Inner", "child", "Nested", "Parameter"]);
  assert.deepEqual(contextsFor(source), [
    "Inner", {key: "child", isClassField: true}, "Nested", "Parameter",
  ]);
});

test("value operators and parenthesized assignment targets match the anonymous native oracle", () => {
  for (const [assignment, read] of [
    ["(Subject) = @d class {};", "Subject"],
    ["(Subject) ||= @d class {};", "Subject"],
    ["Subject = (0, @d class {});", "Subject"],
    ["Subject = true ? @d class {} : null;", "Subject"],
    ["holder.value = @d class {};", "holder.value"],
    ["({value:holder.value = @d class {}} = {});", "holder.value"],
  ]) {
    const source = `let Subject; const holder = {}; ${assignment}`;
    assert.equal(Function(`${source.replace("@d ", "")} return ${read}.name;`)(), "", source);
    assert.deepEqual(contextsFor(source), [null], source);
  }
});
