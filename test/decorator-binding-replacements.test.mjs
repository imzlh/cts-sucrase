import assert from "node:assert/strict";
import test from "node:test";
import {runInNewContext} from "node:vm";
import {build, transform} from "esbuild";
import {fileURLToPath} from "node:url";

const {outputFiles} = await build({
  stdin: {
    contents: `export {parse} from "./parser/index";
      export {createDecoratorClassBindingReplacements} from "./util/decoratorBindingReplacements";`,
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)),
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const {parse, createDecoratorClassBindingReplacements} = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);

function rewrite(source, jsx = false, cellExpr = "cell") {
  const file = parse(source, jsx, true, false);
  const [decoratedClass] = file.decoratedClasses;
  assert.ok(decoratedClass);
  const replacements = createDecoratorClassBindingReplacements(
    source, file.tokens, file.scopes, decoratedClass, cellExpr,
  );
  const edits = [...replacements].map(([tokenIndex, {code}]) => ({
    start: file.tokens[tokenIndex].start,
    end: file.tokens[tokenIndex].end,
    code,
  }));
  for (const decorator of decoratedClass.decorators) {
    edits.push({start: decorator.start, end: decorator.end, code: ""});
  }
  let result = source;
  for (const {start, end, code} of edits.sort((left, right) => right.start - left.start)) {
    result = result.slice(0, start) + code + result.slice(end);
  }
  return result;
}

async function execute(source, globals, jsx = false) {
  const rewritten = rewrite(source, jsx);
  const {code} = await transform(rewritten, {
    loader: jsx ? "tsx" : "ts",
    target: "es2022",
    jsxFactory: "jsx",
  });
  const context = {...globals};
  runInNewContext(code, context, {timeout: 1000});
  return context.result;
}

test("keeps bare calls and tags unbound through TypeScript wrappers and grouping", async () => {
  function probe() {
    "use strict";
    return this === undefined;
  }
  probe.method = function () {
    "use strict";
    return this === probe;
  };
  let reads = 0;
  const cell = {get value() { reads++; return probe; }};
  const result = await execute(`@d class Subject {
    static read() {
      return [
        Subject(), (Subject)(), ((Subject))(),
        Subject!(), (Subject!)(), (Subject as any)(),
        (Subject satisfies any)(), (<any>Subject)(),
        Subject<string>(), (Subject<string>)(),
        Subject?.(), (Subject)?.<string>(),
        Subject\`tag\`, ((Subject!))\`tag\`,
        (Subject as any)\`tag\`, Subject<string>\`tag\`,
        Subject.method(), (Subject).method(), Subject?.method(),
        (value => value)(Subject)(),
      ];
    }
  }
  globalThis.result = Subject.read();`, {cell});
  assert.deepEqual(Array.from(result), Array(20).fill(true));
  assert.equal(reads, 20);
});

test("preserves shorthand keys, escaped names, local shadows, and constructor calls", async () => {
  function replacement() {}
  const cell = {value: replacement};
  const source = String.raw`@d class Subj\u0065ct {
    static read() {
      const shadow = (Subject) => ({Subject});
      return {
        shorthand: {Subj\u0065ct},
        keyed: {Subject: Subj\u0065ct},
        shadow: shadow(42).Subject,
        instances: [new Subject(), new (Subject)(), new ((Subject))()],
      };
    }
  }
  globalThis.result = Subject.read();`;
  const result = await execute(source, {cell});
  assert.equal(result.shorthand.Subject, replacement);
  assert.equal(result.keyed.Subject, replacement);
  assert.equal(result.shadow, 42);
  assert.ok(result.instances.every(value => value instanceof replacement));
  assert.equal(Object.keys(result.shorthand).join(), "Subject");
});

test("retains assignment references and the order of reads, writes, and defaults", async () => {
  const events = [];
  let current = 1;
  const cell = {
    get value() { events.push(`get:${current}`); return current; },
    set value(value) { events.push(`set:${value}`); current = value; },
  };
  const result = await execute(`@d class Subject {
    static write() {
      Subject += 2;
      const previous = Subject++;
      ++Subject;
      ({Subject} = {Subject: 7});
      ({Subject = 9} = {});
      [Subject] = [11];
      (Subject as any) = 12;
      Subject ||= 13;
      Subject &&= 14;
      return [previous, Subject];
    }
  }
  globalThis.result = Subject.write();`, {cell});
  assert.deepEqual(Array.from(result), [3, 14]);
  assert.deepEqual(events, [
    "get:1", "set:3", "get:3", "set:4", "get:4", "set:5",
    "set:7", "set:9", "set:11", "set:12", "get:12", "get:12", "set:14", "get:14",
  ]);
});

test("keeps cell getter errors before call arguments and setter errors after the RHS", async () => {
  const events = [];
  const failure = new ReferenceError("uninitialized");
  const cell = {
    get value() { events.push("get"); throw failure; },
    set value(_value) { events.push("set"); throw failure; },
  };
  const result = await execute(`@d class Subject {
    static read() {
      const caught = [];
      try { (Subject)(record("argument")); } catch (error) { caught.push(error); }
      try { Subject = record("rhs"); } catch (error) { caught.push(error); }
      return caught;
    }
  }
  globalThis.result = Subject.read();`, {
    cell,
    record(value) { events.push(value); return value; },
  });
  assert.deepEqual(Array.from(result), [failure, failure]);
  assert.deepEqual(events, ["get", "rhs", "set"]);
});

test("rewrites JSX component and member roots while retaining props and intrinsic tags", async () => {
  function replacement() {}
  replacement.Item = function Item() {};
  const cell = {value: replacement};
  const result = await execute(`@d class Subject {
    static read() {
      return <Subject.Item Subject={Subject}><Subject /><subject /></Subject.Item>;
    }
  }
  globalThis.result = Subject.read();`, {
    cell,
    jsx(type, props, ...children) { return {type, props, children}; },
  }, true);
  assert.equal(result.type, replacement.Item);
  assert.equal(result.props.Subject, replacement);
  assert.equal(result.children[0].type, replacement);
  assert.equal(result.children[1].type, "subject");
  assert.match(rewrite("@d class Subject { read() { return Subject; } }", false, "binding(Subject)"),
    /return binding\(Subject\)\.value/);
});

test("rejects deleting a class binding through grouping and transparent TypeScript expressions", () => {
  for (const expression of [
    "Subject", "(Subject)", "((Subject))", "Subject!", "(Subject!)",
    "(Subject as any)", "((Subject as any)!)", "<any>Subject", "(<any>Subject)!",
    "(Subject satisfies any)", "((Subject satisfies any)!)", "Subject<string>",
    "(Subject<string>)",
  ]) {
    const source = `@d class Subject {read() {delete ${expression};}}`;
    assert.throws(() => rewrite(source), SyntaxError, expression);
  }
  for (const source of [
    "@d class Subject extends (delete Subject, Object) {}",
    "@d class Subject {static {delete Subject;}}",
    "@d class Subject {field = () => {delete Subject;}}",
    "@d class Subject {read() {function nested() {delete Subject;}}}",
    "@d class Subject {read() {delete unrelated;}}",
  ]) {
    assert.throws(() => Function(source.replace("@d ", "")), SyntaxError, source);
    assert.throws(() => rewrite(source), SyntaxError, source);
  }
});

test("retains deletion of class-derived public properties and value expressions", () => {
  for (const expression of [
    "Subject.member", "Subject?.member", "(Subject).member", "(Subject as any).member",
    "Subject()", "(Subject as any)()", "(Subject, 0)", "(0, Subject)",
    "(Subject && Subject)", "this.Subject",
  ]) {
    const source = `@d class Subject {read() {delete ${expression};}}`;
    assert.doesNotThrow(() => rewrite(source), expression);
  }
});
