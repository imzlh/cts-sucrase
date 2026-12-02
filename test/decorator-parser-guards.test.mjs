import assert from "node:assert/strict";
import test from "node:test";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";
import {runInNewContext} from "node:vm";

const {outputFiles} = await build({
  entryPoints: [fileURLToPath(new URL("../src/cno.ts", import.meta.url))],
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "es2022",
  write: false,
  define: {"import.meta.use": "__sucraseUse"},
  banner: {js: "const __sucraseUse = () => ({});"},
});
const bundledModule = {exports: {}};
runInNewContext(outputFiles[0].text, {
  module: bundledModule,
  exports: bundledModule.exports,
}, {filename: "sucrase-decorator-parser-guards.cjs", timeout: 1000});
const {transformCnoCode} = bundledModule.exports;

function transform(source) {
  return transformCnoCode(source, "decorator-parser-guards.ts", true, false, "h", "Fragment");
}

function transformJavaScript(source) {
  return transformCnoCode(source, "decorator-parser-guards.js", false, false, "h", "Fragment");
}

test("invalid decorator atoms and bare type arguments fail during transformation", () => {
  for (const source of [
    "class Example { @foo @bar; }",
    "@foo<Bar> class Example {}",
    "class Example { @foo<Bar> method() {} }",
    "@await foo class Example {}",
    "class Example { @await foo method() {} }",
    "@super class Example {}",
    "class Example { @super method() {} }",
  ]) {
    assert.throws(() => transform(source), /Error transforming/, source);
  }
});

test("decorator without a class element reports a transform diagnostic", () => {
  assert.throws(
    () => transform("class Example { @foo; }"),
    /Error transforming decorator-parser-guards\.ts: Decorators must precede a class element/,
  );
});

test("decorated static blocks and default-export functions are rejected", () => {
  assert.throws(
    () => transform("class Example { @dec static {} }"),
    /Standard decorators cannot decorate a static block/,
  );
  for (const source of [
    "@dec export default function example() {}",
    "@dec export default async function example() {}",
    "export default @dec function example() {}",
  ]) {
    assert.throws(() => transform(source), /Error transforming decorator-parser-guards\.ts/);
  }
  for (const source of [
    "@dec export default function example() {}",
    "export default @dec function example() {}",
  ]) {
    assert.throws(() => transformJavaScript(source), /Error transforming decorator-parser-guards\.js/);
  }
});

test("valid generic calls and await/yield decorator names remain transformable", () => {
  assert.match(transform("@foo<Bar>() class Example {}"), /_classDecorators=\[foo\(\)\]/);
  assert.match(transform("@foo! class Example {}"), /_classDecorators=\[foo\]/);
  assert.match(transform("@foo!.bar class Example {}"), /_classDecorators=\[\(_receiver=>\(\{decorator:_receiver\.bar,receiver:_receiver\}\)\)\(foo\)\]/);
  assert.match(transform("@foo!() class Example {}"), /_classDecorators=\[foo\(\)\]/);
  assert.match(transform("@foo!<Bar>() class Example {}"), /_classDecorators=\[foo\(\)\]/);
  assert.match(transform("class Example { @foo! method() {} }"), /_captureDecoratorElement\(\[foo\]/);
  assert.match(transform("@await class Example {}"), /_classDecorators=\[await\]/);
  assert.match(transform("@yield class Example {}"), /_classDecorators=\[yield\]/);
});

test("generic tagged-template decorators erase type arguments and retain tag syntax", () => {
  const classDecorator = transform("@tag<T>`class` class Example {}");
  const memberDecorator = transform("class Example { @tag<T>`member` method() {} }");

  assert.match(classDecorator, /_classDecorators=\[tag`class`\]/);
  assert.match(memberDecorator, /_captureDecoratorElement\(\[tag`member`\]/);
  assert.doesNotMatch(classDecorator, /<T>/);
  assert.doesNotMatch(memberDecorator, /<T>/);
});

test("rejects tagged templates directly attached to optional-chain decorators", () => {
  for (const expression of [
    "owner?.tag`x`",
    "owner?.[key]`x`",
    "factory?.()`x`",
    "factory<T>?.[key]`x`",
    "factory?.<T>()`x`",
  ]) {
    for (const source of [
      `@${expression} class Subject {}`,
      `class Subject { @${expression} method() {} }`,
    ]) {
      assert.throws(() => transform(source), /Invalid tagged template on optional chain/, source);
    }
  }
});

test("preserves fully grouped tagged decorators after optional chains", () => {
  const sources = [
    "((owner?.tag)`x`)",
    "((owner?.[key])`x`)",
    "((factory?.())`x`)",
    "((factory?.<T>())`x`)",
  ].flatMap(expression => [
    `const owner = {tag() {return value => value;}}; const key = "tag"; @${expression} class Subject {}`,
    `const owner = {tag() {return value => value;}}; const key = "tag"; @${expression} class Subject { @identity method() {} } function identity(value) {return value;}`,
  ]);

  for (const source of sources) {
    assert.doesNotThrow(() => transform(source), source);
  }
});

test("angle-bracket assertions and email-like comments transform without decorator lowering", () => {
  const output = transform("export const value = <number>1; // contact a@b\n");

  assert.match(output, /value\s*=\s*1/);
  assert.doesNotMatch(output, /<number>/);
  assert.doesNotMatch(output, /_classDecorators|_captureDecoratorElement/);
});
