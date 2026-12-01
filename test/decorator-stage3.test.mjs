import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {build, transform as transformWithEsbuild} from 'esbuild';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import ts from 'typescript-5.9-oracle';

const ctsRequire = createRequire(fileURLToPath(new URL('../../../package.json', import.meta.url)));
assert.equal(ts.version, '5.9.3', 'decorator runtime oracle is pinned to TypeScript 5.9.3');
// Specification tests take precedence over this TS 5.9.3 runtime comparator.
// Decorated private super methods and conditional super constructors hit invalid TS 5.9.3 emit.

const sucrasePath = fileURLToPath(new URL('../src/index.ts', import.meta.url));
const {outputFiles} = await build({
  entryPoints: [sucrasePath],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'es2022',
  write: false,
  define: {'import.meta.use': '__sucraseUse'},
  banner: {js: 'const __sucraseUse = () => ({});'},
});
const sucraseModule = {exports: {}};
runInNewContext(outputFiles[0].text, {
  module: sucraseModule,
  exports: sucraseModule.exports,
  require: ctsRequire,
}, {filename: 'sucrase-stage3.cjs', timeout: 1000});
const {transform} = sucraseModule.exports;

const fixtures = [
  {
    name: 'generated reflection preserves local Object parameters and user references',
    source: `
      function identity(value) { return value; }
      function run(Object) {
        class Base {}
        @identity
        class Subject extends Base {
          @identity method() { return Object; }
          field = Object;
          static field = Object;
        }
        const instance = new Subject();
        return {
          local: Object,
          evaluated: eval('Object'),
          method: instance.method(),
          field: instance.field,
          staticField: Subject.field,
          inheritsBase: Subject.prototype instanceof Base,
        };
      }
      globalThis.__decoratorResult = run('parameter');
    `,
  },
  {
    name: 'generated reflection does not read block Object bindings during their TDZ',
    source: `
      function identity(value) { return value; }
      {
        class Base {}
        @identity
        class Subject extends Base {
          @identity method() { return Object; }
          field = Object;
          static field = () => Object;
        }
        const Object = 'block';
        const instance = new Subject();
        globalThis.__decoratorResult = {
          local: Object,
          evaluated: eval('Object'),
          method: instance.method(),
          field: instance.field,
          staticField: Subject.field(),
          inheritsBase: Subject.prototype instanceof Base,
        };
      }
    `,
  },
  {
    name: 'evaluation and application order, replacement, and self-reference',
    source: `
      const events = [];
      function observe(label) {
        events.push('eval:' + label);
        return function(value, context) {
          events.push('apply:' + label + ':' + context.kind + ':' + String(context.name));
          if (context.kind === 'method') {
            return function(...args) {
              events.push('call:' + label);
              return value.apply(this, args);
            };
          }
          return value;
        };
      }
      function replace(value, context) {
        events.push('apply:replace:' + context.kind + ':' + String(context.name));
        return class Replacement extends value {};
      }
      @observe('class-outer')
      @replace
      class Subject {
        @observe('method-outer')
        @observe('method-inner')
        method() {
          events.push('body');
          return Subject;
        }
        static self() {
          return Subject;
        }
      }
      const instance = new Subject();
      globalThis.__decoratorResult = {
        events,
        methodSelf: instance.method() === Subject,
        staticSelf: Subject.self() === Subject,
        name: Subject.name,
      };
    `,
  },
  {
    name: 'class and instance extra initializer order',
    source: `
      const events = [];
      let classReceiver;
      let methodReceiver;
      function observe(label) {
        events.push('eval:' + label);
        return function(value, context) {
          events.push('apply:' + label + ':' + context.kind + ':' + String(context.name));
          context.addInitializer(function() {
            if (label === 'class') classReceiver = this;
            if (label === 'method') methodReceiver = this;
            events.push('init:' + label + ':' + context.kind + ':' + String(context.name));
          });
          return value;
        };
      }
      @observe('class')
      class Subject {
        static before = (events.push('static-before'), 1);
        @observe('method') method() {}
        static after = (events.push('static-after'), 2);
        static { events.push('static-block'); }
        field = (events.push('field'), 3);
      }
      events.push('after-class');
      const instance = new Subject();
      globalThis.__decoratorResult = {
        events,
        classInitializerReceiver: classReceiver === Subject,
        methodInitializerReceiver: methodReceiver === instance,
        field: instance.field,
      };
    `,
  },
  {
    name: 'public fields and auto-accessors transform values and drain initializer queues in order',
    source: `
      const events = [];
      function field(label) {
        events.push('eval:' + label);
        return function(value, context) {
          events.push('apply:' + label + ':' + context.kind + ':' + String(context.name));
          context.addInitializer(function() {
            events.push('extra:' + label + ':' + (this.constructor.name || 'anonymous'));
          });
          return function(initial) {
            events.push('init:' + label + ':' + initial);
            return initial + 1;
          };
        };
      }
      function accessor(label) {
        events.push('eval:' + label);
        return function(value, context) {
          events.push('apply:' + label + ':' + context.kind + ':' + String(context.name));
          context.addInitializer(function() {
            events.push('extra:' + label + ':' + (this.constructor.name || 'anonymous'));
          });
          return {
            init(initial) {
              events.push('init:' + label + ':' + initial);
              return initial + 10;
            },
            get() {
              events.push('get:' + label);
              return value.get.call(this);
            },
            set(next) {
              events.push('set:' + label + ':' + next);
              return value.set.call(this, next);
            },
          };
        };
      }
      class Subject {
        static before = (events.push('static-before'), 1);
        @field('static-field') static count = (events.push('static-field-value'), 2);
        @accessor('static-accessor') static accessor amount = (events.push('static-accessor-value'), 3);
        static { events.push('static-block'); }
        @field('instance-field') field = (events.push('instance-field-value'), 4);
        @accessor('instance-accessor') accessor amount = (events.push('instance-accessor-value'), 5);
        static after = (events.push('static-after'), 6);
      }
      const instance = new Subject();
      const initial = {count: Subject.count, staticAmount: Subject.amount, field: instance.field, amount: instance.amount};
      instance.amount = 19;
      Subject.amount = 29;
      globalThis.__decoratorResult = {
        events,
        initial,
        final: {staticAmount: Subject.amount, amount: instance.amount},
      };
    `,
  },
  {
    name: 'private member access capabilities preserve brands and receivers',
    source: `
      const contexts = {};
      function capture(value, context) {
        contexts[String(context.name)] = {
          kind: context.kind,
          access: context.access,
          private: context.private,
          static: context.static,
        };
        return value;
      }
      class Subject {
        @capture #field = 10;
        @capture accessor #accessor = 20;
        @capture #method() { return this.#field; }
        @capture get #getter() { return this.#field + 1; }
        @capture set #setter(value) { this.#field = value; }
        @capture static #staticField = 30;
        @capture static #staticMethod() { return this.#staticField; }
        read() { return {field: this.#field, accessor: this.#accessor, getter: this.#getter}; }
        write(value) { this.#setter = value; }
        static readStatic() { return this.#staticMethod(); }
      }
      const instance = new Subject();
      const plain = {};
      const field = contexts['#field'].access;
      const accessor = contexts['#accessor'].access;
      const method = contexts['#method'].access;
      const getter = contexts['#getter'].access;
      const setter = contexts['#setter'].access;
      const staticField = contexts['#staticField'].access;
      const staticMethod = contexts['#staticMethod'].access;
      globalThis.__decoratorResult = {
        kinds: Object.fromEntries(Object.entries(contexts).map(([name, entry]) => [name, entry.kind])),
        capabilities: Object.fromEntries(Object.entries(contexts).map(([name, entry]) => [name, {
          private: entry.private,
          static: entry.static,
          access: Object.keys(entry.access).sort(),
        }])),
        initial: instance.read(),
        hasField: field.has(instance),
        fieldValue: field.get(instance),
        methodValue: method.get(instance).call(instance),
        getterValue: getter.get(instance),
        staticHasOnClass: staticField.has(Subject),
        staticHasOnInstance: staticField.has(instance),
        staticValue: staticField.get(Subject),
        staticMethodValue: staticMethod.get(Subject).call(Subject),
        wrongReceiverHas: field.has(plain),
        wrongReceiverGetThrows: (() => { try { field.get(plain); return false; } catch { return true; } })(),
      };
      instance.write(42);
      setter.set(instance, 44);
      accessor.set(instance, 43);
      globalThis.__decoratorResult.afterWrites = {read: instance.read(), accessorValue: accessor.get(instance)};
    `,
  },
  {
    name: 'private initializer queues preserve derived constructor and super ordering',
    source: `
      const events = [];
      function decorate(label) {
        return function(value, context) {
          events.push('apply:' + label + ':' + context.kind);
          context.addInitializer(function() {
            events.push('extra:' + label + ':' + this.constructor.name);
          });
          if (context.kind === 'field') {
            return function(initial) {
              events.push('init:' + label + ':' + initial);
              return initial + 1;
            };
          }
          return value;
        };
      }
      class Base {
        @decorate('base-private') #base = (events.push('base-value'), 1);
        constructor() { events.push('base-constructor'); }
        readBase() { return this.#base; }
      }
      class Derived extends Base {
        @decorate('derived-private') #derived = (events.push('derived-value'), 2);
        constructor() {
          events.push('derived-before-super');
          super();
          events.push('derived-after-super');
        }
        readDerived() { return this.#derived; }
      }
      const instance = new Derived();
      globalThis.__decoratorResult = {events, base: instance.readBase(), derived: instance.readDerived()};
    `,
  },
  {
    name: 'private replacements preserve super, private access, and accessor receiver semantics',
    source: `
      const events = [];
      function decorate(label) {
        return function(value, context) {
          events.push('apply:' + label + ':' + context.kind);
          context.addInitializer(function() {
            events.push('extra:' + label + ':' + context.access.has(this));
          });
          if (context.kind === 'field') {
            return function(initial) { return initial + 1; };
          }
          if (context.kind === 'accessor') {
            return {
              init(initial) { return initial + 2; },
              get() { events.push('get:' + label); return value.get.call(this) + 3; },
              set(next) { events.push('set:' + label + ':' + next); value.set.call(this, next + 4); },
            };
          }
          return function(...args) {
            events.push('call:' + label);
            return value.apply(this, args);
          };
        };
      }
      class Base { describe() { return 'base:' + this.constructor.name; } }
      class Subject extends Base {
        @decorate('field') #field = 1;
        @decorate('accessor') accessor #accessor = 2;
        @decorate('getter') get #getter() { return this.#field; }
        @decorate('setter') set #setter(next) { this.#field = next; }
        @decorate('method') #method() { return this.#field; }
        @decorate('public-method') describe() { return super.describe() + ':' + this.#method(); }
        read() { return {field: this.#getter, accessor: this.#accessor, method: this.describe()}; }
        write(next) { this.#setter = next; this.#accessor = next; }
      }
      const instance = new Subject();
      const before = instance.read();
      instance.write(10);
      globalThis.__decoratorResult = {before, after: instance.read(), events};
    `,
  },
  {
    name: 'static private replacements and initializers run before static fields and blocks',
    source: `
      const events = [];
      function decorate(label) {
        return function(value, context) {
          events.push('apply:' + label + ':' + context.kind + ':' + context.static);
          context.addInitializer(function() {
            events.push('extra:' + label + ':' + this.name + ':' + context.access.has(this));
          });
          if (context.kind === 'field') {
            return function(initial) { events.push('init:' + label + ':' + initial); return initial + 1; };
          }
          if (context.kind === 'accessor') {
            return {
              init(initial) { events.push('init:' + label + ':' + initial); return initial + 2; },
              get() { events.push('get:' + label); return value.get.call(this); },
              set(next) { events.push('set:' + label + ':' + next); value.set.call(this, next); },
            };
          }
          return function(...args) { events.push('call:' + label); return value.apply(this, args); };
        };
      }
      class Base { static describe() { return 'base:' + this.name; } }
      class Subject extends Base {
        @decorate('method') static #method() { return this.#field; }
        @decorate('public-method') static describe() { return super.describe() + ':' + this.#method(); }
        @decorate('getter') static get #getter() { return this.#field; }
        @decorate('setter') static set #setter(next) { this.#field = next; }
        static before = (events.push('before'), 0);
        @decorate('field') static #field = (events.push('field-value'), 1);
        @decorate('accessor') static accessor #accessor = (events.push('accessor-value'), 2);
        static { events.push('block:' + this.describe()); }
        static read() { return {field: this.#getter, accessor: this.#accessor, method: this.describe()}; }
        static write(next) { this.#setter = next; this.#accessor = next; }
      }
      const before = Subject.read();
      Subject.write(10);
      globalThis.__decoratorResult = {before, after: Subject.read(), events};
    `,
  },
  {
    name: 'metadata inherits prototypes and remains attached to replaced classes',
    source: `
      Symbol.metadata ??= Symbol.for('Symbol.metadata');
      const events = [];
      function metadata(label) {
        return function(value, context) {
          events.push('metadata:' + label + ':' + context.kind + ':' + String(context.name));
          context.metadata[label] = label;
        };
      }
      function replace(value, context) {
        events.push('replace:' + context.kind + ':' + value.name);
        return class Replacement extends value {};
      }
      @replace
      @metadata('base-class')
      class Base { @metadata('base-method') method() {} }
      @replace
      @metadata('derived-class')
      class Derived extends Base { @metadata('derived-method') method() {} }
      const baseMetadata = Base[Symbol.metadata];
      const derivedMetadata = Derived[Symbol.metadata];
      globalThis.__decoratorResult = {
        events,
        metadataOnBoth: !!baseMetadata && !!derivedMetadata,
        derivedOwnMetadata: Object.hasOwn(Derived, Symbol.metadata),
        inheritedBaseMetadata: Object.getPrototypeOf(derivedMetadata) === baseMetadata,
        derivedClassTag: derivedMetadata['derived-class'],
        inheritedClassTag: derivedMetadata['base-class'],
        derivedMethodTag: derivedMetadata['derived-method'],
        inheritedMethodTag: derivedMetadata['base-method'],
        baseOwnMetadata: Object.hasOwn(Base, Symbol.metadata),
        replacementInheritsBase: Base.prototype.isPrototypeOf(Derived.prototype),
      };
    `,
  },
  {
    name: 'method initializer registration is per-instance and drains in decorator application order',
    source: `
      const events = [];
      function first(value, context) {
        context.addInitializer(function() { events.push('first:' + this.constructor.name); });
        return function(...args) { events.push('call:first'); return value.apply(this, args); };
      }
      function second(value, context) {
        context.addInitializer(function() { events.push('second:' + this.constructor.name); });
        return function(...args) { events.push('call:second'); return value.apply(this, args); };
      }
      class Subject {
        @first @second method() { events.push('body'); }
        field = (events.push('field'), 1);
      }
      const one = new Subject();
      const afterOne = events.slice();
      const two = new Subject();
      two.method();
      globalThis.__decoratorResult = {afterOne, events, instancesDistinct: one !== two};
    `,
  },
  {
    name: 'decorator expressions, heritage, and computed method keys evaluate in order',
    source: `
      const events = [];
      function observe(label) {
        events.push('eval:' + label);
        return function(value, context) {
          events.push('apply:' + label + ':' + context.kind + ':' + String(context.name));
          return value;
        };
      }
      function heritage() {
        events.push('heritage');
        return class Base {};
      }
      function key() {
        events.push('key');
        return 'method';
      }
      @observe('class')
      class Derived extends heritage() {
        @observe('member') [key()]() {}
      }
      globalThis.__decoratorResult = {events, method: new Derived().method()};
    `,
  },
  {
    name: 'computed symbol and coerced keys retain identity and capture public access operations',
    source: `
      const events = [];
      const symbol = Symbol('decorated');
      const captured = [];
      const key = {
        [Symbol.toPrimitive](hint) { events.push('key:' + hint); return 'value'; },
      };
      function decorate(label) {
        events.push('evaluate:' + label);
        return function(value, context) {
          events.push('apply:' + label + ':' + context.kind + ':' + String(context.name));
          captured.push({label, name: context.name, access: context.access});
          if (context.kind === 'field') {
            return function(initial) { events.push('initialize:' + label); return initial + 1; };
          }
          return value;
        };
      }
      class Subject {
        @decorate('field') [key] = (events.push('field-value'), 1);
        @decorate('symbol') [symbol]() { return this.value; }
      }
      const instance = new Subject();
      const field = captured.find(entry => entry.label === 'field');
      const method = captured.find(entry => entry.label === 'symbol');
      const original = method.access.get(instance);
      const initial = original.call(instance);
      field.access.set(instance, 7);
      instance[symbol] = function() { return this.value + 10; };
      globalThis.__decoratorResult = {
        events,
        symbolNameRetained: method.name === symbol,
        fieldName: field.name,
        initial,
        originalResult: original.call(instance),
        replacedResult: method.access.get(instance).call(instance),
        fieldHas: field.access.has(instance),
        fieldHasInherited: field.access.has(Object.create(instance)),
        methodHas: method.access.has(instance),
        methodHasInherited: method.access.has(Object.create(instance)),
      };
    `,
  },
  {
    name: 'nested decorated classes retain independent queues and lexical captures',
    source: `
      const events = [];
      function decorate(label) {
        events.push('evaluate:' + label);
        return function(value, context) {
          events.push('apply:' + label + ':' + context.kind + ':' + String(context.name));
          context.addInitializer(function() { events.push('extra:' + label + ':' + this.constructor.name); });
          if (context.kind === 'field') return initial => initial + 1;
          return value;
        };
      }
      @decorate('outer')
      class Outer {
        @decorate('outer-field') field = 1;
        static Nested = (() => {
          @decorate('inner')
          class Inner {
            @decorate('inner-field') field = 2;
            @decorate('inner-method') outer() { return Outer; }
          }
          return Inner;
        })();
      }
      const outer = new Outer();
      const inner = new Outer.Nested();
      globalThis.__decoratorResult = {
        events,
        outerField: outer.field,
        innerField: inner.field,
        outerCapture: inner.outer() === Outer,
      };
    `,
  },
  {
    name: 'derived method and field queues run exactly once per direct super call',
    source: `
      const events = [];
      function decorate(value, context) {
        context.addInitializer(function() { events.push('extra:' + String(context.name) + ':' + this.constructor.name); });
        if (context.kind === 'field') return initial => initial + 1;
        return value;
      }
      class Base { constructor(label) { events.push('base:' + label); } }
      class Subject extends Base {
        @decorate method() {}
        @decorate field = (events.push('field'), 1);
        constructor(label) {
          events.push('before:' + label);
          super(label);
          events.push('after:' + label);
        }
      }
      globalThis.__decoratorResult = {
        values: [new Subject('one').field, new Subject('two').field],
        events,
      };
    `,
  },
  {
    name: 'class expression replacement preserves its inner name binding',
    source: `
      function replace(value) {
        return class Replacement extends value { static replacement = true; };
      }
      const Expression = @replace class NamedExpression {
        static self() { return NamedExpression; }
      };
      globalThis.__decoratorResult = {
        replacement: Expression.replacement,
        selfIsReplacement: Expression.self() === Expression,
        innerName: Expression.self().name,
        outerName: Expression.name,
      };
    `,
  },
  {
    name: 'class replacement and static initialization preserve receiver and private-brand behavior',
    source: `
      const events = [];
      let original;
      let initializerReceiver;
      function replace(value, context) {
        original = value;
        context.addInitializer(function() {
          initializerReceiver = this;
          events.push('class-extra:' + this.name);
        });
        return class Replacement extends value { static replacement = true; };
      }
      function field(value, context) {
        context.addInitializer(function() { events.push('field-extra:' + this.name); });
        return initial => initial + 1;
      }
      @replace
      class Subject {
        @field static #field = (events.push('static-value:' + this.name), 1);
        static { events.push('static-block:' + this.name); }
        static read() { return this.#field; }
        static self() { return Subject; }
      }
      function readOutcome(value) {
        try { return {value: value.read()}; } catch (error) { return {error: error.name}; }
      }
      globalThis.__decoratorResult = {
        events,
        replacement: Subject.replacement,
        originalRead: readOutcome(original),
        replacementRead: readOutcome(Subject),
        originalSelfIsReplacement: original.self() === Subject,
        initializerReceiverIsReplacement: initializerReceiver === Subject,
      };
    `,
  },
];

const exportFixture = `
  function replace(value) {
    return class Replacement extends value { static replacement = true; };
  }
  @replace
  export class Named {
    static self() { return Named; }
  }
  export {Named as default};
`;

const invalidFixtures = [
  {
    name: 'class decorator replacement must be callable',
    source: `
      function invalid(value, context) { return 42; }
      @invalid
      class Subject {}
      globalThis.__decoratorResult = Subject;
    `,
  },
  {
    name: 'method decorator replacement must be callable',
    source: `
      function invalid(value, context) { return 42; }
      class Subject { @invalid method() {} }
      globalThis.__decoratorResult = new Subject();
    `,
  },
  {
    name: 'field decorator replacement must be an initializer function',
    source: `
      function invalid(value, context) { return 42; }
      class Subject { @invalid field = 1; }
      globalThis.__decoratorResult = new Subject();
    `,
  },
  {
    name: 'accessor decorator replacement must be an object',
    source: `
      function invalid(value, context) { return 42; }
      class Subject { @invalid accessor field = 1; }
      globalThis.__decoratorResult = new Subject();
    `,
  },
  {
    name: 'accessor replacement getter must be callable',
    source: `
      function invalid(value, context) { return {get: 42}; }
      class Subject { @invalid accessor field = 1; }
      globalThis.__decoratorResult = new Subject();
    `,
  },
  {
    name: 'accessor replacement setter must be callable',
    source: `
      function invalid(value, context) { return {set: 42}; }
      class Subject { @invalid accessor field = 1; }
      globalThis.__decoratorResult = new Subject();
    `,
  },
  {
    name: 'accessor replacement initializer must be callable',
    source: `
      function invalid(value, context) { return {init: 42}; }
      class Subject { @invalid accessor field = 1; }
      globalThis.__decoratorResult = new Subject();
    `,
  },
  {
    name: 'addInitializer rejects a noncallable initializer',
    source: `
      function invalid(value, context) { context.addInitializer(42); }
      class Subject { @invalid method() {} }
      globalThis.__decoratorResult = new Subject();
    `,
  },
  {
    name: 'addInitializer rejects registration after decorator returns',
    source: `
      let late;
      function invalid(value, context) {
        late = context.addInitializer;
        return value;
      }
      @invalid
      class Subject {}
      late(() => {});
      globalThis.__decoratorResult = Subject;
    `,
  },
];

function compileWithTypeScript(source, isModule = false) {
  const result = ts.transpileModule(source, {
    fileName: 'decorator-stage3.ts',
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: isModule ? ts.ModuleKind.CommonJS : ts.ModuleKind.None,
      experimentalDecorators: false,
      useDefineForClassFields: true,
    },
  });
  const errors = (result.diagnostics ?? []).filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error);
  assert.deepEqual(errors, [], 'TypeScript oracle fixture must compile without errors');
  return result.outputText;
}

async function compileWithSucrase(source, isModule = false) {
  const code = transform(source, {
    transforms: ['typescript'],
    filePath: 'decorator-stage3.ts',
  }).code;
  if (!isModule) return code;
  return (await transformWithEsbuild(code, {format: 'cjs', target: 'es2022'})).code;
}

function run(code, isModule = false) {
  const exports = {};
  const sandbox = isModule ? {module: {exports}, exports} : {};
  runInNewContext(code, sandbox, {filename: 'decorator-stage3.js', timeout: 1000});
  const result = isModule
    ? {
        defaultIsNamed: sandbox.module.exports.default === sandbox.module.exports.Named,
        selfIsNamed: sandbox.module.exports.Named.self() === sandbox.module.exports.Named,
        replacement: sandbox.module.exports.Named.replacement,
      }
    : sandbox.__decoratorResult;
  return JSON.parse(JSON.stringify(result));
}

function runOutcome(code, isModule = false) {
  try {
    return {ok: true, value: run(code, isModule)};
  } catch (error) {
    return {ok: false, name: error?.name, constructor: error?.constructor?.name};
  }
}

for (const fixture of fixtures) {
  test(`Stage-3 decorators match TypeScript 5.9 runtime: ${fixture.name}`, async () => {
    const oracle = run(compileWithTypeScript(fixture.source));
    const actual = run(await compileWithSucrase(fixture.source));
    assert.deepEqual(actual, oracle);
  });
}

test('Stage-3 decorators match TypeScript 5.9 runtime: named and default export replacement identity', async () => {
  const oracle = run(compileWithTypeScript(exportFixture, true), true);
  const actual = run(await compileWithSucrase(exportFixture, true), true);
  assert.deepEqual(actual, oracle);
});

test('parameter properties initialize after fields and field extra initializers', async () => {
  const source = `
    const events = [];
    function observe(value, context) {
      context.addInitializer(function() { events.push('extra:' + this.label); });
      return function(initial) {
        events.push('transform:' + this.label + ':' + initial);
        return initial;
      };
    }
    class Subject {
      @observe first = (events.push('first:' + this.label), 1);
      second = (events.push('second:' + this.label), 2);
      constructor(public readonly label: string) {
        events.push('body:' + this.label);
      }
    }
    const instance = new Subject('parameter-property');
    globalThis.__decoratorResult = {
      events,
      label: instance.label,
      first: instance.first,
      second: instance.second,
    };
  `;
  const oracle = run(compileWithTypeScript(source));
  const actual = run(await compileWithSucrase(source));
  assert.deepEqual(actual, oracle);
  assert.deepEqual(actual, {
    events: [
      'first:undefined',
      'transform:undefined:1',
      'extra:undefined',
      'second:undefined',
      'body:parameter-property',
    ],
    label: 'parameter-property',
    first: 1,
    second: 2,
  });
});

test('decorated async methods preserve Promise results and rejection identity', async () => {
  const source = `
    function wrapAsync(value, context) {
      if (context.kind !== 'method') throw new Error('expected method decorator');
      return async function(input) {
        return (await value.call(this, input)) * 3;
      };
    }
    const failure = new Error('async rejection');
    class Subject {
      @wrapAsync async calculate(input: number): Promise<number> {
        if (input < 0) throw failure;
        return input + 4;
      }
    }
    const instance = new Subject();
    globalThis.__decoratorResult = {
      fulfilled: instance.calculate(5),
      rejected: instance.calculate(-1),
      failure,
    };
  `;

  async function verify(code) {
    const sandbox = {};
    runInNewContext(code, sandbox, {filename: 'decorator-async.js', timeout: 1000});
    const {fulfilled, rejected, failure} = sandbox.__decoratorResult;
    const PromiseConstructor = runInNewContext('Promise', sandbox);
    assert.ok(fulfilled instanceof PromiseConstructor, 'decorated method must return a Promise');
    assert.ok(rejected instanceof PromiseConstructor, 'decorated rejection must remain a Promise');
    assert.equal(await fulfilled, 27);
    await assert.rejects(rejected, error => error === failure);
  }

  await verify(compileWithTypeScript(source));
  await verify(await compileWithSucrase(source));
});

test('optional member decorators preserve receiver and evaluate each reference part once', async () => {
  const source = `
    const events = [];
    const host = {
      get decorator() {
        events.push('get:dot');
        return function(value) {
          'use strict';
          events.push('apply:dot:' + (this === host));
          return value;
        };
      },
      computed(value) {
        'use strict';
        events.push('apply:computed:' + (this === host));
        return value;
      },
    };
    function getHost() { events.push('host'); return host; }
    function getKey() { events.push('key'); return 'computed'; }
    class Subject {
      @getHost()?.decorator method() {}
      @getHost()?.[getKey()] computed() {}
    }
    globalThis.__decoratorResult = events;
  `;
  const oracle = run(compileWithTypeScript(source));
  const actual = run(await compileWithSucrase(source));
  assert.deepEqual(actual, oracle);
  assert.deepEqual(actual, [
    'host', 'get:dot', 'host', 'key',
    'apply:dot:true', 'apply:computed:true',
  ]);
});

test('optional computed member decorator short-circuits its key for a nullish receiver', async () => {
  const source = `
    const events = [];
    function getHost() { events.push('host'); return null; }
    function getKey() { events.push('key'); return 'decorator'; }
    let errorName;
    try {
      class Subject { @getHost()?.[getKey()] method() {} }
    } catch (error) {
      errorName = error.name;
    }
    globalThis.__decoratorResult = {events, errorName};
  `;
  const actual = run(await compileWithSucrase(source));
  assert.deepEqual(actual, {events: ['host'], errorName: 'TypeError'});
});

test('public decorator access getters box primitive receivers like TypeScript 5.9', async () => {
  const source = `
    let access;
    function capture(value, context) { access = context.access; return value; }
    class Subject { @capture length = 0; }
    globalThis.__decoratorResult = {
      stringLength: access.get('value'),
      absentPropertyIsUndefined: access.get(false) === undefined,
      nullThrows: (() => { try { access.get(null); return false; } catch (error) { return error instanceof TypeError; } })(),
    };
  `;
  const oracle = run(compileWithTypeScript(source));
  const actual = run(await compileWithSucrase(source));
  assert.deepEqual(actual, oracle);
  assert.deepEqual(actual, {stringLength: 5, absentPropertyIsUndefined: true, nullThrows: true});
});

for (const fixture of invalidFixtures) {
  test(`Stage-3 decorators match TypeScript 5.9 runtime errors: ${fixture.name}`, async () => {
    const oracle = runOutcome(compileWithTypeScript(fixture.source));
    assert.deepEqual(oracle, {ok: false, name: 'TypeError', constructor: 'TypeError'});
    const actual = runOutcome(await compileWithSucrase(fixture.source));
    assert.deepEqual(actual, oracle);
  });
}
