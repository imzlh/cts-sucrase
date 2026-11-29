import assert from "node:assert/strict";
import test from "node:test";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";

const {outputFiles} = await build({
  stdin: {
    contents: `export {parse} from "./parser/index";
      export {initParser, state} from "./parser/traverser/base";
      export {parseFile} from "./parser/traverser/index";
      export {default as State} from "./parser/tokenizer/state";`,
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
const {parse, initParser, parseFile, State} = parser;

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

for (const [language, typescript, flow, prefix] of [
  ["JavaScript", false, false, ""],
  ["TypeScript", true, false, "<T>"],
  ["Flow", false, true, "<T>"],
]) {
  test(`${language} speculative arrows retain nested decorated owners exactly once`, () => {
    const source = `const before = @d class Before {};
      const make = ${prefix}(value = class Default {
        field = @d class Nested {};
        method() { return @d class Returned {}; }
      }) => @d class Result {};
      const after = @d class After {};`;
    const {file, owners, text} = inspect(source, typescript, flow);
    const className = info => text(info.nameToken, info.nameToken + 1);
    assert.deepEqual(file.classes.map(className),
      ["Before", "Default", "Nested", "Returned", "Result", "After"]);
    assert.deepEqual(file.decoratedClasses.map(className),
      ["Before", "Nested", "Returned", "Result", "After"]);
    for (const info of file.decoratedClasses) {
      assert.equal(file.classes.find(candidate => candidate.classToken === info.classToken), info);
    }
    assert.deepEqual(owners.map(owner => [owner.kind, owner.expression]), [
      ["variable-initializer", "@d class Before {}"],
      ["class-field", "@d class Nested {}"],
      ["return", "@d class Returned {}"],
      ["arrow-body", "@d class Result {}"],
      ["variable-initializer", source.slice(source.indexOf(prefix + "(value"), source.indexOf(";\n      const after"))],
      ["variable-initializer", "@d class After {}"],
    ]);
  });
}

test("nested snapshots restore metadata identity and retained owners beyond the token boundary", () => {
  const state = new State();
  state.tokens.length = 4;
  const retainedClass = {classToken: 0, endToken: 4};
  const retainedOwners = [
    {kind: "switch-case", startToken: 1, endToken: 4, statementStartToken: 0, statementEndToken: 5},
    {kind: "return", startToken: 1, endToken: 2, statementStartToken: 0, statementEndToken: 2},
  ];
  const retainedCandidate = {
    tokenIndex: 1, isAwait: true, awaitContext: true, yieldContext: false, functionDepth: 1,
  };
  state.decoratedClasses.push(retainedClass);
  state.classes.push(retainedClass);
  state.expressionOwners.push(...retainedOwners);
  state.awaitYieldDecoratorCandidates.push(retainedCandidate);
  state.moduleSyntaxTokens.push(1);
  const metadata = [
    "decoratedClasses", "classes", "expressionOwners", "awaitYieldDecoratorCandidates", "moduleSyntaxTokens",
  ];
  const arrays = metadata.map(field => state[field]);
  const original = arrays.map(array => [...array]);
  const outer = state.snapshot();
  const branchClass = {classToken: 4, endToken: 8};
  const branchOwner = {
    kind: "class-field", startToken: 5, endToken: 7, statementStartToken: 4, statementEndToken: 8,
  };
  const branchCandidate = {...retainedCandidate, tokenIndex: 5};
  state.tokens.length = 8;
  state.decoratedClasses.push(branchClass);
  state.classes.push(branchClass);
  state.expressionOwners.push(branchOwner);
  state.awaitYieldDecoratorCandidates.push(branchCandidate);
  state.moduleSyntaxTokens.push(5);
  const inner = state.snapshot();
  const innerValues = metadata.map(field => [...state[field]]);
  for (const field of metadata) state[field].push(state[field][0]);
  state.tokens.length = 12;
  state.error = new SyntaxError("speculative branch failed");
  state.restoreFromSnapshot(inner);
  assert.equal(state.error, null);
  assert.equal(state.tokens.length, 8);
  for (const [index, field] of metadata.entries()) {
    assert.equal(state[field], arrays[index]);
    assert.deepEqual(state[field], innerValues[index]);
  }
  state.restoreFromSnapshot(outer);
  assert.equal(state.tokens.length, 4);
  for (const [index, field] of metadata.entries()) {
    assert.equal(state[field], arrays[index]);
    assert.deepEqual(state[field], original[index]);
  }
});

test("ordinary TypeScript lookahead performs bounded metadata work without scanning retained owners", () => {
  const count = 4000;
  const source = Array.from({length: count}, (_, index) => `const value${index} = ${index};`).join("\n");
  initParser(source, false, true, false);
  const state = parser.state;
  let retainedReads = 0;
  const owners = new Proxy(state.expressionOwners, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^(0|[1-9][0-9]*)$/.test(key)) retainedReads++;
      return Reflect.get(target, key, receiver);
    },
  });
  state.expressionOwners = owners;
  const restoreMetadata = state.restoreMetadata;
  let restores = 0;
  state.restoreMetadata = function (...lengths) {
    restores++;
    return restoreMetadata.apply(this, lengths);
  };
  const file = parseFile();
  assert.equal(state.error, null);
  assert.equal(state.expressionOwners, owners);
  assert.equal(file.expressionOwners, owners);
  assert.equal(owners.length, count);
  assert.ok(restores >= count && restores <= count * 4, `metadata restores: ${restores}`);
  assert.ok(retainedReads <= count * 4, `retained owner reads: ${retainedReads}`);
});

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
