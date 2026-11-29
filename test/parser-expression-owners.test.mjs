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

function inspect(source, typescript = true, flow = false, jsx = false) {
  const file = parse(source, jsx, typescript, flow);
  function text(start, end) {
    assert.ok(Number.isInteger(start) && Number.isInteger(end));
    assert.ok(start >= 0 && end > start && end <= file.tokens.length, `${start}:${end}`);
    return source.slice(file.tokens[start].start, file.tokens[end - 1].end);
  }
  const seen = new Set();
  const owners = file.expressionOwners.map(owner => {
    const identity = `${owner.kind}:${owner.startToken}:${owner.endToken}`;
    assert.ok(!seen.has(identity), `speculative parsing must not duplicate ${identity}`);
    seen.add(identity);
    const expression = text(owner.startToken, owner.endToken);
    const statement = text(owner.statementStartToken, owner.statementEndToken);
    assert.ok(owner.statementStartToken <= owner.startToken);
    assert.ok(owner.statementEndToken >= owner.endToken);
    return {...owner, expression, statement};
  });
  return {file, owners, text};
}

test("expression owners retain exact expression, keyword, and statement anchors", () => {
  const source = `function run() {
    let untouched, first = (@d class First {}), second: unknown = choose(@d class Second {});
    consume(first, second);
    if (ready(@d class If {})) return (@d class Result {});
    while (again(@d class While {})) throw (@d class Failed {});
  }`;
  const {owners, text} = inspect(source);
  assert.deepEqual(owners.map(({kind, expression, statement}) => [kind, expression, statement]), [
    ["variable-initializer", "(@d class First {})",
      "let untouched, first = (@d class First {}), second: unknown = choose(@d class Second {});"],
    ["variable-initializer", "choose(@d class Second {})",
      "let untouched, first = (@d class First {}), second: unknown = choose(@d class Second {});"],
    ["expression-statement", "consume(first, second)", "consume(first, second);"],
    ["return", "(@d class Result {})", "return (@d class Result {});"],
    ["if-test", "ready(@d class If {})", "if (ready(@d class If {})) return (@d class Result {});"],
    ["throw", "(@d class Failed {})", "throw (@d class Failed {});"],
    ["while-test", "again(@d class While {})", "while (again(@d class While {})) throw (@d class Failed {});"],
  ]);
  for (const owner of owners.filter(owner => owner.kind.endsWith("-test"))) {
    assert.equal(text(owner.bodyStartToken, owner.bodyEndToken),
      owner.kind === "if-test" ? "return (@d class Result {});" : "throw (@d class Failed {});");
  }
});

test("multiple declarators share a statement anchor and retain independent typed and destructured bindings", () => {
  const source = "const first: unknown = @d class {}, {value: second} = pick(@d class {}), third = @d class {};";
  const {owners, text} = inspect(source);
  const declarations = owners.filter(owner => owner.kind === "variable-initializer");
  assert.deepEqual(declarations.map(owner => ({
    binding: text(owner.bindingStartToken, owner.bindingEndToken),
    declaration: text(owner.declarationToken, owner.declarationToken + 1),
    expression: owner.expression,
    statement: owner.statement,
    single: owner.isSingleStatementBody,
  })), [
    {binding: "first: unknown", declaration: "const", expression: "@d class {}", statement: source, single: false},
    {binding: "{value: second}", declaration: "const", expression: "pick(@d class {})", statement: source, single: false},
    {binding: "third", declaration: "const", expression: "@d class {}", statement: source, single: false},
  ]);
});

test("nested arrow and control-flow owners preserve the smallest enclosing expression and single bodies", () => {
  const source = `const outer = left => right => @d class {};
    if (firstTest()) var first = @d class {}, second = value => @d class {};
    else while (secondTest()) var third = @d class {};`;
  const {owners, text} = inspect(source);
  assert.deepEqual(owners.filter(owner => owner.kind === "arrow-body").map(owner => owner.expression),
    ["@d class {}", "right => @d class {}", "@d class {}"]);
  const declarations = owners.filter(owner => owner.kind === "variable-initializer");
  assert.deepEqual(declarations.map(owner => [
    text(owner.bindingStartToken, owner.bindingEndToken), owner.isSingleStatementBody,
  ]), [["outer", false], ["first", true], ["second", true], ["third", true]]);
  const conditional = owners.find(owner => owner.kind === "if-test");
  const loop = owners.find(owner => owner.kind === "while-test");
  assert.ok(conditional.bodyStartToken < loop.statementStartToken);
  assert.equal(conditional.bodyEndToken, loop.statementEndToken);
  assert.equal(text(loop.bodyStartToken, loop.bodyEndToken), "var third = @d class {};");
  assert.ok(declarations.filter(owner => owner.isSingleStatementBody).every(owner =>
    owner.statementStartToken >= conditional.bodyStartToken && owner.statementEndToken <= conditional.bodyEndToken));
});

for (const [language, typescript, flow, source, expectedBody, expectedNames] of [
  ["JavaScript", false, false,
    "const make = (value = class Default {}) => class Result {}; const value = (class Grouped {});",
    "class Result {}", ["Default", "Result", "Grouped"]],
  ["TypeScript", true, false,
    "const make = <T>(value: T = class Default {} as T): T => (class Result {} as T); const value = <unknown>(class Asserted {});",
    "(class Result {} as T)", ["Default", "Result", "Asserted"]],
  ["Flow", false, true,
    "const make = <T>(value: T = class Default {}): T => (class Result {}); const value = (class Grouped {});",
    "(class Result {})", ["Default", "Result", "Grouped"]],
]) {
  test(`${language} speculative arrow parsing rolls back owners and ordinary class records`, () => {
    const {file, owners, text} = inspect(source, typescript, flow);
    assert.deepEqual(owners.filter(owner => owner.kind === "arrow-body").map(owner => owner.expression),
      [expectedBody]);
    assert.equal(owners.filter(owner => owner.kind === "variable-initializer").length, 2);
    assert.deepEqual(file.classes.map(info => text(info.nameToken, info.nameToken + 1)), expectedNames);
    assert.equal(new Set(file.classes.map(info => info.classToken)).size, expectedNames.length);
    assert.equal(file.decoratedClasses.length, 0);
  });
}

test("all-classes metadata preserves ordinary containers and reuses decorated records", () => {
  const source = `class Outer {
    static nested = class Middle {
      [key()] = @d class Inner {};
      read() { return class Result {}; }
    };
  }
  const Plain = class {field = class Leaf {};};`;
  const {file, text} = inspect(source);
  assert.deepEqual(file.classes.map(info => info.nameToken === null ? null : text(info.nameToken, info.nameToken + 1)),
    ["Outer", "Middle", "Inner", "Result", null, "Leaf"]);
  assert.equal(file.decoratedClasses.length, 1);
  assert.equal(file.decoratedClasses[0], file.classes[2]);
  assert.equal(file.classes[1].nameContext, null);
  assert.deepEqual(file.classes[4].nameContext, {
    kind: "identifier", token: file.classes[4].classToken - 2,
  });
  const field = file.classes[1].elements.find(element => element.isComputed);
  assert.equal(text(field.keyExpressionStartToken, field.keyExpressionEndToken), "key()");
  assert.equal(text(field.valueStartToken, field.valueEndToken), "@d class Inner {}");
  assert.ok(file.classes[0].classToken < file.classes[1].classToken);
  assert.ok(file.classes[0].classEndToken > file.classes[1].classEndToken);
});
