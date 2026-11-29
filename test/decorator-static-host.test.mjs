import assert from "node:assert/strict";
import test from "node:test";
import {runInNewContext} from "node:vm";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";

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
}, {filename: "sucrase-static-host-oracle.cjs", timeout: 1000});
const {transformCnoCode} = bundledModule.exports;

function transform(source) {
  return transformCnoCode(
    source, "static-private-oracle.ts", true, false, "React.createElement", "React.Fragment",
  );
}

async function compareNative(source) {
  const expected = await Function(source.replaceAll("@identity ", ""))();
  const actual = await Function(transform(source))();
  assert.deepEqual(actual, expected);
  return expected;
}

test("a native stamping host installs fields after initializer evaluation on the final receiver", () => {
  const events = [];
  let original;
  class ReturnTarget {
    constructor(target) {return target;}
  }
  class Host extends ReturnTarget {
    [(original = class Original {
      [(events.push(["computed", #x in {}, #y in {}]), "probe")]() {}
      static first() {events.push(["first", #x in this, #y in this]); return 4;}
      static second() {events.push(["second", #x in this, #y in this]); return this.#x + 1;}
      static inspect(receiver) {
        return [eval("#x in receiver"), eval("#y in receiver")];
      }
      static read(receiver) {return eval("[receiver.#x, receiver.#y]");}
    })]() {}
    #x = Reflect.apply(original.first, this, []);
    #y = Reflect.apply(original.second, this, []);
    #after = events.push(["after", #x in this, #y in this]);
  }
  class Replacement extends original {}
  assert.deepEqual(original.inspect(original), [false, false]);
  assert.deepEqual(original.inspect(Replacement), [false, false]);
  new Host(Replacement);
  assert.deepEqual(original.inspect(original), [false, false]);
  assert.deepEqual(original.inspect(Replacement), [true, true]);
  assert.deepEqual(original.read(Replacement), [4, 5]);
  assert.deepEqual(events, [
    ["computed", false, false], ["first", false, false],
    ["second", true, false], ["after", true, true],
  ]);
});

test("native-shell static fields retain computed brands and initialization order", async () => {
  const result = await compareNative(`
    const events = [];
    const identity = value => value;
    @identity class Subject {
      static #x = (events.push(["first", #x in this, #y in this]), 4);
      [(events.push(["computed", #x in {}, eval("#y in {}")]), "probe")]() {}
      static #y = (events.push(["second", #x in this, #y in this]), this.#x + 1);
      static { events.push(["block", #x in this, #y in this, this.#x + this.#y]); }
      static read(receiver) { return eval("[receiver.#x, receiver.#y]"); }
      static has(receiver) { return [eval("#x in receiver"), #y in receiver]; }
    }
    return {events, values:Subject.read(Subject), classBrands:Subject.has(Subject), plainBrands:Subject.has({})};
  `);
  assert.deepEqual(result, {
    events: [["computed", false, false], ["first", false, false], ["second", true, false], ["block", true, true, 9]],
    values: [4, 5], classBrands: [true, true], plainBrands: [false, false],
  });
});

test("static initializer direct eval reports unsupported lowering instead of changing native errors", async context => {
  for (const [label, source] of [
    ["arguments in a static field", `
      const identity = value => value;
      @identity class Subject { static field = eval("arguments"); }
      return Subject.field;
    `],
    ["arguments in a static block", `
      const identity = value => value;
      @identity class Subject { static { this.field = eval("arguments"); } }
      return Subject.field;
    `],
    ["arguments in a static arrow field", `
      const identity = value => value;
      @identity class Subject { static field = (() => eval("arguments"))(); }
      return Subject.field;
    `],
    ["arguments in a static block arrow", `
      const identity = value => value;
      @identity class Subject { static { this.field = (() => eval("arguments"))(); } }
      return Subject.field;
    `],
    ["arguments in an arrow parameter", `
      const identity = value => value;
      @identity class Subject { static field = ((value = eval("arguments")) => value)(); }
      return Subject.field;
    `],
    ["return in a static field", `
      const identity = value => value;
      @identity class Subject { static field = eval("return"); }
      return Subject.field;
    `],
    ["return in a static block", `
      const identity = value => value;
      @identity class Subject { static { this.field = eval("return"); } }
      return Subject.field;
    `],
  ]) {
    await context.test(label, () => {
      assert.throws(
        () => Function(source.replaceAll("@identity ", ""))(),
        error => error instanceof SyntaxError,
      );
      assert.throws(
        () => transform(source),
        /direct eval in a static initializer at offset \d+ is unsupported/,
      );
    });
  }
});

test("static initializer direct eval stays unsupported for valid and dynamic input", () => {
  for (const expression of [
    'eval("1 + 2")', '(eval)("1 + 2")', '(eval as any)("1 + 2")', 'eval!("1 + 2")',
    'eval<string>("1 + 2")', 'ev\\u0061l("1 + 2")', 'eval(source)',
    'eval(source)?.length', '(eval)(source)?.length', 'eval(source).length?.toString()',
    'eval(source)[0]?.value',
  ]) {
    assert.throws(() => transform(`
      const identity = value => value;
      const source = "arguments";
      @identity class Subject { static field = ${expression}; }
    `), /direct eval in a static initializer at offset \d+ is unsupported/, expression);
  }
  assert.throws(() => transform(`
    const identity = value => value;
    @identity class Subject { static #x = 7; static field = eval("this.#x"); }
  `), /direct eval in a static initializer at offset \d+ is unsupported/);
});

test("ordinary function and method boundaries retain their own direct eval arguments", async () => {
  const result = await compareNative(`
    const identity = value => value;
    @identity class Subject {
      static field = (function(value = eval("arguments.length")) {
        return [value, eval("arguments.length"), (() => eval("arguments.length"))()];
      })(void 0, 2);
      static arrow = (() => function(value) { return eval("arguments[0]"); })()(7);
      static {
        const object = {method(value = eval("arguments.length")) { return [value, eval("arguments[1]")]; }};
        this.block = object.method(void 0, 5);
      }
      static nested = class {
        method(value = eval("arguments.length")) { return [value, eval("arguments[1]")]; }
      };
    }
    return {field: Subject.field, arrow: Subject.arrow, block: Subject.block,
      nested: new Subject.nested().method(void 0, 9)};
  `);
  assert.deepEqual(result, {field: [2, 2, 2], arrow: 7, block: [2, 5], nested: [2, 9]});
});

test("nested native initializers preserve their own eval boundary while keys inherit the outer boundary", async () => {
  const result = await compareNative(`
    const identity = value => value;
    @identity class Subject {
      static nested = class {
        static value = eval("1 + 2");
        field = eval("1 + 2");
        static { this.block = eval("1 + 2"); }
      };
    }
    return [Subject.nested.value, new Subject.nested().field, Subject.nested.block];
  `);
  assert.deepEqual(result, [3, 3, 3]);
  for (const body of [
    'static nested = class extends (eval("arguments"), Object) {};',
    'static nested = class { [eval("arguments")]() {} };',
    'static nested = { [eval("arguments")]() {} };',
  ]) {
    assert.throws(() => transform(`const identity = value => value; @identity class Subject { ${body} }`),
      /direct eval in a static initializer at offset \d+ is unsupported/);
  }
  for (const field of ['field = eval("arguments");', 'static field = eval("arguments");',
    'static { eval("arguments"); }']) {
    const source = `const identity = value => value; @identity class Subject { static nested = class { ${field} }; }
      return new Subject.nested();`;
    assert.throws(() => Function(source.replaceAll("@identity ", ""))(), SyntaxError);
    assert.throws(() => Function(transform(source))(), SyntaxError);
  }
});

test("indirect eval and unlowered class contexts remain supported", async () => {
  const result = await compareNative(`
    const identity = value => value;
    const object = {eval(value) { return value + 1; }};
    @identity class Subject {
      static optional = eval?.("1 + 2");
      static comma = (0, eval)("1 + 2");
      static member = object.eval(3);
      field = eval("1 + 2");
      [eval("'computed'")]() { return eval("arguments[0]"); }
    }
    class Native { static value = eval("1 + 2"); }
    return [Subject.optional, Subject.comma, Subject.member, new Subject().field,
      new Subject().computed(6), Native.value];
  `);
  assert.deepEqual(result, [3, 3, 4, 3, 6, 3]);
});

test("static private accessors keep native brands independently of delayed storage", async () => {
  const result = await compareNative(`
    const events = [];
    const identity = value => value;
    @identity class Subject {
      static #value = 8;
      static get #accessor() { return this.#value; }
      static set #accessor(value) { this.#value = value; }
      static #method() { return this.#accessor; }
      static {
        events.push([#accessor in this, #method in this, #value in this]);
        events.push(this.#method());
        this.#accessor = 12;
      }
      static inspect(receiver) {
        return [#accessor in receiver, #method in receiver, #value in receiver];
      }
      static read() { return eval("this.#accessor"); }
    }
    class Child extends Subject {}
    return {events, original:Subject.inspect(Subject), child:Subject.inspect(Child), value:Subject.read()};
  `);
  assert.deepEqual(result, {
    events: [[true, true, true], 8], original: [true, true, true], child: [false, false, false], value: 12,
  });
});

test("decorator evaluation sees uninstalled static fields and early-error brands", () => {
  const source = `
    const events = [];
    const identity = value => value;
    function observe(value, context) {
      events.push(["apply", context.access.has(value)]);
      return value;
    }
    @identity class Subject {
      @((events.push(["evaluate", #x in {}, eval("#x in {}")]), observe))
      static method() {}
      static #x = 1;
    }
    return events;
  `;
  assert.deepEqual(Function(transform(source))(), [["evaluate", false, false], ["apply", false]]);
});

test("a replaced class receives native field brands while original private method brands remain exact", () => {
  const source = `
    const events = [];
    const identity = value => value;
    let original;
    let access;
    function replace(value) { original = value; return class Replacement extends value {}; }
    function capture(value, context) { access = context.access; return value; }
    @replace class Subject {
      @capture static #field = (events.push(["field", #field in this, #method in this]), 7);
      static #method() {}
      static inspect(receiver) { return [#field in receiver, #method in receiver]; }
      static read(receiver) { return eval("receiver.#field"); }
    }
    return {
      events,
      original: Subject.inspect(original),
      final: Subject.inspect(Subject),
      accessOriginal: access.has(original),
      accessFinal: access.has(Subject),
      value: Subject.read(Subject),
    };
  `;
  assert.deepEqual(Function(transform(source))(), {
    events: [["field", false, false]], original: [false, true], final: [true, false],
    accessOriginal: false, accessFinal: true, value: 7,
  });
});

test("replaced static-private field access retains get/set receiver checks", () => {
  const source = `
    const identity = value => value;
    let access;
    function replace(value) { return class Replacement extends value {}; }
    function capture(value, context) { access = context.access; return value; }
    @replace class Subject {
      @capture static #field = 7;
      static read(receiver) { return receiver.#field; }
    }
    const wrong = {};
    const before = (() => { try { access.get(wrong); return "ok"; } catch (error) { return error.name; } })();
    const hasFinal = access.has(Subject);
    const value = access.get(Subject);
    access.set(Subject, 11);
    const updated = Subject.read(Subject);
    const hasWrong = access.has(wrong);
    const getWrong = (() => { try { access.get(wrong); return "ok"; } catch (error) { return error.name; } })();
    return {before, hasFinal, value, updated, hasWrong, getWrong};
  `;
  assert.deepEqual(Function(transform(source))(), {
    before: "TypeError", hasFinal: true, value: 7, updated: 11, hasWrong: false, getWrong: "TypeError",
  });
});

test("native-shell computed keys preserve await, yield and surrounding direct eval scope", async () => {
  const source = `
    return (async function () {
      const identity = value => value;
      const lexical = "outer";
      const events = [];
      @identity class AsyncSubject {
        static #x = 3;
        [(events.push(eval("lexical")), await Promise.resolve("async"))]() {}
        static read() { return eval("this.#x"); }
      }
      function* create() {
        @identity class GeneratorSubject {
          static #x = 5;
          [(events.push(eval("lexical")), yield "pause")]() {}
          static read() { return eval("this.#x"); }
        }
        return GeneratorSubject;
      }
      const iterator = create();
      const first = iterator.next();
      const second = iterator.next("resumed");
      return {
        events, first, done:second.done,
        asyncValue:AsyncSubject.read(), generatorValue:second.value.read(),
        methods:[typeof AsyncSubject.prototype.async, typeof second.value.prototype.resumed],
      };
    })();
  `;
  assert.deepEqual(await compareNative(source), {
    events: ["outer", "outer"], first: {value: "pause", done: false}, done: true,
    asyncValue: 3, generatorValue: 5, methods: ["function", "function"],
  });
});

test("reentrant and abrupt static initializers retain independent native private environments", async () => {
  const source = `
    const identity = value => value;
    const events = [];
    function create(label, nested, fail = false) {
      @identity class Subject {
        static #x = (events.push(label + ":x"), label);
        static child = nested ? create("inner", false) : null;
        static #y = (events.push(label + ":y"), fail ? (() => { throw new Error(label); })() : this.#x);
        static read() { return eval("[this.#x, this.#y]"); }
      }
      return Subject;
    }
    try { create("failed", false, true); } catch (error) { events.push(error.message); }
    const outer = create("outer", true);
    const later = create("later", false);
    return {events, outer:outer.read(), inner:outer.child.read(), later:later.read()};
  `;
  assert.deepEqual(await compareNative(source), {
    events: ["failed:x", "failed:y", "failed", "outer:x", "inner:x", "inner:y", "outer:y", "later:x", "later:y"],
    outer: ["outer", "outer"], inner: ["inner", "inner"], later: ["later", "later"],
  });
});
