import assert from "node:assert/strict";
import test from "node:test";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";

const {outputFiles} = await build({
  stdin: {
    contents: `export {parse} from "./parser/index";
      export {getDecoratorClassBindingReferences} from "./util/decoratorBindings";`,
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)),
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const {parse, getDecoratorClassBindingReferences} = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);

function references(source, classIndex = 0, jsx = false) {
  const file = parse(source, jsx, true, false);
  const decoratedClass = file.decoratedClasses[classIndex];
  assert.ok(decoratedClass);
  return [...getDecoratorClassBindingReferences(source, file.tokens, file.scopes, decoratedClass)]
    .map(([tokenIndex, reference]) => ({
      text: source.slice(file.tokens[tokenIndex].start, file.tokens[tokenIndex].end),
      start: file.tokens[tokenIndex].start,
      ...reference,
    }));
}

function offsets(source, needles) {
  return needles.map((needle) => {
    const start = source.indexOf(needle);
    assert.notEqual(start, -1, needle);
    return start;
  });
}

test("distinguishes outer class decorators from inner heritage, keys, and closures", () => {
  const source = `@(Subject.decorator) class Subject extends Subject.base {
    @Subject.member [Subject.key]() { return () => Subject; }
    property = {Subject};
  }`;
  const result = references(source);
  assert.deepEqual(result.map(({start}) => start), offsets(source, [
    "Subject.base", "Subject.member", "Subject.key", "Subject;", "Subject}",
  ]));
  assert.equal(result.at(-1).isShorthand, true);
});

test("resolves parameter initializers separately from body var declarations", () => {
  const source = `@d class Subject {
    method(value = Subject) { var Subject; return Subject; }
    other(Subject = Subject) { return Subject; }
    read() { return Subject; }
  }`;
  assert.deepEqual(references(source).map(({start}) => start), offsets(source, [
    "Subject)", "Subject; }\n  }",
  ]));
});

test("keeps catch, destructuring, block functions, and static var bindings local", () => {
  const source = `@d class Subject {
    read() {
      { const {Subject} = object; consume(Subject); }
      { function Subject() { return Subject; } consume(Subject); }
      try {} catch (Subject) { consume(Subject); }
      return Subject;
    }
    static { var Subject; consume(Subject); }
    static read = Subject;
  }`;
  assert.deepEqual(references(source).map(({start}) => start), offsets(source, [
    "Subject;\n    }", "Subject;\n  }",
  ]));
});

test("preserves nested function and class expression names without hiding outer closures", () => {
  const source = `@d class Subject {
    read() {
      const named = function Subject(value = Subject) { return Subject; };
      const inner = class Subject extends Subject { read() { return Subject; } };
      const inherited = class extends Subject { read() { return Subject; } };
      return () => Subject;
    }
  }`;
  assert.deepEqual(references(source).map(({start}) => start), offsets(source, [
    "Subject { read() { return Subject; } };\n      return",
    "Subject; } };\n      return", "Subject;\n    }",
  ]));
});

test("nested class declarations shadow their complete enclosing lexical scope", () => {
  const source = `@d class Subject {
    read() { consume(Subject); class Subject extends Subject { read() { return Subject; } } }
    other() { return Subject; }
  }`;
  assert.deepEqual(references(source).map(({start}) => start), offsets(source, ["Subject; }\n  }"]));
});

test("matches escaped names and excludes types, property keys, and private identifiers", () => {
  const source = String.raw`@d class Subj\u0065ct {
    #Subject;
    read(value: Subject) { this.Subject; this.#Subject; return {Subject: Subj\u0065ct, Subject}; }
    shadow(Subj\u0065ct) { return Subject; }
  }`;
  const result = references(source);
  assert.deepEqual(result.map(({start}) => start), offsets(source, ["Subj\\u0065ct,", "Subject};"]));
  assert.deepEqual(result.map(({name}) => name), ["Subject", "Subject"]);
});

test("marks assignments and JSX component roots while excluding intrinsic and member tags", () => {
  const source = `const Wrapped = @d class Subject {
    read() { Subject++; ({Subject} = input); return <Subject.Item Subject={Subject}><Subject /></Subject.Item>; }
  };`;
  const result = references(source, 0, true);
  assert.equal(result.length, 6);
  assert.equal(result.filter(({isJSX}) => isJSX).length, 3);
  assert.equal(result.filter(({isShorthand}) => isShorthand).length, 1);
  const intrinsic = references("const C = @d class subject { read() { return <subject />; } };", 0, true);
  assert.deepEqual(intrinsic, []);
});
