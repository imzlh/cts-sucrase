import assert from "node:assert/strict";
import test from "node:test";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";

const {outputFiles} = await build({
  stdin: {
    contents: `export {parse} from "./parser/index";
      export {getDecoratorClassNamePlan} from "./util/decoratorClassName";`,
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)),
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const {parse, getDecoratorClassNamePlan} = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);

function plan(source) {
  const file = parse(source, false, true, false);
  return getDecoratorClassNamePlan(source, file.tokens, file.decoratedClasses[0]);
}

function name(source) {
  const result = plan(source);
  assert.equal(result.kind, "static");
  return Function("String", `return ${result.nameCode}`)(() => {throw new Error("shadowed String");});
}

test("preserves lexical and inferred class names through escapes, defaults, and wrappers", () => {
  for (const [source, expected] of [
    [String.raw`@d class Subj\u0065ct {}`, "Subject"],
    [String.raw`const \u{10400} = (@d class {} as any);`, "\u{10400}"],
    ["const Outer = @d class Inner {};", "Inner"],
    ["function read(Subject = @d class {}) {}", "Subject"],
    ["const {source:Subject = @d class {}} = input;", "Subject"],
    ["Subject ??= @d class {};", "Subject"],
    ["export default (@d class {} as any);", "default"],
    ["export default (0, @d class {});", ""],
    ["const Subject = true ? @d class {} : null;", ""],
    ["holder.Subject = @d class {};", ""],
    ["const object = {__proto__: @d class {}};", ""],
  ]) assert.equal(name(source), expected, source);
});

test("static literal property names match native NamedEvaluation without calling shadowed globals", () => {
  for (const key of [
    "ordinary", String.raw`\u0061`, '"line\\nname"', String.raw`'\x61\u{1f600}'`,
    String.raw`'\U005f_proto__'`, String.raw`'__pr\oto__'`, "1e21", "1e-7", "0x1fffffffffffff",
    "100_000", "123456789012345678901234567890n", "0x123_456n",
  ]) {
    const source = `const object = {${key}: @d class {}};`;
    const expected = Function(`${source.replace("@d ", "")} return Object.values(object)[0]?.name ?? "";`)();
    assert.equal(name(source), expected, key);
  }
  assert.equal(name(String.raw`class Outer {#\u0061 = @d class {};}`), "#a");
});

test("computed name plans preserve the complete expression and distinguish class lifetime", () => {
  for (const [source, expectedExpression, isClassField] of [
    ["const object = {[await key(first, second)]: @d class {}};", "await key(first, second)", false],
    ["class Outer {[key(first, second)] = @d class {};}", "key(first, second)", true],
    ["class Outer {static [key] = @d class {};}", "key", true],
  ]) {
    const file = parse(source, false, true, false);
    const result = getDecoratorClassNamePlan(source, file.tokens, file.decoratedClasses[0]);
    assert.equal(result.kind, "computed");
    assert.equal(result.isClassField, isClassField);
    assert.equal(source.slice(file.tokens[result.startToken].start, file.tokens[result.endToken - 1].end), expectedExpression);
  }
});
