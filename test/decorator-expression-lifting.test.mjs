import assert from "node:assert/strict";
import test from "node:test";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {runInNewContext} from "node:vm";
import {build} from "esbuild";
import ts from "typescript-5.9-oracle";

assert.equal(ts.version, "5.9.3", "decorator runtime oracle is pinned to TypeScript 5.9.3");

const {outputFiles} = await build({
  stdin: {
    contents: `export {parse} from "./parser/index";
      export * from "./util/decoratorExpressionLifting";`,
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)),
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const {parse, createDecoratorExpressionLiftingPlan, emitDecoratorExpressionLifting,
  createDecoratorExpressionLiftingAnchors, emitDecoratorExpressionAnchor,
  DecoratorExpressionLiftingError} = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);
const runtimeBuild = await build({
  entryPoints: [fileURLToPath(new URL("../src/index.ts", import.meta.url))],
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "es2022",
  write: false,
  define: {"import.meta.use": "__sucraseUse"},
  banner: {js: "const __sucraseUse = () => ({})"},
});
const runtimeModule = {exports: {}};
new Function("module", "exports", "require", runtimeBuild.outputFiles[0].text)(
  runtimeModule,
  runtimeModule.exports,
  createRequire(fileURLToPath(new URL("../package.json", import.meta.url))),
);
const {transform: transformWithSucrase} = runtimeModule.exports;

function transform(source) {
  const file = parse(source, false, true, false);
  const start = source.indexOf("/*lift*/") + "/*lift*/".length;
  const end = source.indexOf("/*end*/");
  const startToken = file.tokens.findIndex((token) => token.start >= start);
  const endToken = file.tokens.findIndex((token) => token.start >= end);
  const targets = file.decoratedClasses.filter((record) =>
    record.startToken >= startToken && record.endToken <= endToken,
  );
  assert.ok(targets.length > 0);
  const plan = createDecoratorExpressionLiftingPlan(file.tokens, {startToken, endToken}, targets);
  const lifted = emitDecoratorExpressionLifting(plan, createEmitter(source, file, targets));
  const anchor = source.indexOf("/*anchor*/");
  assert.notEqual(anchor, -1);
  return {
    code: source.slice(0, anchor) + flatten(lifted.statements) + source.slice(anchor, start) +
      flatten(lifted.expression) + source.slice(end),
    lifted,
  };
}

function createEmitter(source, file, targets) {
  let nextName = 0;
  const claimName = (hint) => `${hint}${nextName++}`;
  const read = (start, end) => source.slice(file.tokens[start].start, file.tokens[end - 1].end);
  const capture = (startToken, endToken) => ({code: read(startToken, endToken), startToken, endToken});
  return {
    capture,
    claimName,
    tokenText: (index) => read(index, index + 1),
    emitTarget(range, result) {
      const record = targets.find((target) => target.startToken === range.startToken);
      const name = record.nameToken === null ? claimName("_inner") : read(record.nameToken, record.nameToken + 1);
      const decorators = record.decorators.map((record) => read(record.expressionStartToken, record.expressionEndToken));
      const state = claimName("_state");
      const classDecorators = claimName("_decorators");
      const classBody = record.nameToken === null ? read(record.classToken, record.classEndToken) :
        `class ${source.slice(file.tokens[record.nameToken].end, file.tokens[record.classEndToken - 1].end)}`;
      return [
        `{const ${classDecorators}=[${decorators.join(",")}];{let ${state};`,
        `const ${name}=(${state}=__apply(${record.nameToken === null ? '""' : JSON.stringify(name)},${classDecorators},`,
        {code: classBody, startToken: record.classToken, endToken: record.classEndToken},
        `)).final;__initialize(${state});${result}=${name};}}`,
      ];
    },
    invoke(callee, receiver, args) {
      return ["Reflect.apply(", ...callee, ",", ...receiver, ",[", ...args.flatMap((arg, index) =>
        index === 0 ? arg : [",", ...arg],
      ), "])"];
    },
    invokeArray: (callee, receiver, args) => ["Reflect.apply(", ...callee, ",", ...receiver, ",", ...args, ")"],
    constructArray: (callee, args) => ["Reflect.construct(", ...callee, ",", ...args, ")"],
    appendArguments: (target, values) => ["__appendDecoratorArguments(", ...target, ",", ...values, ")"],
    toPropertyKey: (value) => ["__toDecoratorPropertyKey(", ...value, ")"],
    directEval: (args) => ["eval(", ...args.flatMap((arg, index) => index === 0 ? arg : [",", ...arg]), ")"],
  };
}

function flatten(fragments) {
  return fragments.map((fragment) => typeof fragment === "string" ? fragment : fragment.code).join("");
}

function transformAnchored(source) {
  const file = parse(source, false, true, false);
  const targets = file.decoratedClasses;
  const anchors = createDecoratorExpressionLiftingAnchors(file.tokens, file.expressionOwners, targets, source);
  assert.ok(anchors.size > 0);
  const emitter = createEmitter(source, file, targets);
  let output = source;
  for (const anchor of [...anchors.values()].sort((left, right) => right.startToken - left.startToken)) {
    const code = emitDecoratorExpressionAnchor(anchor, emitter);
    output = output.slice(0, file.tokens[anchor.startToken].start) + flatten(code) +
      output.slice(file.tokens[anchor.endToken - 1].end);
  }
  return output;
}

function transformWithAnchors(source) {
  return transformWithSucrase(source, {transforms: []}).code;
}

function executeTransformed(source) {
  const code = transformWithAnchors(source);
  try {
    const result = runInNewContext(`${code}\nglobalThis.result`, {}, {timeout: 1000});
    return JSON.parse(JSON.stringify(result));
  } catch (error) {
    error.message += `\nGenerated code:\n${code}`;
    throw error;
  }
}

const runtime = `
  function __appendDecoratorArguments(target, values) {
    const offset=target.length;const length=values.length;
    for(let index=0;index<length;index++) Object.defineProperty(target,offset+index,{value:values[index],configurable:true,enumerable:true,writable:true});
    return target;
  }
  function __toDecoratorPropertyKey(value) {return Reflect.ownKeys({[value]:0})[0];}
  function __apply(name, decorators, original) {
    Object.defineProperty(original,"name",{value:name,configurable:true});
    let final = original;
    const initializers = [];
    for (const decorate of decorators.slice().reverse()) {
      final = decorate(final, {addInitializer(callback) {initializers.push(callback);}}) ?? final;
    }
    return {final, initializers};
  }
  function __initialize(state) {
    for (const initialize of state.initializers) initialize.call(state.final);
  }
  function identity(value) {return value;}
`;

async function execute(source, lower = true) {
  const code = lower ? transform(source).code : source;
  try {
    const result = runInNewContext(`${runtime}${code}`, {setTimeout});
    const value = await result;
    return JSON.parse(JSON.stringify(value));
  } catch (error) {
    error.message += `\nGenerated code:\n${code}`;
    throw error;
  }
}

async function differential(expression, setup = "", inspect = "answer") {
  const source = `(() => {const events=[];${setup}
    /*anchor*/const answer=/*lift*/${expression}/*end*/;
    return {events,value:${inspect}};
  })()`;
  const native = source.replaceAll("@identity ", "");
  const expected = await execute(native, false);
  const actual = await execute(source);
  assert.deepEqual(actual, expected);
  return actual;
}

async function assertOptionalConformance(source, expected, label) {
  assert.deepEqual(await execute(source.replaceAll("@identity ", ""), false), expected, `${label}: native`);
  const compiled = ts.transpileModule(source, {
    fileName: "decorator-optional.ts",
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.None,
      experimentalDecorators: false,
      useDefineForClassFields: true,
    },
  });
  assert.deepEqual((compiled.diagnostics ?? []).filter((diagnostic) =>
    diagnostic.category === ts.DiagnosticCategory.Error,
  ), [], `${label}: TypeScript diagnostics`);
  assert.deepEqual(await execute(compiled.outputText, false), expected, `${label}: TypeScript`);
  assert.deepEqual(await execute(source), expected, `${label}: lifting`);
  assert.deepEqual(await execute(transformWithAnchors(source), false), expected, `${label}: public transform`);
}

async function optionalDifferential(
  label,
  expression,
  setup,
  expected,
  inspect = 'answer===undefined?"<undefined>":answer',
) {
  const source = `(() => {"use strict";const events=[];const sentinel={};
    function identity(value){return value;}${setup}
    try {
      /*anchor*/const answer=/*lift*/${expression}/*end*/;
      return {events,value:${inspect}};
    } catch(error) {
      return {events,error:{name:error?.name??null,sentinel:error===sentinel}};
    }
  })()`;
  await assertOptionalConformance(source, expected, label);
}

test("keeps lexical this, arguments and new.target in the enclosing async scope", async () => {
  const source = `
    (async function main() {
      const receiver=this;const args=arguments;const target=new.target;const events=[];
      const C="outer";
      async function evaluate(label,value) {events.push(label);return value;}
      /*anchor*/const answer=/*lift*/
        @(await evaluate((events.push(this===receiver,args===arguments,target===new.target),"decorator"),(value,context)=>{
          events.push(C);context.addInitializer(function(){events.push(this===answerCheck);});
          answerCheck=class Replacement extends value {};return answerCheck;
        })) class C extends (await evaluate((events.push(this===receiver,args===arguments,target===new.target),"heritage"),Object)) {
          [(events.push(this===receiver,args===arguments,target===new.target),await evaluate("key","method"))]() {
            return eval("C");
          }
        }
      /*end*/;
      const instance=new answer();
      return {events,self:instance.method()===answer};
    }).call({})
  `;
  const actual = await execute(`let answerCheck;${source}`);
  assert.deepEqual(actual, {
    events: [true,true,true,"decorator",true,true,true,"heritage",true,true,true,"key","outer",true],
    self: true,
  });
});

test("real class binding preserves direct eval TDZ, lazy closures and immutable writes", async () => {
  const source = `(() => {
    const C="outer";const events=[];let thunk;
    function replace(value,context) {
      for(const method of ["read","write"]) {
        try {value.prototype[method]();}catch(error){events.push(method+":"+error.name);}
      }
      thunk=value.prototype.capture();
      context.addInitializer(function(){events.push(thunk()===this);});
      return class Replacement extends value {};
    }
    /*anchor*/const answer=/*lift*/@replace class C extends
      ((()=>{try{C;}catch(error){events.push("heritage:"+error.name);}})(),Object) {
      read(){return eval("C");}
      capture(){return eval("()=>C");}
      write(){return eval("C=42");}
    }/*end*/;
    try{new answer().write();}catch(error){events.push("write:"+error.name);}
    return {events,self:new answer().read()===answer,closure:thunk()===answer,outer:C};
  })()`;
  assert.deepEqual(await execute(source), {
    events: ["heritage:ReferenceError", "read:ReferenceError", "write:ReferenceError", true, "write:TypeError"],
    self: true,
    closure: true,
    outer: "outer",
  });
});

test("generator suspension and repeated evaluations keep independent class bindings", async () => {
  const source = `(() => {
    const events=[];
    function* main(){
      for(let index=0;index<2;index++) {
        /*anchor*/const answer=/*lift*/@(yield "decorator:"+index) class C extends (yield "heritage:"+index) {
          [yield "key:"+index](){return [index,eval("C")];}
        }/*end*/;
        events.push(answer);
      }
    }
    const iterator=main();const yielded=[];
    for(let index=0;index<2;index++) {
      yielded.push(iterator.next(index===0?undefined:"method").value);
      yielded.push(iterator.next(identity).value);
      yielded.push(iterator.next(Object).value);
    }
    iterator.next("method");
    return {yielded,results:events.map(C=>{const [index,self]=new C().method();return [index,self===C];})};
  })()`;
  assert.deepEqual(await execute(source), {
    yielded: ["decorator:0", "heritage:0", "key:0", "decorator:1", "heritage:1", "key:1"],
    results: [[0, true], [1, true]],
  });
});

test("statement anchors retain declaration scope, multiple declarator order and branch ownership", async () => {
  const source = `(() => {
    const events=[];
    function check(label, read) {
      try{events.push([label,read()]);}catch(error){events.push([label,error.name]);}
    }
    const first=(check("last-before",()=>last),1),
      Class=@identity class C extends (check("first",()=>first),check("self",()=>Class),Object) {},
      last=(events.push(["class",Class.name]),3);
    if(false) var skipped=@identity class Skipped {};
    if(true) var taken=@identity class Taken {}; else events.push("wrong");
    return {events,values:[first,Class.name,last,typeof skipped,taken.name]};
  })()`;
  const actual = await execute(transformAnchored(source), false);
  assert.deepEqual(actual, {
    events:[["last-before","ReferenceError"],["first",1],["self","ReferenceError"],["class","C"]],
    values:[1,"C",3,"undefined","Taken"],
  });
});

test("statement anchors retain concise arrow, return, throw and conditional evaluation", async () => {
  const source = `(async function main() {
    const events=[];
    const outer=this;
    const make=async()=>@identity class C extends (await Promise.resolve(Object)) {
      method(){return [this instanceof C,outer===mainReceiver];}
    };
    function result(){return @identity class Returned {};}
    function fail(){throw @identity class Thrown {};}
    if((events.push("test"),@identity class Condition {})) events.push("then"); else events.push("wrong");
    try{fail();}catch(error){events.push(error.name);}
    const Class=await make();
    return {events,result:result().name,method:new Class().method()};
  }).call(mainReceiver)`;
  assert.deepEqual(await execute(`const mainReceiver={};${transformAnchored(source)}`, false), {
    events:["test","then","Thrown"],result:"Returned",method:[true,true],
  });
});

test("while anchors reevaluate lifted tests across labeled continue", async () => {
  const source = `(() => {
    let index=0;const events=[];const classes=[];
    loop:while(index<3&&(@identity class C extends (events.push(index),Object) {
      value(){return [index,eval("C")===classes[index]];}
    })) {
      index++;
      if(index<3) continue loop;
      break;
    }
    return {events,index};
  })()`;
  assert.deepEqual(await execute(transformAnchored(source), false), {events:[0,1,2],index:3});
});

test("class heritage and computed keys preserve lexical evaluation context", () => {
  const source = `
    function identity(value) { return value; }
    function ConstructedAs() {}
    function create(...values) {
      const receiver = this;
      const args = arguments;
      const events = [];
        const Subject = class extends (
          events.push("heritage"),
          events.push([this === receiver, arguments === args, new.target === ConstructedAs]),
          @identity class Base {}
        ) {
        [(
          events.push([this === receiver, arguments === args, new.target === ConstructedAs]),
          @identity class Key {},
          events.push("key-end"),
          "method"
        )]() {}
      };
      globalThis.result = {
        events,
        keys: Reflect.ownKeys(Subject.prototype),
        instance: new Subject() instanceof Subject,
      };
    }
    Reflect.construct(create, [1, 2], ConstructedAs);
  `;
  const expected = runInNewContext(`${source.replaceAll("@identity ", "")}\nglobalThis.result`, {}, {timeout: 1000});
  const actual = executeTransformed(source);
  assert.deepEqual(actual, JSON.parse(JSON.stringify(expected)));
  assert.deepEqual(actual.events, ["heritage", [true, true, true], [true, true, true], "key-end"]);

  const superSource = `
    function identity(value) { return value; }
    const events = [];
    class Parent {
      static get heritage() { events.push(this === Child); return Object; }
    }
    class Child extends Parent {
      create() {
        return class Subject extends (super.heritage, @identity class Base {}) {};
      }
    }
    new Child().create();
    globalThis.result = events;
  `;
  const expectedSuper = runInNewContext(
    `${superSource.replaceAll("@identity ", "")}\nglobalThis.result`, {}, {timeout: 1000},
  );
  assert.deepEqual(executeTransformed(superSource), JSON.parse(JSON.stringify(expectedSuper)));
});

test("class header lifting rejects suspension and direct eval", () => {
  for (const source of [
    `async function create() {
      return class extends (await Promise.resolve(Object), @identity class Base {}) {};
    }`,
    `function* create() {
      return class { [(yield "key", @identity class Base {}, "method")]() {} };
    }`,
    `function create() {
      return class extends (eval("Object"), @identity class Base {}) {};
    }`,
  ]) {
    assert.throws(() => transformWithAnchors(source), (error) =>
      error instanceof Error && error.name === "DecoratorExpressionLiftingError", source);
  }
});

test("preserves expression evaluation and short-circuit branches", async () => {
  for (const expression of [
    `(events.push("first"),(@identity class C {}),events.push("last"))`,
    `(events.push("left"),3)+typeof (@identity class C {})`,
    `false&&(@identity class C {})`,
    `true||(@identity class C {})`,
    `null??(@identity class C {}).name`,
    `true?(@identity class C {}).name:events.push("wrong")`,
    `false?events.push("wrong"):(@identity class C {}).name`,
    `true?false?events.push("wrong"):(@identity class C {}).name:"wrong"`,
    `1+-typeof (@identity class C {})`,
    `[,events.push("before"),(@identity class C {}).name,,events.push("after"),]`,
  ]) {
    await differential(expression);
  }
});

test("optional sibling expressions preserve getters, branch selection and coercion", async () => {
  const nullish = `maybe?.x ?? (@identity class C extends (events.push("class"),Object) {}).name`;
  const and = `maybe?.x && (@identity class C extends (events.push("class"),Object) {}).name`;
  const conditional = `flag?maybe?.x:(@identity class C extends (events.push("class"),Object) {}).name`;
  const binary = `maybe?.x + (@identity class C extends (events.push("class"),Object) {
    static [Symbol.toPrimitive](){events.push("class-coerce");return "class";}
  })`;
  const getter = `const maybe={get x(){events.push("get");return "kept";}};`;
  for (const [expression, setup, expected] of [
    [nullish, `const maybe=null;`, {events:["class"],value:"C"}],
    [nullish, getter, {events:["get"],value:"kept"}],
    [and, getter, {events:["get","class"],value:"C"}],
    [and, `const maybe={get x(){events.push("get");return false;}};`, {events:["get"],value:false}],
    [conditional, `${getter}const flag=true;`, {events:["get"],value:"kept"}],
    [conditional, `${getter}const flag=false;`, {events:["class"],value:"C"}],
    [binary, `const maybe={get x(){events.push("get");return {
      [Symbol.toPrimitive](){events.push("left-coerce");return 7;}
    };}};`, {events:["get","class","left-coerce","class-coerce"],value:"7class"}],
  ]) {
    assert.deepEqual(await differential(expression, setup), expected, expression);
    assert.deepEqual(executeTransformed(`
      const events=[];function identity(value){return value;}${setup}
      const answer=${expression};globalThis.result={events,value:answer};
    `), expected, expression);
  }
});

test("optional member and call chains preserve getters, receivers and nullish checks", async () => {
  const target = `@identity class C extends (events.push("class"),Object) {}`;
  const member = `receiver?.method(events.push("arg"),${target})`;
  const call = `receiver.method?.(events.push("arg"),${target})`;
  const receiver = `const receiver={get method(){events.push("get");return function(first,Class){
    events.push(this===receiver);return Class.name;
  };}};`;
  for (const [label, expression, setup, expected] of [
    ["null member base", member, `const receiver=null;`, {events:[],value:"<undefined>"}],
    ["member call", member, receiver, {events:["get","arg","class",true],value:"C"}],
    ["null optional callee", call, `const receiver={get method(){events.push("get");return null;}};`,
      {events:["get"],value:"<undefined>"}],
    ["optional call", call, receiver, {events:["get","arg","class",true],value:"C"}],
    ["parenthesized optional call", `(receiver?.method)?.(events.push("arg"),${target})`, receiver,
      {events:["get","arg","class",true],value:"C"}],
    ["bare optional call", `callable?.(${target})`,
      `function callable(Class){events.push(this===undefined);return Class.name;}`,
      {events:["class",true],value:"C"}],
    ["decorated chain base", `(@identity class Base extends (events.push("class"),Object) {
      static get value(){events.push(this.name);return 42;}
    })?.value`, "", {events:["class","Base"],value:42}],
    ["binary ancestor", `1+receiver?.method(${target})`, `const receiver={method(){return 2;}};`,
      {events:["class"],value:3}],
    ["conditional ancestor", `flag?receiver?.method(${target}):null`, `const flag=false;const receiver=null;`,
      {events:[],value:null}],
    ["unary ancestor", `!receiver?.method(${target})`, `const receiver=null;`, {events:[],value:true}],
  ]) {
    await optionalDifferential(label, expression, setup, expected);
  }
});

test("optional computed chains coerce keys and evaluate multiple targets only in taken segments", async () => {
  const computed = `receiver?.[key](@identity class C extends (events.push("class"),Object) {})`;
  const keySetup = `const key={[Symbol.toPrimitive](hint){events.push("key:"+hint);return "method";}};`;
  const receiver = `const receiver={get method(){events.push("get");return function(Class){
    events.push(this===receiver);return Class.name;
  };}};`;
  const key = `(@identity class Key extends (events.push("key-class"),Object) {
    static [Symbol.toPrimitive](hint){events.push("coerce:"+hint);return "method";}
  })`;
  const target = `@identity class Arg extends (events.push("arg-class"),Object) {}`;
  for (const [label, expression, setup, expected] of [
    ["skipped computed call", computed, `${keySetup}const receiver=null;`, {events:[],value:"<undefined>"}],
    ["computed call", computed, `${keySetup}${receiver}`,
      {events:["key:string","get","class",true],value:"C"}],
    ["skipped decorated key", `receiver?.[${key}]`, `const receiver=null;`, {events:[],value:"<undefined>"}],
    ["decorated key", `receiver?.[${key}]`, `const receiver={get method(){events.push("get");return 23;}};`,
      {events:["key-class","coerce:string","get"],value:23}],
    ["skipped multiple targets", `receiver?.[${key}](${target})`, `const receiver=null;`,
      {events:[],value:"<undefined>"}],
    ["multiple targets", `receiver?.[${key}](${target})`, receiver,
      {events:["key-class","coerce:string","get","arg-class",true],value:"Arg"}],
    ["second optional segment", `receiver?.method(${target})?.[${key}]`,
      `const receiver={method(){events.push(this===receiver);return null;}};`,
      {events:["arg-class",true],value:"<undefined>"}],
  ]) {
    await optionalDifferential(label, expression, setup, expected);
  }
});

test("parentheses terminate optional chains without discarding member call receivers", async () => {
  const key = `(@identity class Key extends (events.push("class"),Object) {}).name`;
  const target = `@identity class Arg extends (events.push("class"),Object) {}`;
  const failure = {events:["class"],error:{name:"TypeError",sentinel:false}};
  for (const [label, expression, setup, expected] of [
    ["continuous computed access", `receiver?.child[${key}]`, `const receiver=null;`,
      {events:[],value:"<undefined>"}],
    ["parenthesized computed access", `(receiver?.child)[${key}]`, `const receiver=null;`, failure],
    ["continuous call", `receiver?.method(${target})`, `const receiver=null;`, {events:[],value:"<undefined>"}],
    ["parenthesized call", `(receiver?.method)(${target})`, `const receiver=null;`, failure],
    ["parenthesized receiver", `(receiver?.method)(${target})`,
      `const receiver={get method(){events.push("get");return function(Class){
        events.push(this===receiver);return Class.name;
      };}};`, {events:["get","class",true],value:"Arg"}],
  ]) {
    await optionalDifferential(label, expression, setup, expected);
  }
});

test("delete optional chains preserve property references without invoking getters", async () => {
  const key = `(@identity class Key extends (events.push("class"),Object) {
    static [Symbol.toPrimitive](hint){events.push("coerce:"+hint);return "value";}
  })`;
  for (const [label, expression, setup, expected, inspect] of [
    ["null delete", `delete receiver?.[${key}]`, `const receiver=null;`, {events:[],value:true}, "answer"],
    ["accessor delete", `delete receiver?.[${key}]`,
      `const receiver={get value(){events.push("get");throw sentinel;}};`,
      {events:["class","coerce:string"],value:[true,false]}, '[answer,Object.hasOwn(receiver,"value")]'],
    ["proxy delete", `delete receiver?.[${key}]`,
      `const receiver=new Proxy({value:23},{get(){events.push("get");throw sentinel;},
        deleteProperty(target,key){events.push("delete:"+key);return Reflect.deleteProperty(target,key);}});`,
      {events:["class","coerce:string","delete:value"],value:true}, "answer"],
  ]) {
    await optionalDifferential(label, expression, setup, expected, inspect);
  }
});

test("optional chains retain throw identities and skip only nullish evaluation", async () => {
  const target = `@identity class C extends (events.push("class"),Object) {}`;
  const member = `receiver?.method(events.push("arg"),${target})`;
  const call = `receiver.method?.(events.push("arg"),${target})`;
  const throwing = `receiver?.method(@identity class C extends (events.push("class"),(()=>{throw sentinel;})()) {})`;
  for (const [label, expression, setup, expected] of [
    ["getter throw", member, `const receiver={get method(){events.push("get");throw sentinel;}};`,
      {events:["get"],error:{name:null,sentinel:true}}],
    ["null nonoptional callee", member, `const receiver={get method(){events.push("get");return null;}};`,
      {events:["get","arg","class"],error:{name:"TypeError",sentinel:false}}],
    ["noncallable optional callee", call, `const receiver={get method(){events.push("get");return 23;}};`,
      {events:["get","arg","class"],error:{name:"TypeError",sentinel:false}}],
    ["falsy optional callee", call, `const receiver={method:0};`,
      {events:["arg","class"],error:{name:"TypeError",sentinel:false}}],
    ["falsy optional base", member, `const receiver=0;`,
      {events:["arg","class"],error:{name:"TypeError",sentinel:false}}],
    ["skipped throwing class", throwing, `const receiver=null;`, {events:[],value:"<undefined>"}],
    ["throwing class", throwing, `const receiver={get method(){events.push("get");return ()=>{};}};`,
      {events:["get","class"],error:{name:null,sentinel:true}}],
  ]) {
    await optionalDifferential(label, expression, setup, expected);
  }
});

test("optional eval is indirect and optional spreads preserve iterator evaluation", async () => {
  await optionalDifferential("indirect optional eval", `eval?.("marker",@identity class C extends (events.push("class"),Object) {})`,
    `globalThis.marker="global";const marker="local";`, {events:["class"],value:"global"});
  const expression = `receiver?.method(...iterable,@identity class C extends (events.push("class"),Object) {})`;
  const iterable = `const iterable={*[Symbol.iterator](){events.push("start");yield 1;yield 2;events.push("end");}};`;
  await optionalDifferential("skipped optional spread", expression, `${iterable}const receiver=null;`,
    {events:[],value:"<undefined>"});
  await optionalDifferential("optional spread", expression, `${iterable}
    const receiver={get method(){events.push("get");return function(...values){
      events.push(this===receiver);return [values[0],values[1],values[2].name];
    };}};`, {events:["get","start","end","class",true],value:[1,2,"C"]});
});

test("optional chains keep await and yield in their enclosing lexical scopes", async () => {
  const awaited = (skipped) => `(async function main(){
    const events=[];const outer=this;const args=arguments;function identity(value){return value;}
    const receiver=${skipped ? "null" : `{get method(){events.push("get");return function(Class){
      events.push(this===receiver);return arguments[1].name;
    };}}`};
    /*anchor*/const answer=/*lift*/receiver?.method(
      await (events.push(this===outer,args===arguments,new.target===undefined,"await"),Promise.resolve(1)),
      @identity class C extends (events.push("class"),Object) {})/*end*/;
    return {events,value:answer===undefined?"<undefined>":answer};
  }).call({})`;
  await assertOptionalConformance(awaited(true), {events:[],value:"<undefined>"}, "skipped optional await");
  await assertOptionalConformance(awaited(false), {events:["get",true,true,true,"await","class",true],value:"C"}, "optional await");

  const yielded = (skipped) => `(() => {
    const events=[];const outer={};function identity(value){return value;}
    function* main(){
      const receiver=${skipped ? "null" : `{get method(){events.push("get");return function(Class){
        events.push(this===receiver);return arguments[1].name;
      };}}`};
      /*anchor*/const answer=/*lift*/receiver?.method(
        (events.push(this===outer,arguments[0]==="arg",new.target===undefined),yield "argument"),
        @identity class C extends (events.push("class"),Object) {})/*end*/;
      return answer===undefined?"<undefined>":answer;
    }
    const iterator=main.call(outer,"arg");const first=iterator.next();
    events.push([first.value,first.done]);
    if(first.done)return {events,value:first.value};
    const last=iterator.next(Object);return {events,value:last.value,done:last.done};
  })()`;
  await assertOptionalConformance(yielded(true), {events:[["<undefined>",true]],value:"<undefined>"}, "skipped optional yield");
  await assertOptionalConformance(yielded(false), {
    events:["get",true,true,true,["argument",false],"class",true],value:"C",done:true,
  }, "optional yield");
});

test("TypeScript non-null assertions preserve continuous optional chain boundaries", () => {
  const target = `@identity class C extends (events.push("class"),Object) {}`;
  for (const [expression, inspect, nullishThrows] of [
    [`receiver?.method!(${target})`, 'answer===undefined?"<undefined>":answer.name', false],
    [`receiver?.method(${target})!.name`, 'answer===undefined?"<undefined>":answer', false],
    [`(receiver?.method)!(${target})`, 'answer.name', true],
    [`(receiver?.method)!?.(${target})`, 'answer===undefined?"<undefined>":answer.name', false],
  ]) {
    for (const skipped of [false, true]) {
      const source = `(() => {const events=[];function identity(value){return value;}
        const receiver=${skipped ? "null" : `{get method(){events.push("get");return function(Class){
          events.push(this===receiver);return Class;
        };}}`};
        try {const answer=${expression};return {events,value:${inspect}};}
        catch(error){return {events,error:error.name};}
      })()`;
      const expected = skipped ? nullishThrows ? {events:["class"],error:"TypeError"} :
        {events:[],value:"<undefined>"} : {events:["get","class",true],value:"C"};
      const compiled = ts.transpileModule(source, {
        fileName:"decorator-optional-types.ts", reportDiagnostics:true,
        compilerOptions:{target:ts.ScriptTarget.ES2022,experimentalDecorators:false},
      });
      assert.deepEqual((compiled.diagnostics ?? []).filter((diagnostic) =>
        diagnostic.category === ts.DiagnosticCategory.Error,
      ), [], expression);
      const oracle = runInNewContext(compiled.outputText, {}, {timeout:1000});
      assert.deepEqual(JSON.parse(JSON.stringify(oracle)), expected, `${expression}: TypeScript`);
      const native = source.replaceAll("@identity ", "").replaceAll("!", "");
      assert.deepEqual(JSON.parse(JSON.stringify(runInNewContext(native, {}, {timeout:1000}))), expected,
        `${expression}: native`);
      const actual = transformWithSucrase(source, {transforms:["typescript"]}).code;
      assert.deepEqual(JSON.parse(JSON.stringify(runInNewContext(actual, {}, {timeout:1000}))), expected,
        `${expression}: public transform`);
    }
  }
});

test("dynamic imports remain atomic optional chain bases and retain promise receivers", async () => {
  const specifier = JSON.stringify("data:text/javascript,export const value=42");
  const key = `(@identity class then extends (events.push("class"),Object) {}).name`;
  for (const [expression, expected] of [
    [`import((events.push("import"),${specifier}))?.[${key}]`,
      {events:["import","class"],value:"function"}],
    [`import((events.push("import"),${specifier}))?.[${key}](namespace=>{
      events.push("then");return namespace.value;
    })`, {events:["import","class","then"],value:42}],
    [`import((events.push("import"),${specifier}),(events.push("options"),{}))?.[${key}](namespace=>{
      events.push("then");return namespace.value;
    })`, {events:["import","options","class","then"],value:42}],
  ]) {
    const source = `const observed=(async () => {
      const events=[];function identity(value){return value;}
      /*anchor*/const answer=/*lift*/${expression}/*end*/;
      return {events,value:typeof answer==="function"?typeof answer:await answer};
    })();`;
    const executeImport = async (code) => JSON.parse(JSON.stringify(await new Function(
      `${runtime}${code}\nreturn observed;`,
    )()));
    assert.deepEqual(await executeImport(source.replaceAll("@identity ", "")), expected, "native");
    const compiled = ts.transpileModule(source, {
      fileName:"decorator-optional-import.ts",reportDiagnostics:true,
      compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,experimentalDecorators:false},
    });
    assert.deepEqual((compiled.diagnostics ?? []).filter((diagnostic) =>
      diagnostic.category === ts.DiagnosticCategory.Error,
    ), [], "TypeScript diagnostics");
    assert.deepEqual(await executeImport(compiled.outputText), expected, "TypeScript");
    assert.deepEqual(await executeImport(transform(source).code), expected, "lifting");
    assert.deepEqual(await executeImport(transformWithAnchors(source)), expected, "public transform");
  }
  for (const expression of [
    `import((@identity class C {}).name)?.then`,
    `import((@identity class C {}))?.name`,
    `(import((@identity class C {})))?.name`,
    `(import((@identity class C {}))).then?.(value=>value)`,
  ]) {
    const unsupported = `/*anchor*/const answer=/*lift*/${expression}/*end*/;`;
    assert.throws(() => transform(unsupported), /decorated dynamic import arguments/);
    assert.throws(() => transformWithAnchors(unsupported), /decorated dynamic import arguments/);
  }
});

test("object literals preserve computed-key coercion, source order, and inferred names", async () => {
  const source = `(() => {
    const events=[];const key={ [Symbol.toPrimitive](hint){events.push("key:"+hint);return "named";} };
    const value={ [key]: @identity class {} };
    return {events,name:value.named.name};
  })()`;
  assert.deepEqual(await execute(transformAnchored(source), false), {
    events:["key:string"],name:"",
  });
  await differential(`({first:@identity class First {},second:@identity class Second {}})`, "", "[answer.first.name,answer.second.name]");
});

test("array, call, and construct spreads preserve iterator order and intrinsic calls", async () => {
  const source = `(() => {
    const events=[];const iterable={*[Symbol.iterator](){events.push("start");yield 1;yield 2;events.push("end");}};
    function collect(...values){return [this===receiver,...values];}const receiver={collect};
    const values=[0,...iterable,@identity class C {},3];
    const called=receiver.collect(...iterable,@identity class D {});
    class Target{constructor(...args){this.args=args;}}
    const constructed=new Target(...iterable,@identity class E {});
    return {events,values:values.slice(0,3),names:[values[3].name,called.at(-1).name,constructed.args.at(-1).name],called:called.slice(0,-1),constructed:constructed.args.slice(0,-1)};
  })()`;
  assert.deepEqual(await execute(transformAnchored(source), false), {
    events:["start","end","start","end","start","end"],
    values:[0,1,2],names:["C","D","E"],called:[true,1,2],constructed:[1,2],
  });
});

test("direct eval remains syntactically direct at lifted call anchors", async () => {
  const source = `(() => {
    const C="outer";let thunk;
    const values=eval("[C,(()=>C)]",@identity class Decorated {});
    return {outer:C,first:values[0],second:values[1]()};
  })()`;
  assert.deepEqual(await execute(transformAnchored(source), false), {
    outer:"outer",first:"outer",second:"outer",
  });
});

test("snapshots callee value, receiver and preceding arguments before class evaluation", async () => {
  const result = await differential(
    `object.method(events.push("first"),@identity class C extends (events.push("class"),object.method=()=>"wrong",Object) {})`,
    `const object={get method(){events.push("get");return function(first,Class){events.push(this===object);return [first,Class.name];};},set method(value){events.push("set");}};`,
  );
  assert.deepEqual(result, {events: ["get", "first", "class", "set", true], value: [2, "C"]});
  await differential(
    `(object.method)(@identity class C {})`,
    `const object={method(Class){return [this===object,Class.name];}};`,
  );
  await differential(
    `(0,object.method)(@identity class C {})`,
    `const object={method(Class){return [this===object,Class.name];}};`,
  );
});

test("preserves super callee receiver and private member calls", async () => {
  const source = `(() => {
    class Parent {method(Class){return [this.value,Class.name];}}
    class Child extends Parent {
      value=42;#method(Class){return [this.value,Class.name];}
      run(){/*anchor*/const answer=/*lift*/super.method(@identity class C {})/*end*/;return answer;}
    }
    return new Child().run();
  })()`;
  assert.deepEqual(await execute(source), [42, "C"]);
  const privateSource = source.replace("super.method(@identity", "this.#method(@identity");
  assert.deepEqual(await execute(privateSource), [42, "C"]);
});

test("computed super references preserve this binding, mutable bases and delete boundaries", async () => {
  const key = `(@identity class Target extends (events.push("class"),Object) {}).name`;
  for (const initialized of [false, true]) {
    for (const [expression, before, after] of [
      [`super[${key}](37)`, ["ReferenceError"], ["class","owner",37]],
      [`super[${key}]?.(37)`, ["ReferenceError"], ["class","owner",37]],
      [`delete super[${key}]`, ["class","ReferenceError"], ["class","ReferenceError"]],
      [`delete (super[${key}])`, ["class","ReferenceError"], ["class","ReferenceError"]],
      [`delete super[${key}]?.tail`, ["ReferenceError"], ["class",true]],
    ]) {
      const source = `(() => {
        const events=[];function identity(value){return value;}
        class Parent {Target(value){events.push(this.tag);return value;}}
        class Child extends Parent {constructor(){
          ${initialized ? 'super();this.tag="owner";' : ""}
          try {
            /*anchor*/const answer=/*lift*/${expression}/*end*/;
            events.push(answer===undefined?"<undefined>":answer);
          }catch(error){events.push(error.name);}
          ${initialized ? "" : "super();"}
        }}
        new Child();return events;
      })()`;
      await assertOptionalConformance(source, initialized ? after : before,
        `${initialized ? "after" : "before"} super(): ${expression}`);
    }
  }
  for (const optional of [false, true]) {
    const source = `(() => {
      const events=[];function identity(value){return value;}
      const replacement={Target(value){events.push(this.tag,"new");return value;}};
      class Parent {Target(){events.push("old");}}
      class Child extends Parent {
        tag="owner";
        run(){
          /*anchor*/const answer=/*lift*/super[(@identity class Target extends
            (events.push("class"),Object.setPrototypeOf(Child.prototype,replacement),Object) {}).name]${optional ? "?." : ""}(37)/*end*/;
          return {events,answer};
        }
      }
      return new Child().run();
    })()`;
    await assertOptionalConformance(source, {events:["class","owner","new"],answer:37},
      `${optional ? "optional" : "ordinary"} super call resolves its base after the computed key`);
  }
});

test("assignments retain reference evaluation, coercion and setter order", async () => {
  for (const operator of ["=", "+=", "&&=", "||=", "??="]) {
    await differential(
      `object[key]${operator}(@identity class C extends (events.push("class"),Object) {}).name`,
      `let current=1;const key={toString(){events.push("key");return "value";}};
        const object={get value(){events.push("get");return current;},set value(value){events.push("set");current=value;}};`,
      `[answer,current]`,
    );
  }
  await differential(
    `object[key]+=(@identity class C extends (events.push("class"),Object) {}).name`,
    `const previous={valueOf(){events.push("coerce");return 1;}};
      const key={toString(){events.push("key");return "value";}};
      const object={get value(){events.push("get");return previous;},set value(value){events.push("set");}};`,
  );
});

test("new expressions preserve constructor evaluation before argument lifting", async () => {
  await differential(
    `new Constructor(events.push("argument"),@identity class C extends (events.push("class"),Object) {}).value`,
    `function Constructor(first,Class){events.push(new.target===Constructor);this.value=[first,Class.name];}`,
  );
});

test("new accepts decorated class expressions as grouped callees", async () => {
  const bare = await differential(`new (@identity class C {
      constructor(){events.push(new.target===C);this.name=C.name;}
    })`, "", "[answer.name, answer instanceof Object]");
  assert.deepEqual(bare, {events: [true], value: ["C", true]});
  await differential(`new (@identity class C {
      constructor(){events.push(new.target===C);this.name=C.name;}
    })()`, "", "[answer.name, answer instanceof Object]");
});

test("opaque mapped fragments survive lifting without being stringified", () => {
  const output = transform(`/*anchor*/const answer=/*lift*/before()+(@identity class C {}).name/*end*/;`);
  assert.ok(output.lifted.statements.some((fragment) => typeof fragment === "object" && fragment.code === "before()"));
  assert.ok(output.lifted.expression.some((fragment) => typeof fragment === "object" && fragment.code === "+"));
});

test("unsupported scope, object spread and tagged template ancestors fail explicitly", () => {
  for (const expression of [
    `()=>@identity class C {}`,
    `({...value,classValue:@identity class C {}})`,
    "tag`before${@identity class C {}}after`",
  ]) {
    assert.throws(
      () => transform(`/*anchor*/const answer=/*lift*/${expression}/*end*/;`),
      DecoratorExpressionLiftingError,
      expression,
    );
  }
});
