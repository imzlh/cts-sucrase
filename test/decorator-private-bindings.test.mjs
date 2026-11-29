import assert from "node:assert/strict";
import test from "node:test";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";

const parserPath = fileURLToPath(new URL("../src/parser/index.ts", import.meta.url));
const bindingsPath = fileURLToPath(new URL("../src/util/decoratorPrivateBindings.ts", import.meta.url));
const modules = await Promise.all([parserPath, bindingsPath].map(async (entryPoint) => {
  const {outputFiles} = await build({
    entryPoints: [entryPoint],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "es2022",
    write: false,
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);
}));
const [{parse}, {getDecoratorStaticPrivateReferences}] = modules;

function referencesFor(source) {
  const file = parse(source, false, true, false);
  const [decoratedClass] = file.decoratedClasses;
  const references = getDecoratorStaticPrivateReferences(source, file.tokens, file.scopes, decoratedClass);
  return [...references].map(([tokenIndex, reference]) => ({
    ...reference,
    raw: source.slice(file.tokens[tokenIndex].start, file.tokens[tokenIndex].end),
    prefix: source.slice(Math.max(0, file.tokens[tokenIndex - 1].start - 10), file.tokens[tokenIndex].start),
  }));
}

test("tracks static private storage declarations, reads, writes, optional access, and brand checks", () => {
  const references = referencesFor(`@d class Outer {
    static #field = 1;
    static accessor #accessor = 2;
    #instance;
    static #method() {}
    static read(receiver) {
      receiver.#field += receiver?.#accessor;
      return [#field in receiver, receiver.#instance, receiver.#method(), receiver.field];
    }
  }`);

  assert.deepEqual(references.map(({name, isDeclaration}) => [name, isDeclaration]), [
    ["field", true],
    ["accessor", true],
    ["field", false],
    ["accessor", false],
    ["field", false],
  ]);
});

test("resolves private names by class body environment, including heritage and later shadow declarations", () => {
  const references = referencesFor(`@d class Outer {
    static #value = 1;
    static make(receiver) {
      class Shadow extends (receiver.#value, Base) {
        read(receiver) { return [receiver.#value, #value in receiver]; }
        #value;
        child = class { read(receiver) { return receiver.#value; } };
      }
      class Inherit {
        read(receiver) { return [receiver.#value, #value in receiver]; }
      }
      return receiver.#value;
    }
  }`);

  assert.deepEqual(references.map(({name, isDeclaration}) => [name, isDeclaration]), [
    ["value", true],
    ["value", false],
    ["value", false],
    ["value", false],
    ["value", false],
  ]);
  assert.match(references[1].prefix, /receiver\.#$/);
});

test("decodes private identifier escapes while ignoring public keys, comments, and type-only tokens", () => {
  const references = referencesFor(String.raw`@d class Outer {
    static #\u0078 = 1;
    static read(receiver: Outer) {
      // receiver.#x
      const text = "receiver.#x";
      class Shadow { #\u{78}; read(receiver) { return receiver.#x; } }
      return [receiver.#x, receiver.#\u{78}, #\u0078 in receiver, receiver.x];
    }
  }`);

  assert.deepEqual(references.map(({name, isDeclaration, raw}) => [name, isDeclaration, raw]), [
    ["x", true, String.raw`\u0078`],
    ["x", false, "x"],
    ["x", false, String.raw`\u{78}`],
    ["x", false, String.raw`\u0078`],
  ]);
});

test("returns no references when only instance private fields or private methods exist", () => {
  assert.deepEqual(referencesFor(`@d class Outer {
    #value = 1;
    static #method() {}
    read(receiver) { return [receiver.#value, receiver.#method()]; }
  }`), []);
});
