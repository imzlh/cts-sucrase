import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build, transform as transformWithEsbuild } from 'esbuild';

const sourceDir = resolve(dirname(fileURLToPath(import.meta.url)), '../src');

async function bundleEntry(name) {
  const result = await build({
    entryPoints: [resolve(sourceDir, name)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'es2024',
    write: false,
    metafile: true,
    define: { 'import.meta.use': '__sucraseUse' },
    // Inspect the public source-map path's native input without a circu.js host.
    banner: { js: `const __sucraseUse = () => ({
      sourceMapMappingsEncode: (segments, length) =>
        JSON.stringify([...segments.subarray(0, length)])
    });` },
  });
  return {
    api: await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`),
    inputs: Object.keys(result.metafile.inputs).map(path => path.replaceAll('\\', '/')),
  };
}

const narrow = await bundleEntry('cno.ts');
const publicEntry = await bundleEntry('index.ts');

test('CNO entry excludes public validation, token formatting, and source-map modules', () => {
  for (const input of narrow.inputs) {
    assert.doesNotMatch(input,
      /ts-interface-checker|lines-and-columns|\/Options(?:-gen-types)?\.ts$|\/formatTokens\.ts$|\/computeSourceMap\.ts$/);
    assert.ok(!input.endsWith('/sucrase/src/index.ts'), input);
  }
  assert.ok(publicEntry.inputs.some(input => input.includes('ts-interface-checker')));
  assert.ok(publicEntry.inputs.some(input => input.endsWith('/computeSourceMap.ts')));
});

const fixtures = [
  ['TS exports', 'export interface Shape { value: number }\nexport const value: number = 42;', true, false],
  ['plain JS', 'export const value = 42;', false, false],
  ['JSX', 'import React from "react"; export const node = <div title="a &amp; b">x</div>;', false, true],
  ['TSX', 'import React, {type FC} from "react"; const node: FC = <>x<span /></>;', true, true],
  ['class fields', 'class A { public x: number; view = <span />; }', true, true],
  ['import attributes', 'import bytes from "./raw" with { type: "bytes" }; console.log(bytes);', true, false],
  ['unused imports', 'import { Foo } from "m"; type T = Foo;', true, false],
  ['CTS import-equals', 'import unused = require("./side-effect");', true, false],
];

for (const [label, code, typescript, jsx] of fixtures) {
  test(`CNO entry preserves public transform behavior: ${label}`, () => {
    for (const keepUnusedImports of [true, false, true]) {
      for (const [jsxPragma, jsxFragmentPragma] of [
        ['React.createElement', 'React.Fragment'],
        ['h', 'Fragment'],
      ]) {
        const filePath = `${label}.tsx`;
        const options = {
          transforms: [...(typescript ? ['typescript'] : []), ...(jsx ? ['jsx'] : [])],
          disableESTransforms: true,
          production: false,
          jsxPragma,
          jsxFragmentPragma,
          filePath,
          keepUnusedImports,
          preserveImportAttributes: true,
        };
        const args = [code, filePath, typescript, jsx, jsxPragma, jsxFragmentPragma];
        const expected = publicEntry.api.transform(code, options).code;
        assert.equal(narrow.api.transformCnoCode(...args, keepUnusedImports), expected);
        assert.equal(publicEntry.api.transformCnoCode(...args, keepUnusedImports), expected);
        if (!keepUnusedImports) {
          assert.deepEqual(narrow.api.transformCno(...args), {code: expected});
          assert.deepEqual(publicEntry.api.transformCno(...args), {code: expected});
        }
      }
    }
  });
}

test('CNO syntax errors retain filename and parser location', () => {
  const code = 'const x: number = ;';
  const args = [code, 'bad.ts', true, false, 'React.createElement', 'React.Fragment'];
  function capture(api) {
    try {
      api.transformCnoCode(...args);
      assert.fail('syntax error must throw');
    } catch (error) {
      assert.match(error.message, /^Error transforming bad\.ts:/);
      assert.equal(error.loc.line, 1);
      assert.equal(typeof error.loc.column, 'number');
      return {name: error.name, message: error.message, pos: error.pos, loc: {...error.loc}};
    }
  }
  assert.deepEqual(capture(narrow.api), capture(publicEntry.api));
  assert.equal(narrow.api.transformCnoCode('const x: number = 1;', ...args.slice(1)), 'const x = 1;');
});

test('internal CJS prepass strips TypeScript while preserving decorators and native fields', () => {
  const source = [
    'function sealed(value: Function) { return value; }',
    '@sealed',
    'class Example {',
    '  @sealed',
    '  value: number = 1;',
    '}',
  ].join('\n');
  const result = narrow.api.transformCnoCode(
    source,
    'decorated.ts',
    true,
    false,
    'React.createElement',
    'React.Fragment',
    true,
    true,
  );
  assert.match(result, /@sealed\s+class Example/);
  assert.match(result, /@sealed\s+value = 1;/);
  assert.doesNotMatch(result, /: number|: Function/);
  assert.equal(result.split('\n').length, source.split('\n').length);
});

test('ordinary CNO transforms execute standard class and method decorators', () => {
  const source = `
    function replace(value: any) {
      return class Replacement extends value { static replaced = true; };
    }
    function wrap(value: any) {
      return function(this: unknown) { return value.call(this) + 2; };
    }
    @replace
    class Example {
      field: number = 40;
      @wrap method(): number { return this.field; }
    }
  `;
  for (const entry of [narrow.api, publicEntry.api]) {
    const code = entry.transformCnoCode(
      source,
      'decorated.ts',
      true,
      false,
      'React.createElement',
      'React.Fragment',
    );
    const result = new Function(`${code}\nreturn {
      value: new Example().method(), replacement: Example.replaced,
    };`)();
    assert.deepEqual(result, {value: 42, replacement: true});
  }
});

for (const jsxRuntime of ['classic', 'preserve']) {
  test(`public ${jsxRuntime} JSX keeps decorated class component identities`, async () => {
    const source = `
      const React = {createElement(type, props, ...children) {return {type, props, children};}};
      function replace(value: any) {
        return class Replacement extends value {static Item = () => 'item';};
      }
      @replace class Subject {
        static render() {
          return <Subject.Item Subject={Subject}><Subject /><subject /></Subject.Item>;
        }
      }
    `;
    const transformed = publicEntry.api.transform(source, {
      transforms: ['typescript', 'jsx'],
      jsxRuntime,
      disableESTransforms: true,
    });
    const code = jsxRuntime === 'preserve'
      ? (await transformWithEsbuild(transformed.code, {loader: 'jsx', target: 'es2022'})).code
      : transformed.code;
    const {Subject, node} = new Function(`${code}\nreturn {Subject, node: Subject.render()};`)();
    assert.equal(node.type, Subject.Item);
    assert.equal(node.props.Subject, Subject);
    assert.equal(node.children[0].type, Subject);
    assert.equal(node.children[1].type, 'subject');
  });
}

for (const decorateOuter of [false, true]) {
  test(`computed field class names survive delay and reentry with ${decorateOuter ? 'decorated' : 'ordinary'} outer classes`, async () => {
    const source = `
      const events: string[] = [];
      function identity(value: unknown, context: {name: string}) {
        events.push('decorate:' + context.name + ':' + value.name);
        return value;
      }
      function make(label: string, nested = false) {
        const key = {[Symbol.toPrimitive](hint: string) {
          events.push(label + ':' + hint);
          if (nested) {
            const Inner = make('inner');
            events.push('inner:' + new Inner().inner.name);
          }
          return label;
        }};
        ${decorateOuter ? '@identity' : ''} class Outer {
          [key] = @identity class {static originalName = this.name;};
        }
        return Outer;
      }
      const First = make('first', true), Second = make('second');
      const first = new First(), second = new Second(), repeated = new First();
    `;
    const {code: nativeSource} = await transformWithEsbuild(source.replaceAll('@identity', ''), {
      loader: 'ts',
      target: 'esnext',
    });
    const read = `return {
      names: [first.first.name, second.second.name, repeated.first.name],
      originalNames: [first.first.originalName, second.second.originalName, repeated.first.originalName],
      distinct: first.first !== repeated.first,
    };`;
    const expected = new Function(`${nativeSource}\n${read}`)();
    for (const entry of [narrow.api, publicEntry.api]) {
      const code = entry.transformCnoCode(source, 'computed-field.ts', true, false, 'h', 'Fragment');
      const result = new Function(`${code}\nreturn {value: (() => {${read}})(), events};`)();
      assert.deepEqual(result.value, expected);
      assert.deepEqual(result.events.filter(event => !event.startsWith('decorate:')),
        ['first:string', 'inner:string', 'inner:inner', 'second:string']);
      assert.deepEqual(result.events.filter(event => event.startsWith('decorate:') && !event.includes(':Outer:')),
        ['decorate:inner:inner', 'decorate:first:first', 'decorate:second:second', 'decorate:first:first']);
    }
  });
}

test('ordinary computed-field containers retain native anonymous names and static name descriptors', async context => {
  for (const [label, body, read] of [
    ['binding name', 'const Outer = class {["field"] = @identity class {};};',
      '[Outer.name, new Outer().field.name]'],
    ['anonymous return', 'const Outer = (() => class {["field"] = @identity class {};})();',
      '[Outer.name, new Outer().field.name]'],
    ['symbol field', 'const key = Symbol("field"); const Outer = class {[key] = @identity class {};};',
      '[Outer.name, new Outer()[key].name]'],
    ['empty symbol field', 'const key = Symbol(""); const Outer = class {[key] = @identity class {};};',
      '[Outer.name, new Outer()[key].name]'],
    ['anonymous symbol field', 'const key = Symbol(); const Outer = class {[key] = @identity class {};};',
      '[Outer.name, new Outer()[key].name]'],
    ['computed object class', 'const object = {["outer"]: class {["field"] = @identity class {};}}; const Outer = object.outer;',
      '[Outer.name, new Outer().field.name]'],
    ['symbol object class', 'const key = Symbol("outer"); const object = {[key]: class {["field"] = @identity class {};}}; const Outer = object[key];',
      '[Outer.name, new Outer().field.name]'],
    ['static name method', 'const Outer = class {static name() {return "method";} ["field"] = @identity class {};};',
      '[typeof Outer.name, Outer.name(), describe(Outer), new Outer().field.name]'],
    ['static name getter', 'const Outer = class {static get name() {return "getter";} ["field"] = @identity class {};};',
      '[Outer.name, describe(Outer), new Outer().field.name]'],
    ['static name field', 'const Outer = class {static name = "field"; ["field"] = @identity class {};};',
      '[Outer.name, describe(Outer), new Outer().field.name]'],
    ['nested anonymous field', 'class Holder {["outer"] = class {["inner"] = @identity class {};};} const Outer = new Holder().outer;',
      '[Outer.name, new Outer().inner.name]'],
    ['computed object static name method', 'const object = {["outer"]: class {static name() {return "method";} ["inner"] = @identity class {};}}; const Outer = object.outer;',
      '[Outer.name, describe(Outer), new Outer().inner.name]'],
    ['repeated anonymous evaluation', 'function make(key) {return class {[key] = @identity class {};};} const First = make("first"), Second = make("second");',
      '[First.name, Second.name, new First().first.name, new Second().second.name, new First().first.name]'],
  ]) {
    await context.test(label, () => {
      const source = `function identity(value) {return value;}
        function describe(value) {
          const descriptor = Object.getOwnPropertyDescriptor(value, "name");
          return {
            valueType: typeof descriptor.value,
            getType: typeof descriptor.get,
            setType: typeof descriptor.set,
            writable: descriptor.writable,
            configurable: descriptor.configurable,
            enumerable: descriptor.enumerable,
          };
        }
        ${body}\nreturn ${read};`;
      const expected = new Function(source.replaceAll('@identity', ''))();
      for (const entry of [narrow.api, publicEntry.api]) {
        const code = entry.transformCnoCode(source, 'ordinary-field-names.ts', true, false, 'h', 'Fragment');
        assert.deepEqual(new Function(code)(), expected);
      }
    });
  }
});

test('ordinary class transforms do not rescan parser class metadata', async () => {
  const {outputFiles} = await build({
    stdin: {
      contents: `export {getSucraseContext} from "./context";
        export {default as RootTransformer} from "./transformers/RootTransformer";`,
      resolveDir: sourceDir,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  });
  const {getSucraseContext, RootTransformer} = await import(
    `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`,
  );
  const count = 2000;
  const source = Array.from({length: count}, (_, index) =>
    `class C${index} {field: number = ${index}; method() {return this.field;}}`).join('\n');
  const flags = {isJSXEnabled: false, isTypeScriptEnabled: true, isFlowEnabled: false};
  const options = {transforms: ['typescript'], disableESTransforms: true};
  const context = getSucraseContext(source, options, flags);
  let classReads = 0;
  context.classes = new Proxy(context.classes, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^(0|[1-9][0-9]*)$/.test(key)) classReads++;
      return Reflect.get(target, key, receiver);
    },
  });
  const result = new RootTransformer(context, flags, options).transform();
  assert.equal(classReads, 0);
  assert.doesNotMatch(result.code, /: number/);
  assert.equal(new Function(`${result.code}\nreturn new C${count - 1}().method();`)(), count - 1);
});

test('computed inferred class names override static name methods before user initialization', () => {
  const source = `
    function identity(value) {return value;}
    const events = [];
    const object = {
      ["Computed"]: class {
        static {events.push(["computed", this.name]);}
        static name() {return "method";}
        ["nested"] = @identity class {};
      },
      Plain: class {
        static {events.push(["plain", typeof this.name]);}
        static name() {return "method";}
        ["nested"] = @identity class {};
      },
    };
    return {
      names: [object.Computed.name, object.Plain.name()],
      events,
      nestedNames: [new object.Computed().nested.name, new object.Plain().nested.name],
    };
  `;
  const expected = new Function(source.replaceAll('@identity ', ''))();
  assert.deepEqual(expected.names, ['Computed', 'method']);
  assert.deepEqual(expected.events, [['computed', 'Computed'], ['plain', 'function']]);
  for (const entry of [narrow.api, publicEntry.api]) {
    const code = entry.transformCnoCode(source, 'computed-class-names.ts', true, false, 'h', 'Fragment');
    assert.deepEqual(new Function(code)(), expected);
  }
});

test('decorated field initializers lift nested class expressions without changing outer names', () => {
  for (const body of [
    'const Outer = class {["field"] = @identity class {};};',
    'const Outer = (() => class {["field"] = @identity class {};})();',
  ]) {
    const source = `function identity(value) {return value;}\n${body}\nreturn [Outer.name, new Outer().field.name];`;
    const expected = new Function(source.replaceAll('@identity ', ''))();
    for (const entry of [narrow.api, publicEntry.api]) {
      const code = entry.transformCnoCode(source, 'decorated-field.ts', true, false, 'h', 'Fragment');
      assert.deepEqual(new Function(code)(), expected, body);
    }
  }
});

test('public transform retains strict option validation and Flow support', () => {
  const {transform} = publicEntry.api;
  assert.throws(() => transform('const x = 1;', {transforms: ['unknown']}));
  assert.throws(() => transform('const x = 1;', {transforms: ['typescript'], extra: true}));
  assert.throws(() => transform('const x = 1;', {transforms: ['typescript'], jsxPragma: 42}));
  assert.equal(transform('// @flow\nconst x: number = 1;\n', {transforms: ['flow']}).code,
    '// \nconst x = 1;\n');
});

test('public diagnostics and native source maps preserve resource declarations', () => {
  const {transform, getFormattedTokens} = publicEntry.api;
  assert.match(getFormattedTokens('const value: number = 1;', {transforms: ['typescript']}), /Location/);
  const {code, sourceMap} = transform('using resource: Resource = getResource();\nconst b: string = "x";', {
    transforms: ['typescript'],
    filePath: 'input.ts',
    sourceMapOptions: {compiledFilename: 'output.js'},
  });
  assert.equal(sourceMap.version, 3);
  assert.equal(sourceMap.file, 'output.js');
  assert.deepEqual(sourceMap.sources, ['input.ts']);
  assert.deepEqual(sourceMap.names, []);
  assert.ok(code.includes('using resource = getResource()'), code);
  assert.ok(code.includes('const b = "x"'), code);
  const nativeSegments = JSON.parse(sourceMap.mappings);
  assert.ok(nativeSegments.length > 0);
  assert.equal(nativeSegments.length % 4, 0);
  assert.ok(nativeSegments.some((value, index) => index % 4 === 0 && value === 1));
  assert.throws(() => transform('const a: number = 1;', {
    transforms: ['typescript'],
    sourceMapOptions: {compiledFilename: 'output.js'},
  }), /filePath must be specified/);
});

test('export enum members may share the enum binding name', async () => {
  const source = 'export enum A { A, B }\nexport const v = A.A;\n';
  for (const entry of [narrow.api, publicEntry.api]) {
    const code = entry.transformCnoCode(source, 'enum.ts', true, false, 'h', 'Fragment');
    assert.doesNotMatch(code, /\(\s*A\s*\)\s*\{[^}]*\bconst\s+A\b/);
    assert.ok(code.includes('A[A["A"]') || code.includes("A[A['A']") || code.includes('A["A"]'), code);
    assert.ok(!code.includes('export enum'), code);
    const result = await import(`data:text/javascript,${encodeURIComponent(code)}`);
    assert.equal(result.v, 0);
    assert.equal(result.A.B, 1);
  }
});

test('public TypeScript transforms distinguish runtime and type-only imports', () => {
  const {transform} = publicEntry.api;
  const typeOnly = transform('import { Foo } from "m"; type T = Foo;', {
    transforms: ['typescript'],
  });
  assert.ok(!typeOnly.code.includes('import { Foo }'), typeOnly.code);
  const runtime = transform('import { Foo as Bar, type Baz as Qux } from "m"; console.log(Bar);', {
    transforms: ['typescript'],
  });
  assert.ok(runtime.code.includes('Foo as Bar'), runtime.code);
  assert.ok(runtime.code.includes('console.log(Bar)'), runtime.code);
  assert.ok(!runtime.code.includes('Baz'), runtime.code);
});

test('CNO entries preserve import attributes while the public default removes them', () => {
  const source = 'import bytes from "./hello.ts" with { type: "bytes" }; console.log(bytes);';
  for (const entry of [narrow.api, publicEntry.api]) {
    const code = entry.transformCnoCode(source, 'main.ts', true, false, 'h', 'Fragment');
    assert.ok(code.includes('with { type: "bytes" }'), code);
  }
  const generic = publicEntry.api.transform(source, {transforms: ['typescript']});
  assert.ok(!generic.code.includes('with { type: "bytes" }'), generic.code);
});

test('import elision ignores locally shadowed imported names', () => {
  const {code} = publicEntry.api.transform('import { Foo } from "m"; function f(){ const Foo = 1; return Foo; }', {
    transforms: ['typescript'],
  });
  assert.ok(!code.includes('import { Foo }'), code);
  assert.ok(code.includes('const Foo = 1'), code);
});

test('type-only exports erase while merged values and following statements survive', async () => {
  const cases = [
    {
      source: 'export interface D { a: number }\nexport interface D { b: string }\nexport const v = 1;\n',
      values: {v: 1},
    },
    {
      source: 'export type A = { value: [number, { method(): void; }] };\nexport interface B { x: 1 }\nexport const v = 2;',
      values: {v: 2},
    },
    {
      source: 'export type T = `prefix${number}`\nexport declare type D = { x: number }\nexport declare interface I { value: D }\nexport const v = 3',
      values: {v: 3},
    },
    {
      source: 'export interface OnlyType {}\nexport type Alias = OnlyType;\nexport { OnlyType, Alias as Renamed };\nexport default OnlyType;',
      values: {},
    },
    {
      source: 'interface M { a: number }\nconst M = 4;\nexport { M };\nexport default M;',
      values: {M: 4, default: 4},
    },
    {
      source: 'export interface M { a: number }\nexport const M = 5;\nexport default M;',
      values: {M: 5, default: 5},
    },
    {
      source: 'interface L { x: number }\nexport { type L };\nexport const v = 1;\n',
      values: {v: 1},
    },
    {
      source: 'export const a = 1;\nexport function f() { return 2; }\nexport class C {}\n',
      names: ['C', 'a', 'f'],
      values: {a: 1},
    },
    {
      source: 'interface Internal { x: number }\nexport const v = 1;\n',
      values: {v: 1},
    },
    {
      source: 'export type { User, Admin as Administrator };\nexport type {};\nexport const v = 6;',
      values: {v: 6},
    },
    {
      source: 'export type { User, Admin } from "./missing-types" with { type: "json" };\nexport type * from "./missing-types";\nexport type * as Namespace from "./missing-types"\nexport const v = 7;',
      values: {v: 7},
    },
  ];
  for (const {source, values, names = Object.keys(values).sort()} of cases) {
    for (const keepUnusedImports of [false, true]) {
      const outputs = [
        narrow.api.transformCnoCode(source, 'exports.ts', true, false, 'h', 'Fragment', keepUnusedImports),
        publicEntry.api.transformCnoCode(source, 'exports.ts', true, false, 'h', 'Fragment', keepUnusedImports),
        publicEntry.api.transform(source, {transforms: ['typescript'], keepUnusedImports}).code,
      ];
      for (const code of outputs) {
        const namespace = await import(`data:text/javascript,${encodeURIComponent(code)}`);
        assert.deepEqual(Object.keys(namespace), names, code);
        for (const [name, value] of Object.entries(values)) assert.equal(namespace[name], value, code);
        if (namespace.f) assert.equal(namespace.f(), 2);
        assert.doesNotMatch(code, /undefined|missing-types|interface|Namespace/);
      }
    }
  }
});

test('Flow type exports erase through the public transform without loading type dependencies', async () => {
  const source = [
    'export interface Shape { value: number }',
    'export type Alias = { value: number };',
    'export type { Shape };',
    'export type { Missing } from "./missing-types";',
    'export type * from "./missing-types";',
    'export const value: number = 8;',
  ].join('\n');
  for (const keepUnusedImports of [false, true]) {
    const {code} = publicEntry.api.transform(source, {transforms: ['flow'], keepUnusedImports});
    const namespace = await import(`data:text/javascript,${encodeURIComponent(code)}`);
    assert.deepEqual(Object.keys(namespace), ['value']);
    assert.equal(namespace.value, 8);
    assert.doesNotMatch(code, /undefined|missing-types|interface|Alias|Shape/);
  }
});

test('disabled ES transforms retain native class fields and remove declared accessors', () => {
  const {code} = publicEntry.api.transform('class A { public x: number; static accessor y: string = "y"; declare accessor z: boolean; }', {
    transforms: ['typescript'],
    disableESTransforms: true,
  });
  assert.ok(code.includes('class A {  x; static accessor y = "y"; ; }'), code);
  assert.ok(!code.includes('declare accessor'), code);
});

test('native class field initializers transform JSX once', () => {
  const {code} = publicEntry.api.transform('class A { view = <span />; }', {
    transforms: ['typescript', 'jsx'],
    disableESTransforms: true,
    filePath: 'field.tsx',
  });
  assert.ok(code.includes('class A { view = React.createElement'), code);
  assert.ok(!code.includes('__init'), code);
});

test('generated JSX names avoid source collisions', () => {
  const {code} = publicEntry.api.transform('const _jsxFileName = 1; <div />;', {
    transforms: ['jsx'],
    filePath: 'x.jsx',
  });
  assert.ok(code.includes('const _jsxFileName2 = "x.jsx";'), code);
  assert.ok(code.includes('fileName: _jsxFileName2'), code);
});

test('JSX-only transforms preserve imports and exports', () => {
  const {code} = publicEntry.api.transform('import React from "react"; export const node = <div />; export { node as view };', {
    transforms: ['jsx'],
    filePath: 'view.jsx',
  });
  assert.ok(code.includes('import React from "react";'), code);
  assert.ok(code.includes('export const node = React.createElement'), code);
  assert.ok(code.includes('export { node as view };'), code);
});

test('automatic JSX runtime emits direct helper imports', () => {
  const {code} = publicEntry.api.transform('const node = <><span />text</>;', {
    transforms: ['jsx'],
    jsxRuntime: 'automatic',
    filePath: 'auto.jsx',
  });
  assert.match(code, /import \{[^}]*jsxDEV as _jsxDEV[^}]*\} from "react\/jsx-dev-runtime";/);
  assert.match(code, /import \{[^}]*Fragment as _Fragment[^}]*\} from "react\/jsx-dev-runtime";/);
  assert.ok(code.includes('_jsxDEV(_Fragment'), code);
});

test('JSX strings preserve normalized whitespace and decoded entities', () => {
  const {code} = publicEntry.api.transform(`const node = <div title="a
\t b &amp; c &quot;q&quot; &apos;s&apos; &lt;x&gt;">x
  y &#33; &#x3f;</div>;`, {
    transforms: ['jsx'],
    filePath: 'space.jsx',
  });
  assert.ok(code.includes('title: "a b & c \\"q\\" \'s\' <x>"'), code);
  assert.ok(code.includes('"x y ! ?"'), code);
});

test('hyphenated JSX props retain quotes', () => {
  const {code} = publicEntry.api.transform('const node = <div data-id="a" />;', {
    transforms: ['jsx'],
    filePath: 'prop.jsx',
  });
  assert.ok(code.includes("'data-id': \"a\""), code);
});

test('duplicate JSX keys preserve newlines from discarded expressions', () => {
  const {code} = publicEntry.api.transform('const node = <div key={first(\n1,\n2)} key={second} />;', {
    transforms: ['jsx'],
    jsxRuntime: 'automatic',
    filePath: 'dup.jsx',
  });
  assert.ok(code.includes('{\n\n}'), code);
  assert.ok(!code.includes('first'), code);
  assert.ok(code.includes('second'), code);
});

test('tokenizer lookahead skips comments between typed declarations', () => {
  const {code} = publicEntry.api.transform('const a: number = 1 /* block */\n// line\nconst b: string = "b";', {
    transforms: ['typescript'],
  });
  assert.ok(code.includes('const a = 1'), code);
  assert.ok(code.includes('const b = "b"'), code);
});

test('TSX fragment import elision retains the React runtime import', () => {
  const {code} = publicEntry.api.transform('import React, { type FC } from "react"; const node = <>x</>;', {
    transforms: ['typescript', 'jsx'],
    filePath: 'frag.tsx',
  });
  assert.ok(code.includes('import React'), code);
  assert.ok(code.includes('React.Fragment'), code);
  assert.ok(!code.includes('FC'), code);
});

test('React displayName uses the parent directory for index files', () => {
  const {code} = publicEntry.api.transform('export default React.createClass({render(){return <div />;}});', {
    transforms: ['jsx'],
    filePath: 'components/Card/index.jsx',
  });
  assert.ok(code.includes("displayName: 'Card'"), code);
});
