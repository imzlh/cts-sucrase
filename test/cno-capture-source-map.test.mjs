import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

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

const capture = await bundleEntry('cnoCapture.ts');
const { default: computeSourceMap } = (await bundleEntry('computeSourceMap.ts')).api;

function getSegments(sourceMap) {
  const flat = JSON.parse(sourceMap.mappings);
  return Array.from({ length: flat.length / 4 }, (_, index) => flat.slice(index * 4, index * 4 + 4));
}

function position(code, offset) {
  const lines = code.slice(0, offset).split('\n');
  return [lines.length - 1, lines[lines.length - 1].length];
}

test('capture entry keeps public option validation and token formatting out of its bundle', () => {
  for (const input of capture.inputs) {
    assert.doesNotMatch(input,
      /ts-interface-checker|lines-and-columns|\/Options(?:-gen-types)?\.ts$|\/formatTokens\.ts$/);
    assert.ok(!input.endsWith('/sucrase/src/index.ts'), input);
  }
});

for (const [label, source, jsx] of [
  ['TypeScript', 'type Removed = number;\nconst value: number = 42; throw new Error("capture-map");', false],
  ['TSX', 'const node: unknown = <span />; throw new Error("capture-map");', true],
]) {
  test(`capture maps original columns through ${label} removal on the throw line`, () => {
    const { code, sourceMap } = capture.api.transformCnoCapture(
      source, 'input.tsx', true, jsx, 'h', 'Fragment', 'compiled.js', true,
    );
    const original = position(source, source.indexOf('throw'));
    const generated = position(code, code.indexOf('throw'));
    assert.notDeepEqual(generated, original);
    assert.ok(getSegments(sourceMap).some(segment =>
      segment[0] === generated[0] && segment[1] === generated[1] &&
      segment[2] === original[0] && segment[3] === original[1]));
    assert.equal(sourceMap.file, 'compiled.js');
    assert.deepEqual(sourceMap.sources, ['input.tsx']);
  });
}

test('source maps sort relocated fragments by generated position without invented helper mappings', () => {
  const source = 'before();\nconst marker: number = 1;\nthrow problem;';
  const code = 'helper();\nthrow problem;\nconst marker = 1;';
  const tokens = [0, source.indexOf('marker'), source.indexOf('throw')].map(start => ({ start }));
  const mappings = new Int32Array([0, code.indexOf('marker') + 1, code.indexOf('throw') + 1]);
  const sourceMap = computeSourceMap(
    { code, mappings }, 'input.ts', { compiledFilename: 'compiled.js' }, source, tokens,
  );
  assert.deepEqual(getSegments(sourceMap), [[1, 0, 2, 0], [2, 6, 1, 6]]);
});

test('source maps let the final token own duplicate positions and omit removed EOF tokens', () => {
  const sourceMap = computeSourceMap(
    { code: 'value', mappings: new Int32Array([1, 1, 0, 6]) },
    'input.ts',
    { compiledFilename: 'compiled.js' },
    'const value: number',
    [0, 6, 11, 13].map(start => ({ start })),
  );
  assert.deepEqual(getSegments(sourceMap), [[0, 0, 0, 6]]);
  assert.deepEqual(getSegments(computeSourceMap(
    { code: '', mappings: new Int32Array([1]) },
    'input.ts', { compiledFilename: 'compiled.js' }, 'type Removed = 1;', [{ start: 0 }],
  )), []);
});

test('source maps retain distinct generated locations for the same original token offset', () => {
  const source = 'prefix;\nthrow failure;';
  const code = 'helper();\nthrow failure;\nmoreHelper();\nthrow failure;';
  const firstThrow = code.indexOf('throw');
  const secondThrow = code.lastIndexOf('throw');
  const sourceMap = computeSourceMap(
    {code, mappings: new Int32Array([secondThrow + 1, firstThrow + 1])},
    'input.ts', {compiledFilename: 'compiled.js'}, source,
    [{start: source.indexOf('throw')}, {start: source.indexOf('throw')}],
  );
  assert.deepEqual(getSegments(sourceMap), [[1, 0, 1, 0], [3, 0, 1, 0]]);
});

test('source and generated line terminators use independent line and UTF-16 column counts', () => {
  const source = 'a\r\nb\rc\u2028d\u2029😀value';
  const code = 'prefix\r\n😀value';
  const sourceMap = computeSourceMap(
    { code, mappings: new Int32Array([code.indexOf('value') + 1]) },
    'input.ts', { compiledFilename: 'compiled.js' }, source, [{ start: source.indexOf('value') }],
  );
  assert.deepEqual(getSegments(sourceMap), [[1, 2, 4, 2]]);
});

test('capture maps relocated decorator expressions and a transformed method body to their own tokens', () => {
  const source = `
function makeDecorator(value: number) { return function(subject: any) { return subject; }; }
@makeDecorator(1 as number)
class Subject {
  @makeDecorator(2)
  method(): never { const value: number = 1; throw new Error("mapped-decorator"); }
}
`;
  const { code, sourceMap } = capture.api.transformCnoCapture(
    source, 'decorated.ts', true, false, 'h', 'Fragment', 'compiled.js', true,
  );
  const segments = getSegments(sourceMap);
  for (const marker of ['makeDecorator(1', 'makeDecorator(2', 'throw new Error']) {
    assert.equal(code.split(marker).length, 2, `${marker} must appear once in the generated code`);
    const generated = position(code, code.indexOf(marker));
    const original = position(source, source.indexOf(marker));
    assert.ok(segments.some(segment =>
      segment[0] === generated[0] && segment[1] === generated[1] &&
      segment[2] === original[0] && segment[3] === original[1]), marker);
  }
  const Subject = new Function(`${code}\nreturn Subject;`)();
  assert.throws(() => new Subject().method(), /mapped-decorator/);
});

test('capture maps computed decorated names, nested classes, and field bodies to original tokens', () => {
  const source = `
function identity(value: unknown) { return value; }
function computed(label: string) { return label; }
@identity
class Subject {
  @identity [computed("member-key")](): number { return 1; }
  field = (() => { const removed: number = 1; throw new Error("field-body"); })();
  static Inner = @identity class Nested {
    @identity method(): never { throw new Error("nested-body"); }
  };
}
`;
  const {code, sourceMap} = capture.api.transformCnoCapture(
    source, 'nested.ts', true, false, 'h', 'Fragment', 'compiled.js', true,
  );
  const segments = getSegments(sourceMap);
  const markers = ['computed("member-key")', 'throw new Error("field-body")', 'throw new Error("nested-body")'];
  for (const marker of markers) {
    const original = position(source, source.indexOf(marker));
    let generatedOffset = code.indexOf(marker);
    assert.notEqual(generatedOffset, -1, marker);
    while (generatedOffset !== -1) {
      const generated = position(code, generatedOffset);
      assert.ok(segments.some(segment =>
        segment[0] === generated[0] && segment[1] === generated[1] &&
        segment[2] === original[0] && segment[3] === original[1]), marker);
      generatedOffset = code.indexOf(marker, generatedOffset + marker.length);
    }
  }
  const firstMappedOffset = segments[0][0] === 0 ? segments[0][1] : code.indexOf('\n');
  assert.ok(firstMappedOffset > 0, 'helper prefix must not acquire a source mapping');
  assert.ok(!segments.some(segment => segment[0] === 0 && segment[1] === 0));
  const Subject = new Function(`${code}\nreturn Subject;`)();
  assert.equal(Subject.prototype['member-key'](), 1);
  assert.throws(() => new Subject(), /field-body/);
  assert.throws(() => new Subject.Inner().method(), /nested-body/);
});

test('capture keeps computed field names and mapped nested bodies across delayed and reentrant instances', () => {
  const source = `
const events: string[] = [];
function identity(value: unknown) { return value; }
function make(label: string, nested = false) {
  const key = {[Symbol.toPrimitive](hint: string) {
    events.push(label + ":" + hint);
    if (nested) {
      const Inner = make("inner");
      events.push("inner:" + new Inner().inner.name);
    }
    return label;
  }};
  @identity class Outer {
    [key] = @identity class {
      method(): never { throw new Error("delayed-nested-body"); }
    };
  }
  return Outer;
}
const First = make("first", true);
const Second = make("second");
const first = new First(), second = new Second(), repeated = new First();
`;
  const {code, sourceMap} = capture.api.transformCnoCapture(
    source, 'delayed-nested.ts', true, false, 'h', 'Fragment', 'compiled.js', true,
  );
  const marker = 'throw new Error("delayed-nested-body")';
  assert.equal(code.split(marker).length, 2);
  const generated = position(code, code.indexOf(marker));
  const original = position(source, source.indexOf(marker));
  assert.ok(getSegments(sourceMap).some(segment =>
    segment[0] === generated[0] && segment[1] === generated[1] &&
    segment[2] === original[0] && segment[3] === original[1]));
  const result = new Function(`${code}\nreturn {events, first, second, repeated};`)();
  assert.deepEqual(result.events, ['first:string', 'inner:string', 'inner:inner', 'second:string']);
  assert.deepEqual([result.first.first.name, result.second.second.name, result.repeated.first.name],
    ['first', 'second', 'first']);
  assert.notEqual(result.first.first, result.repeated.first);
  for (const constructor of [result.first.first, result.second.second, result.repeated.first]) {
    assert.throws(() => new constructor().method(), /delayed-nested-body/);
  }
});
