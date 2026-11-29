import assert from "node:assert/strict";
import test from "node:test";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";

const modulePaths = [
  "../src/parser/index.ts",
  "../src/util/decoratorPrivateBindings.ts",
  "../src/util/decoratorPrivateReferences.ts",
  "../src/util/decoratorHelpers.ts",
  "../src/parser/tokenizer/types.ts",
];
const modules = await Promise.all(modulePaths.map(async (modulePath) => {
  const {outputFiles} = await build({
    entryPoints: [fileURLToPath(new URL(modulePath, import.meta.url))],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "es2022",
    write: false,
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);
}));
const [
  {parse},
  {getDecoratorStaticPrivateReferences},
  {createDecoratorPrivateReferencePlan},
  helpers,
  {TokenType: tt},
] = modules;
const emittedHelpers = Function(`${helpers.emitDecoratorHelperCode([
  "_privateField", "_privateFieldIn", "_privateChain",
])};return {privateField:_privateField,privateFieldIn:_privateFieldIn,privateChain:_privateChain};`)();

function renderPlan(source, tokens, plan) {
  let output = "";
  let sourceOffset = 0;
  for (let tokenIndex = 0; tokenIndex < tokens.length;) {
    output += source.slice(sourceOffset, tokens[tokenIndex].start);
    output += plan.suffixes.get(tokenIndex)?.join("") ?? "";
    output += plan.prefixes.get(tokenIndex)?.join("") ?? "";
    const replacement = plan.replacements.get(tokenIndex);
    if (replacement) {
      output += replacement.code;
      sourceOffset = tokens[replacement.endToken - 1].end;
      tokenIndex = replacement.endToken;
    } else {
      output += source.slice(tokens[tokenIndex].start, tokens[tokenIndex].end);
      sourceOffset = tokens[tokenIndex].end;
      tokenIndex++;
    }
  }
  output += plan.suffixes.get(tokens.length)?.join("") ?? "";
  return output + source.slice(sourceOffset);
}

function lowerPrivateReferences(source) {
  const file = parse(source, false, true, false);
  const decoratedClass = file.decoratedClasses.find(({nameToken}) =>
    source.slice(file.tokens[nameToken].start, file.tokens[nameToken].end) === "Subject");
  const references = getDecoratorStaticPrivateReferences(
    source, file.tokens, file.scopes, decoratedClass,
  );
  const plan = createDecoratorPrivateReferencePlan(source, file.tokens, references, new Map([
    ["x", "_cells.x"], ["y", "_cells.y"],
  ]), {
    privateField: "_privateField",
    privateFieldIn: "_privateFieldIn",
    privateChain: "_privateChain",
  });
  for (const decorator of decoratedClass.decorators) {
    plan.replacements.set(decorator.startToken, {endToken: decorator.endToken, code: ""});
  }
  for (let tokenIndex = 0; tokenIndex < file.tokens.length; tokenIndex++) {
    const token = file.tokens[tokenIndex];
    if ((token.isType || token.type === tt.nonNullAssertion) && !plan.replacements.has(tokenIndex)) {
      plan.replacements.set(tokenIndex, {endToken: tokenIndex + 1, code: ""});
    }
  }
  return renderPlan(source, file.tokens, plan);
}

async function comparePrivateReferences(runtime, {
  setup = "const initialX = 1, initialY = 2;",
  heritage = "",
  members,
  nativeMembers = members,
  body = "return await Subject.execute();",
}) {
  const source = `(async function () {
    const events = [];
    ${setup}
    @identity class Subject ${heritage} {
      static #x = initialX;
      static #y = initialY;
      ${members}
    }
    const _cells = {
      x: {hasValue:true,receiver:Subject,value:initialX},
      y: {hasValue:true,receiver:Subject,value:initialY},
    };
    ${body}
  })()`;
  const nativeSource = source.replace("@identity ", "").replace(members, nativeMembers);
  const loweredSource = lowerPrivateReferences(source);
  const nativeValue = await Function(`return ${nativeSource};`)();
  const loweredValue = await Function(
    "_privateField", "_privateFieldIn", "_privateChain", `return ${loweredSource};`,
  )(runtime.privateField, runtime.privateFieldIn, runtime.privateChain);
  assert.deepEqual(loweredValue, nativeValue, loweredSource);
  return nativeValue;
}

for (const [implementation, runtime] of [["runtime", helpers], ["emitted", emittedHelpers]]) {
  test(`${implementation} private references preserve write and brand-check evaluation order`, async () => {
    const result = await comparePrivateReferences(runtime, {
      members: `static execute() {
        const invalid = {};
        const rhs = () => (events.push("rhs"), 5);
        for (const operation of [
          () => invalid.#x = rhs(),
          () => invalid.#x += rhs(),
          () => invalid.#x ||= rhs(),
          () => invalid.#x++,
        ]) {
          try { operation(); } catch (error) { events.push(error.name); }
        }
        this.#x += rhs();
        const before = this.#x++;
        this.#y &&= rhs();
        events.push(before, this.#x, this.#y);
        for (const receiver of [Subject, invalid, null, 1]) {
          try { events.push(#x in receiver); } catch (error) { events.push(error.name); }
        }
        return events;
      }`,
    });
    assert.deepEqual(result, [
      "rhs", "TypeError", "TypeError", "TypeError", "TypeError",
      "rhs", "rhs", 6, 7, 5, true, false, "TypeError", "TypeError",
    ]);
  });

  test(`${implementation} private calls snapshot the callee before arguments and preserve receiver`, async () => {
    const result = await comparePrivateReferences(runtime, {
      setup: `const initialX = function (value) {
        "use strict";
        events.push(this === Subject, value);
        return "first";
      };
      const initialY = null;`,
      members: `static execute() {
        const argument = () => (this.#x = function () { return "second"; }, 7);
        events.push(this.#x(argument()));
        this.#x = initialX;
        events.push((this.#x)(8));
        events.push((0, this.#x)(9));
        events.push(this.#y?.(events.push("skipped")));
        return events;
      }`,
    });
    assert.deepEqual(result, [true, 7, "first", true, 8, "first", false, 9, "first", undefined]);
  });

  test(`${implementation} private tags and construction keep the reference's call behavior`, async () => {
    const result = await comparePrivateReferences(runtime, {
      setup: `const initialX = function (parts, value) {
        events.push(this === Subject, parts.raw[0], value);
        return value;
      };
      const initialY = class { constructor(value) { this.value = value; } };`,
      members: "static execute() {" +
        "const tagged = (this.#x)`tag${4}`;" +
        "return [tagged, new this.#y(5).value, new (this.#y)(6).value, events];}",
    });
    assert.deepEqual(result, [4, 5, 6, [true, "tag", 4]]);
  });

  test(`${implementation} nested references and brand expressions preserve binary boundaries`, async () => {
    const result = await comparePrivateReferences(runtime, {
      setup: "const initialX = 1, initialY = null;",
      members: `static execute() {
        this.#y = this;
        this.#y.#x = this.#x + 2;
        const result = [
          #x in (events.push("brand"), this.#y) && (events.push("tail"), true),
          #x in {value:this.#x},
          this.#y.#x,
          (this.#y).#x,
        ];
        return [result, events];
      }`,
    });
    assert.deepEqual(result, [[true, false, 3, 3], ["brand", "tail"]]);
  });

  test(`${implementation} private accesses retain nested class ownership and native private members`, async () => {
    const result = await comparePrivateReferences(runtime, {
      members: `static #native = "native";
      static execute() {
        class Inherit {
          read(receiver) { return [receiver.#x, receiver.#native]; }
        }
        class Shadow extends (this.#x, Object) {
          static read(receiver) { return [receiver.#x, #x in receiver]; }
          static #x = "shadow";
        }
        return [new Inherit().read(this), Shadow.read(Shadow)];
      }`,
    });
    assert.deepEqual(result, [[1, "native"], ["shadow", true]]);
  });

  test(`${implementation} private calls retain references through erased TypeScript wrappers`, async () => {
    const result = await comparePrivateReferences(runtime, {
      setup: `const initialX = function (value) {
        "use strict";
        return [this === Subject, value];
      };
      const initialY = undefined;`,
      members: `static execute() {
        return [(this.#x!)!(1), ((this.#x as Function)!)(2), (this.#x satisfies Function)?.(3)];
      }`,
      nativeMembers: `static execute() {
        return [(this.#x)(1), ((this.#x))(2), (this.#x)?.(3)];
      }`,
    });
    assert.deepEqual(result, [[true, 1], [true, 2], [true, 3]]);
  });

  test(`${implementation} private optional chains distinguish a skipped chain from a null receiver`, async () => {
    const result = await comparePrivateReferences(runtime, {
      members: `static execute() {
        const skip = null;
        const valid = {a:this};
        const values = [skip?.a.#x, valid?.a.#x, this?.#y];
        for (const receiver of [{}, {a:undefined}, {a:null}]) {
          try { values.push(receiver?.a.#x); } catch (error) { values.push(error.name); }
        }
        values.push(skip?.[events.push("key")].#x,
          skip?.f(events.push("argument")).#x);
        return [values, events];
      }`,
    });
    assert.deepEqual(result, [[undefined, 1, 2, "TypeError", "TypeError", "TypeError", undefined, undefined], []]);
  });

  test(`${implementation} optional private calls retain receivers through parentheses and arguments`, async () => {
    const result = await comparePrivateReferences(runtime, {
      setup: `const initialX = function (value) {
        "use strict";
        return [this === Subject, value];
      };
      const initialY = undefined;`,
      members: `static execute() {
        const skip = null;
        const values = [
          (this?.#x)(1), (this.#x)?.(2), (this?.#x)?.(3),
          skip?.#x(events.push("argument")), (skip?.#x)?.(events.push("argument")),
        ];
        try { (skip?.#x)(); } catch (error) { values.push(error.name); }
        const argument = () => (this.#x = () => "new", 4);
        values.push(this?.#x(argument()));
        return [values, events];
      }`,
    });
    assert.deepEqual(result, [
      [[true, 1], [true, 2], [true, 3], undefined, undefined, "TypeError", [true, 4]], [],
    ]);
  });

  test(`${implementation} optional chains snapshot public getters and preserve computed-key evaluation`, async () => {
    const result = await comparePrivateReferences(runtime, {
      members: `static execute() {
        const receiver = {
          get a() { events.push("getter"); return Subject; },
          get method() {
            events.push("method");
            return function (value) { events.push(this === receiver, value); return Subject; };
          },
        };
        const key = {toString() { events.push("convert"); return "a"; }};
        const values = [
          receiver?.a.#x,
          receiver?.[key].#x,
          receiver.method?.((events.push("argument"), 3)).#y,
        ];
        this.#y = null;
        try { this?.#y[(events.push("key-expression"), key)].#x; }
        catch (error) { values.push(error.name); }
        return [values, events];
      }`,
    });
    assert.deepEqual(result, [
      [1, 1, 2, "TypeError"],
      ["getter", "convert", "getter", "method", "argument", true, 3, "key-expression"],
    ]);
  });

  test(`${implementation} private optional chains leave await and yield expressions in their original scope`, async () => {
    const result = await comparePrivateReferences(runtime, {
      members: `static async execute() {
        const receiver = {a:this, factory(value) { events.push(this === receiver, value); return Subject; }};
        const values = [
          receiver?.[await (events.push("await-key"), Promise.resolve("a"))].#x,
          receiver.factory?.(await Promise.resolve(4)).#y,
        ];
        const skip = null;
        values.push(skip?.[await (events.push("skipped"), Promise.resolve("a"))].#x);
        function* sequence() {
          return receiver?.[yield "key"].#x + receiver.factory?.(yield "argument").#y;
        }
        const iterator = sequence();
        values.push(iterator.next(), iterator.next("a"), iterator.next(5));
        return [values, events];
      }`,
    });
    assert.deepEqual(result, [
      [1, 2, undefined, {value:"key",done:false}, {value:"argument",done:false}, {value:3,done:true}],
      ["await-key", true, 4, true, 5],
    ]);
  });

  test(`${implementation} private optional chains preserve super references and native private environments`, async () => {
    const result = await comparePrivateReferences(runtime, {
      setup: `const initialX = 1, initialY = 2;
      class Base {
        static get factory() {
          events.push(this === Subject);
          return function (value) { events.push(this === Subject, value); return Subject; };
        }
      }`,
      heritage: "extends Base",
      members: `static #native = {a:null};
      static execute() {
        this.#native.a = this;
        const values = [super.factory?.(3).#x, super["factory"]?.(4).#y,
          this?.#native.a.#x];
        class Inner {
          read(receiver) { return receiver?.#native.a.#x; }
        }
        values.push(new Inner().read(this));
        return [values, events];
      }`,
    });
    assert.deepEqual(result, [[1, 2, 1, 1], [true, true, 3, true, true, 4]]);
  });

  test(`${implementation} private optional computed keys preserve comma, template, and nested reference expressions`, async () => {
    const result = await comparePrivateReferences(runtime, {
      setup: 'const initialX = "a", initialY = 2;',
      members: "static execute() {" +
        "const receiver = {a:this};" +
        "const values = [receiver?.[(events.push('comma'), 'ignored'), this.#x].#y," +
        "receiver?.[`${`${this.#x}`}`].#y];" +
        "return [values, events];}",
    });
    assert.deepEqual(result, [[2, 2], ["comma"]]);
  });

  test(`${implementation} optional chains preserve generic call wrappers and private call snapshots`, async () => {
    const setup = `const initialX = function (value) {
      events.push(this === Subject, value);
      return Subject;
    };
    const initialY = 2;`;
    const members = `static execute() {
      const receiver = {method(value) { events.push(this === receiver, value); return Subject; }};
      return [receiver?.method<number>(3).#y, this?.#x<number>(4).#y, events];
    }`;
    const result = await comparePrivateReferences(runtime, {
      setup,
      members,
      nativeMembers: members.replaceAll("<number>", ""),
    });
    assert.deepEqual(result, [2, 2, [true, 3, true, 4]]);
  });

  test(`${implementation} grouped optional call roots retain references across public and private members`, async () => {
    const result = await comparePrivateReferences(runtime, {
      setup: `const initialX = function (value) {
        events.push(this === Subject, value);
        return Subject;
      };
      const initialY = 2;`,
      members: `static #native(value) { events.push(this === Subject, value); return Subject; }
      static execute() {
        const receiver = {
          get factory() {
            events.push("get");
            return function (value) {events.push(this === receiver, value); return Subject;};
          },
        };
        const skip = null;
        const values = [
          (receiver.factory)?.(1).#y,
          ((receiver["factory"]))?.(2).#y,
          (receiver?.factory)?.(3).#y,
          (this.#x)?.(4).#y,
          ((this?.#x))?.(5).#y,
          (this.#native)?.(6).#y,
          (skip?.factory)?.(events.push("skipped")).#y,
        ];
        try { (skip?.factory).missing?.().#y; } catch (error) { values.push(error.name); }
        return [values, events];
      }`,
    });
    assert.deepEqual(result, [
      [2, 2, 2, 2, 2, 2, undefined, "TypeError"],
      ["get", true, 1, "get", true, 2, "get", true, 3, true, 4, true, 5, true, 6],
    ]);
  });

  test(`${implementation} private optional chain prefixes preserve direct eval and comma GetValue`, async () => {
    const result = await comparePrivateReferences(runtime, {
      members: `static execute() {
        const local = this;
        const receiver = {factory() {"use strict"; events.push(this === undefined); return Subject;}};
        return [eval("local")?.#x, (eval)("local")?.#y,
          (0, receiver.factory)?.().#x, events];
      }`,
    });
    assert.deepEqual(result, [1, 2, 1, [true]]);
  });
}
