import assert from "node:assert/strict";
import test from "node:test";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";

const {outputFiles} = await build({
  stdin: {
    contents: `export {parse} from "./parser/index";
      export {initParser, state} from "./parser/traverser/base";
      export {hasPrecedingLineBreak, hasFollowingLineBreak} from "./parser/traverser/util";`,
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)),
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const parser = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`,
);

for (const [label, lineBreak] of [
  ["LF", "\n"],
  ["CR", "\r"],
  ["CRLF", "\r\n"],
  ["line separator", "\u2028"],
  ["paragraph separator", "\u2029"],
]) {
  test(`${label} preserves restricted line breaks through comments`, () => {
    for (const gap of [lineBreak, `/*${lineBreak}*/`]) {
      const source = `function read() { return${gap}value; }`;
      const file = parser.parse(source, false, false, false);
      assert.equal(file.expressionOwners.some(owner => owner.kind === "return"), false, source);
      assert.throws(
        () => parser.parse(`const read = async${gap}() => value;`, false, false, false),
        SyntaxError,
      );
      parser.initParser(`first${gap}second`, false, false, false);
      parser.state.tokens.push({end: 5});
      parser.state.start = 5 + gap.length;
      parser.state.end = 5;
      parser.state.pos = 5;
      assert.equal(parser.hasPrecedingLineBreak(), true);
      assert.equal(parser.hasFollowingLineBreak(), true);
    }
    const source = `value.x${lineBreak}++other;`;
    const file = parser.parse(source, false, false, false);
    assert.equal(file.expressionOwners.filter(owner => owner.kind === "expression-statement").length, 2);
  });
}

test("line break checks ignore separators outside the token gap", () => {
  const source = 'function read() { return /* gap */ "line\u2028separator"; }\n';
  const file = parser.parse(source, false, false, false);
  const owner = file.expressionOwners.find(candidate => candidate.kind === "return");
  assert.ok(owner);
  assert.equal(source.slice(file.tokens[owner.startToken].start, file.tokens[owner.endToken - 1].end),
    '"line\u2028separator"');
  for (const gap of ["", " ", "/* comment */"]) {
    parser.initParser(`first${gap}second\n`, false, false, false);
    parser.state.tokens.push({end: 5});
    parser.state.start = 5 + gap.length;
    parser.state.end = 5;
    parser.state.pos = 5;
    assert.equal(parser.hasPrecedingLineBreak(), false);
    assert.equal(parser.hasFollowingLineBreak(), false);
  }
});

test("line break checks inspect only their local gap", () => {
  const accessed = [];
  const input = {
    charCodeAt(index) {
      accessed.push(index);
      assert.ok(index >= 5 && index < 8, `read outside token gap: ${index}`);
      return 32;
    },
  };
  parser.initParser(input, false, false, false);
  parser.state.tokens.push({end: 5});
  parser.state.start = 8;
  assert.equal(parser.hasPrecedingLineBreak(), false);
  assert.deepEqual(accessed, [5, 6, 7]);
  accessed.length = 0;
  parser.state.start = 5;
  assert.equal(parser.hasPrecedingLineBreak(), false);
  assert.deepEqual(accessed, []);
});
