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

test("rejects deleting private references before lowering can turn them into public properties", () => {
  for (const expression of [
    "delete receiver.#value",
    "delete (receiver.#value)",
    "delete ((receiver.#value))",
    "delete receiver?.#value",
    "delete (receiver?.#value)",
  ]) {
    const source = `@d class Subject {static #value; read(receiver) {${expression};}}`;
    assert.throws(() => Function(source.replace("@d ", "")), SyntaxError, expression);
    assert.throws(() => parse(source, false, true, false), SyntaxError, expression);
  }
});

test("rejects optional chain template tags before lowering can turn them into helper calls", () => {
  for (const expression of [
    "receiver?.#value`text`",
    "receiver?.tag`text`.#value",
    "receiver?.tag.member`text`.#value",
    "receiver?.tag().member`text`.#value",
  ]) {
    const source = `@d class Subject {static #value; read(receiver) {return ${expression};}}`;
    assert.throws(() => Function(source.replace("@d ", "")), SyntaxError, expression);
    assert.throws(() => parse(source, false, true, false), SyntaxError, expression);
  }
});

test("accepts deletion of private-derived public properties and explicitly grouped optional tags", () => {
  for (const expression of [
    "delete receiver.#value.member",
    "delete (receiver.#value).member",
    "delete receiver?.#value.member",
    "(receiver?.#value)`text`",
    "(receiver?.tag)`text`.#value",
  ]) {
    const source = `@d class Subject {static #value; read(receiver) {return ${expression};}}`;
    assert.doesNotThrow(() => Function(source.replace("@d ", "")), expression);
    assert.doesNotThrow(() => parse(source, false, true, false), expression);
  }
});
