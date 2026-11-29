import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import {build, transform as transformWithEsbuild} from 'esbuild';

const ctsRequire = createRequire(fileURLToPath(new URL('../../../package.json', import.meta.url)));
const ts = ctsRequire('typescript');
assert.equal(ts.version, '5.9.3');

const fixtures = [
  {
    name: 'await keeps decorator, heritage, and computed key evaluation in the enclosing async function',
    oracle: 'esbuild',
    expected: {
      events: ['evaluate:class', 'evaluate:heritage', 'evaluate:member', 'evaluate:key', 'apply:member', 'apply:class', 'body'],
      value: 42,
    },
    source: `
      const events = [];
      function decorate(label) {
        return value => { events.push('apply:' + label); return value; };
      }
      async function main() {
        async function evaluate(label, value) { events.push('evaluate:' + label); return value; }
        const Subject = @(await evaluate('class', decorate('class'))) class
          extends (await evaluate('heritage', Object)) {
          @(await evaluate('member', decorate('member')))
          [await evaluate('key', 'method')]() { events.push('body'); return 42; }
        };
        const value = new Subject().method();
        return {events, value};
      }
      globalThis.__decoratorContextResult = main();
    `,
  },
  {
    name: 'yield suspends the enclosing generator in source evaluation order',
    oracle: 'esbuild',
    expected: {
      suspensions: ['class', 'heritage', 'member', 'key'],
      done: true,
      events: ['apply:member', 'apply:class', 'body'],
      value: 42,
    },
    source: `
      const events = [];
      function decorate(label) {
        return value => { events.push('apply:' + label); return value; };
      }
      function* main() {
        const Subject = @(yield 'class') class extends (yield 'heritage') {
          @(yield 'member') [yield 'key']() { events.push('body'); return 42; }
        };
        const value = new Subject().method();
        return {events, value};
      }
      const iterator = main();
      const suspensions = [iterator.next().value];
      suspensions.push(iterator.next(decorate('class')).value);
      suspensions.push(iterator.next(Object).value);
      suspensions.push(iterator.next(decorate('member')).value);
      const completion = iterator.next('method');
      globalThis.__decoratorContextResult = {suspensions, done: completion.done, ...completion.value};
    `,
  },
  {
    name: 'lexical this, arguments, and new.target survive every evaluation position',
    expected: [
      {events: [true, true, true, true], name: 'Subject', has: true},
      {events: [true, true, true, true], name: 'Subject', has: true},
    ],
    source: `
      function construct(label) {
        const receiver = this;
        const args = arguments;
        const target = new.target;
        const events = [];
        function decorate(value) { return value; }
        const Subject = @((events.push(this === receiver && arguments === args && new.target === target), decorate)) class
          extends ((events.push(this === receiver && arguments === args && new.target === target), Object)) {
          @((events.push(this === receiver && arguments === args && new.target === target), decorate))
          [(events.push(this === receiver && arguments === args && new.target === target), label)]() {}
        };
        return {events, name: Subject.name, has: label in Subject.prototype};
      }
      globalThis.__decoratorContextResult = [construct.call({}, 'method'), new construct('method')];
    `,
  },
  {
    name: 'outer home object supplies super for decorator, heritage, and computed key expressions',
    expected: 42,
    source: `
      class Base {
        get decorator() { return value => value; }
        get parent() { return class {}; }
        get key() { return 'method'; }
      }
      class Outer extends Base {
        build() {
          const Subject = @(super.decorator) class extends super.parent {
            @(super.decorator) [super.key]() { return 42; }
          };
          return new Subject().method();
        }
      }
      globalThis.__decoratorContextResult = new Outer().build();
    `,
  },
  {
    name: 'outer private environment survives nested class evaluation',
    expected: 42,
    source: `
      function decorate(value) { return value; }
      class Outer {
        #label = 'method';
        #base = class {};
        #decorator = decorate;
        build() {
          const Subject = @(this.#decorator) class extends this.#base {
            @(this.#decorator) [this.#label]() { return 42; }
          };
          return new Subject().method();
        }
      }
      globalThis.__decoratorContextResult = new Outer().build();
    `,
  },
  {
    name: 'class declaration name stays uninitialized throughout expression evaluation',
    oracle: 'esbuild',
    expected: {
      events: ['class:ReferenceError', 'heritage:ReferenceError', 'member:ReferenceError', 'key:ReferenceError'],
      self: true,
    },
    source: `
      const events = [];
      function read(label, callback) {
        try { events.push(label + ':' + typeof callback()); }
        catch (error) { events.push(label + ':' + error.name); }
        return value => value;
      }
      @read('class', () => Subject)
      class Subject extends (read('heritage', () => Subject), Object) {
        @read('member', () => Subject)
        [(read('key', () => Subject), 'method')]() { return Subject; }
      }
      globalThis.__decoratorContextResult = {events, self: new Subject().method() === Subject};
    `,
  },
  {
    name: 'named class expression decorator uses outer name while heritage and members use inner TDZ',
    oracle: 'native',
    expected: {
      events: ['class:string', 'heritage:ReferenceError', 'member:ReferenceError', 'key:ReferenceError'],
      self: true,
    },
    source: `
      const events = [];
      const Inside = 'outer';
      function read(label, callback) {
        try { events.push(label + ':' + typeof callback()); }
        catch (error) { events.push(label + ':' + error.name); }
        return value => value;
      }
      const Subject = @read('class', () => Inside) class Inside
        extends (read('heritage', () => Inside), Object) {
        @read('member', () => Inside)
        [(read('key', () => Inside), 'method')]() { return Inside; }
      };
      globalThis.__decoratorContextResult = {events, self: new Subject().method() === Subject};
    `,
    nativeSource: `
      const events = [];
      const Inside = 'outer';
      function read(label, callback) {
        try { events.push(label + ':' + typeof callback()); }
        catch (error) { events.push(label + ':' + error.name); }
      }
      const Subject = (read('class', () => Inside), class Inside
        extends (read('heritage', () => Inside), Object) {
        [(read('member', () => Inside), read('key', () => Inside), 'method')]() { return Inside; }
      });
      globalThis.__decoratorContextResult = {events, self: new Subject().method() === Subject};
    `,
  },
  {
    name: 'class replacement updates declaration self references before static and instance initialization',
    expected: {replaced: true, early: true, thunk: true, own: true, method: true},
    source: `
      let original;
      function replace(value) { original = value; return class Replacement extends value {}; }
      @replace class Subject {
        static early = Subject;
        static thunk = () => Subject;
        own = Subject;
        method() { return Subject; }
      }
      globalThis.__decoratorContextResult = {
        replaced: Subject !== original,
        early: Subject.early === Subject,
        thunk: Subject.thunk() === Subject,
        own: new Subject().own === Subject,
        method: new Subject().method() === Subject,
      };
    `,
  },
  {
    name: 'named class expression keeps inner TDZ and captured bindings across await',
    oracle: 'native',
    expected: {
      events: ['class:string', 'heritage:ReferenceError', 'member:ReferenceError', 'key:ReferenceError'],
      references: [false, true, true, true],
      self: true,
    },
    source: `
      const Inside = 'outer';
      const events = [];
      const references = [];
      async function evaluate(label, callback) {
        references.push(callback);
        try { events.push(label + ':' + typeof callback()); }
        catch (error) { events.push(label + ':' + error.name); }
        return value => value;
      }
      async function main() {
        const Subject = @(await evaluate('class', () => Inside)) class Inside
          extends (await evaluate('heritage', () => Inside), Object) {
          @(await evaluate('member', () => Inside))
          [(await evaluate('key', () => Inside), 'method')]() { return Inside; }
        };
        return {events, references: references.map(callback => callback() === Subject), self: new Subject().method() === Subject};
      }
      globalThis.__decoratorContextResult = main();
    `,
    nativeSource: `
      const Inside = 'outer';
      const events = [];
      const references = [];
      async function evaluate(label, callback) {
        references.push(callback);
        try { events.push(label + ':' + typeof callback()); }
        catch (error) { events.push(label + ':' + error.name); }
      }
      async function main() {
        const Subject = (await evaluate('class', () => Inside), class Inside
          extends (await evaluate('heritage', () => Inside), Object) {
          [(await evaluate('member', () => Inside), await evaluate('key', () => Inside), 'method')]() { return Inside; }
        });
        return {events, references: references.map(callback => callback() === Subject), self: new Subject().method() === Subject};
      }
      globalThis.__decoratorContextResult = main();
    `,
  },
  {
    name: 'named class expression keeps inner TDZ and captured bindings across yield',
    oracle: 'native',
    expected: {
      suspensions: ['class', 'heritage', 'member', 'key'],
      events: ['class:string', 'heritage:ReferenceError', 'member:ReferenceError', 'key:ReferenceError'],
      references: [false, true, true, true],
      self: true,
    },
    source: `
      const Inside = 'outer';
      const events = [];
      const references = [];
      function evaluate(label, callback) {
        references.push(callback);
        try { events.push(label + ':' + typeof callback()); }
        catch (error) { events.push(label + ':' + error.name); }
      }
      function* main() {
        const Subject = @((evaluate('class', () => Inside), yield 'class')) class Inside
          extends ((evaluate('heritage', () => Inside), yield 'heritage')) {
          @((evaluate('member', () => Inside), yield 'member'))
          [(evaluate('key', () => Inside), yield 'key')]() { return Inside; }
        };
        return {events, references: references.map(callback => callback() === Subject), self: new Subject().method() === Subject};
      }
      const iterator = main();
      const suspensions = [iterator.next().value];
      suspensions.push(iterator.next(value => value).value);
      suspensions.push(iterator.next(Object).value);
      suspensions.push(iterator.next(value => value).value);
      const completion = iterator.next('method');
      globalThis.__decoratorContextResult = {suspensions, ...completion.value};
    `,
    nativeSource: `
      const Inside = 'outer';
      const events = [];
      const references = [];
      function evaluate(label, callback) {
        references.push(callback);
        try { events.push(label + ':' + typeof callback()); }
        catch (error) { events.push(label + ':' + error.name); }
      }
      function* main() {
        const Subject = (evaluate('class', () => Inside), yield 'class', class Inside
          extends ((evaluate('heritage', () => Inside), yield 'heritage')) {
          [(evaluate('member', () => Inside), yield 'member', evaluate('key', () => Inside), yield 'key')]() { return Inside; }
        });
        return {events, references: references.map(callback => callback() === Subject), self: new Subject().method() === Subject};
      }
      const iterator = main();
      const suspensions = [iterator.next().value];
      suspensions.push(iterator.next(value => value).value);
      suspensions.push(iterator.next(Object).value);
      suspensions.push(iterator.next(value => value).value);
      const completion = iterator.next('method');
      globalThis.__decoratorContextResult = {suspensions, ...completion.value};
    `,
  },
  {
    name: 'named expression self replacement leaves nested bindings independent',
    expected: {
      self: true,
      original: false,
      parameter: 'parameter',
      block: 'block',
      destructure: 'destructure',
      nested: true,
    },
    source: `
      let original;
      function replace(value) { original = value; return class Replacement extends value {}; }
      const Subject = @replace class Inside {
        self() { return Inside; }
        parameter(Inside) { return Inside; }
        block() { let Inside = 'block'; return Inside; }
        destructure({Inside}) { return Inside; }
        nested() { class Inside { self() { return Inside; } } return new Inside().self() === Inside; }
      };
      const instance = new Subject();
      globalThis.__decoratorContextResult = {
        self: instance.self() === Subject,
        original: instance.self() === original,
        parameter: instance.parameter('parameter'),
        block: instance.block(),
        destructure: instance.destructure({Inside: 'destructure'}),
        nested: instance.nested(),
      };
    `,
  },
  {
    name: 'anonymous, named, property, symbol, assignment, and array contexts infer distinct class names',
    expected: {
      events: [
        ['Original', 'Original'], ['Anonymous', 'Anonymous'], ['property', 'property'],
        ['other', 'other'], ['', ''], ['Assigned', 'Assigned'], ['[symbol-name]', '[symbol-name]'],
      ],
      names: ['Original', 'Anonymous', 'property', 'other', '', 'Assigned', '[symbol-name]'],
    },
    source: `
      const events = [];
      function capture(value, context) { events.push([value.name, context.name]); return value; }
      const Named = @capture class Original {};
      const Anonymous = @capture class {};
      const object = {property: @capture class {}, ['other']: @capture class {}};
      const array = [@capture class {}];
      let Assigned;
      Assigned = @capture class {};
      const symbol = Symbol('symbol-name');
      const symbolic = {[symbol]: @capture class {}};
      globalThis.__decoratorContextResult = {
        events,
        names: [Named.name, Anonymous.name, object.property.name, object.other.name, array[0].name, Assigned.name, symbolic[symbol].name],
      };
    `,
  },
  {
    name: 'anonymous default export is named default before decorators run',
    isModule: true,
    expected: {events: [['default', 'default']], defaultName: 'default'},
    source: `
      const events = [];
      function capture(value, context) { events.push([value.name, context.name]); return value; }
      export default @capture class {};
      globalThis.__decoratorContextResult = {events};
    `,
  },
  {
    name: 'replacement static fields, blocks, and arrows use final receiver for super',
    expected: {name: 'Replacement', observed: 'Replacement', block: 'Replacement', closure: 'Replacement'},
    source: `
      function replace(value) { return class Replacement extends value {}; }
      class Base { static identity() { return this.name; } }
      @replace class Subject extends Base {
        static before = () => super.identity();
        static observed = super.identity();
        static { this.block = super.identity(); }
      }
      globalThis.__decoratorContextResult = {
        name: Subject.name, observed: Subject.observed, block: Subject.block, closure: Subject.before(),
      };
    `,
  },
  {
    name: 'decorated private methods preserve home objects for instance and static super calls',
    oracle: 'esbuild',
    expected: {instance: 'base:base:decorated:decorated', static: 'static-base:static-base:decorated:decorated'},
    source: `
      function decorate(value) {
        return function(...args) { return value.apply(this, args) + ':decorated'; };
      }
      class Base {
        method() { return 'base'; }
        static method() { return 'static-base'; }
      }
      class Subject extends Base {
        @decorate #instance() { return super.method(); }
        @decorate method() { return super.method() + ':' + this.#instance(); }
        @decorate static #static() { return super.method(); }
        @decorate static method() { return super.method() + ':' + this.#static(); }
      }
      globalThis.__decoratorContextResult = {instance: new Subject().method(), static: Subject.method()};
    `,
  },
];

async function execute(code, isModule = false) {
  const module = {exports: {}};
  const sandbox = {module, exports: module.exports};
  runInNewContext(code, sandbox, {filename: 'decorator-context.js', timeout: 1000});
  const result = await sandbox.__decoratorContextResult;
  if (isModule) result.defaultName = module.exports.default.name;
  return JSON.parse(JSON.stringify(result));
}

async function compileOracle(fixture) {
  if (fixture.oracle === 'native') return fixture.nativeSource;
  if (fixture.oracle === 'esbuild') {
    return (await transformWithEsbuild(fixture.source, {
      loader: 'ts',
      target: 'es2022',
      ...(fixture.isModule ? {format: 'cjs'} : {}),
    })).code;
  }
  const result = ts.transpileModule(fixture.source, {
    fileName: 'decorator-context.ts',
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: fixture.isModule ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext,
      experimentalDecorators: false,
      useDefineForClassFields: true,
    },
  });
  const errors = (result.diagnostics ?? []).filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error);
  assert.deepEqual(errors.map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')), []);
  return result.outputText;
}

test('context fixture oracles preserve specified semantics', async context => {
  for (const fixture of fixtures) {
    await context.test(fixture.name, async () => {
      assert.deepEqual(await execute(await compileOracle(fixture), fixture.isModule), fixture.expected);
    });
  }
});

let sucrase;
async function getSucrase() {
  sucrase ??= (async () => {
    const {outputFiles} = await build({
      entryPoints: [fileURLToPath(new URL('../src/index.ts', import.meta.url))],
      bundle: true,
      format: 'cjs',
      platform: 'node',
      target: 'es2022',
      write: false,
      define: {'import.meta.use': '__sucraseUse'},
      banner: {js: 'const __sucraseUse = () => ({});'},
    });
    const module = {exports: {}};
    runInNewContext(outputFiles[0].text, {module, exports: module.exports, require: ctsRequire});
    return module.exports;
  })();
  return sucrase;
}

for (const fixture of fixtures) {
  test(`Sucrase preserves class context: ${fixture.name}`, async () => {
    const {transform} = await getSucrase();
    let code = transform(fixture.source, {transforms: ['typescript'], filePath: 'decorator-context.ts'}).code;
    if (fixture.isModule) code = (await transformWithEsbuild(code, {format: 'cjs', target: 'es2022'})).code;
    assert.deepEqual(await execute(code, fixture.isModule), fixture.expected);
  });
}
