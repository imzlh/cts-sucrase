import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const {outputFiles} = await build({
  entryPoints: [fileURLToPath(new URL('../src/util/decoratorHelpers.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'es2022',
  write: false,
});
const helpers = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
const sandbox = {};
runInNewContext(`${helpers.emitDecoratorHelperCode(['_privateChain'])};globalThis.chain=_privateChain;`, sandbox);

for (const [implementation, chain] of [['runtime', helpers.privateChain], ['emitted', sandbox.chain]]) {
  test(`${implementation} optional chains snapshot getters and preserve function receivers`, () => {
    const events = [];
    const receiver = {
      get method() {
        events.push('get');
        return function (value) {
          assert.equal(this, receiver);
          events.push(value);
          return receiver;
        };
      },
    };
    const cell = {hasValue: true, receiver, value: 'result'};
    assert.equal(chain(receiver).get('method').optional()?.call('call').private(cell).value, 'result');
    assert.deepEqual(events, ['get', 'call']);
    assert.equal(chain(null).optional()?.get(events.push('key')).private(cell).value, undefined);
    assert.equal(chain({method: null}).get('method').optional()?.call(events.push('argument')).value, undefined);
    assert.deepEqual(events, ['get', 'call']);
    assert.throws(() => chain({}).optional()?.private(cell).value, /Invalid private field access/);
  });

  test(`${implementation} public references preserve computed-key and assignment ordering`, () => {
    function exercise(makeReference) {
      const events = [];
      const first = {value: 1};
      const second = {value: 100};
      let current = first;
      const root = {get base() {events.push('base'); return current;}};
      const key = {[Symbol.toPrimitive]() {events.push('key'); return 'value';}};
      function computeKey() {events.push('compute'); current = second; return key;}
      const reference = makeReference(root, computeKey);
      reference.value += (events.push('rhs'), 2);
      return {events, first, second};
    }
    const expected = exercise((root, key) => {
      const base = root.base;
      const property = key();
      return {get value() {return base[property];}, set value(value) {base[property] = value;}};
    });
    assert.deepEqual(exercise((root, key) => chain(root).get('base').get(key())), expected);
    assert.deepEqual(expected, {
      events: ['base', 'compute', 'key', 'rhs', 'key'],
      first: {value: 3}, second: {value: 100},
    });
    const events = [];
    const key = {[Symbol.toPrimitive]() {events.push('coerce'); return 'value';}};
    assert.throws(() => {chain(null).get((events.push('key'), key)).value = (events.push('rhs'), 1);}, /TypeError|Cannot set/);
    assert.deepEqual(events, ['key', 'rhs']);
    assert.throws(() => {chain(Object.freeze({value: 1})).get('value').value = 2;}, /read only|readonly|assign/i);
    assert.throws(() => {chain(1).get('value').value = 2;}, /property|object/i);
  });

  test(`${implementation} private references delay brand checks and capture called functions`, () => {
    const receiver = {};
    const events = [];
    const cell = {hasValue: true, receiver, value: 1n};
    const reference = chain(receiver).private(cell);
    assert.equal(reference.value++, 1n);
    assert.equal(cell.value, 2n);
    reference.value &&= 4n;
    assert.equal(cell.value, 4n);
    assert.throws(() => {chain({}).private(cell).value = (events.push('rhs'), 2);}, /Invalid private field access/);
    assert.deepEqual(events, ['rhs']);
    const original = function (argument) {assert.equal(this, receiver); return argument;};
    cell.value = original;
    assert.equal(chain(receiver).private(cell).invoke((cell.value = null, 'captured')), 'captured');
    assert.equal(chain(receiver).private(cell).optionalInvoke?.(events.push('skipped')), undefined);
    cell.value = 1;
    assert.throws(() => chain(receiver).private(cell).invoke(events.push('non-callable-argument')), /function|callable/i);
    assert.deepEqual(events, ['rhs', 'non-callable-argument']);
    assert.throws(() => chain({}).private(cell).invoke(events.push('brand-argument')), /Invalid private field access/);
    assert.deepEqual(events, ['rhs', 'non-callable-argument']);
  });

  test(`${implementation} native private access and super calls retain their lexical receivers`, () => {
    const events = [];
    class Base {
      method(argument) {events.push(argument); return this;}
    }
    class Subject extends Base {
      #value = 'native';
      read() {
        return chain(this).optional()?.access(value => value.#value, (value, next) => value.#value = next).value;
      }
      write(value) {
        chain(this).access(value => value.#value, (value, next) => value.#value = next).value = value;
      }
      callSuper(cell) {
        return chain(super.method, this).optional()?.call('super').private(cell).value;
      }
    }
    const value = new Subject();
    const cell = {hasValue: true, receiver: value, value: 'lowered'};
    assert.equal(value.read(), 'native');
    value.write('changed');
    assert.equal(value.read(), 'changed');
    assert.equal(value.callSuper(cell), 'lowered');
    assert.deepEqual(events, ['super']);
  });

  test(`${implementation} chain calls and tags capture before argument evaluation`, () => {
    const events = [];
    const receiver = {
      get method() {
        events.push('get');
        return function (...args) {
          assert.equal(this, receiver);
          events.push('call');
          return args;
        };
      },
    };
    assert.deepEqual(chain(receiver).get('method').call(events.push('argument')).value, [2]);
    assert.deepEqual(events, ['get', 'argument', 'call']);
    events.length = 0;
    const tagged = chain(receiver).get('method').invoke`head${events.push('substitution')}tail`;
    assert.deepEqual([...tagged[0]], ['head', 'tail']);
    assert.deepEqual([...tagged[0].raw], ['head', 'tail']);
    assert.deepEqual(events, ['get', 'substitution', 'call']);
    const throwing = {get method() {events.push('throw'); throw new Error('getter');}};
    assert.throws(() => chain(throwing).get('method').call(events.push('argument')), /getter/);
    assert.equal(events.at(-1), 'throw');
  });

  test(`${implementation} computed await and yield stay in the surrounding evaluation`, async () => {
    const receiver = {};
    const events = [];
    const source = {get base() {events.push('base'); return {key: receiver};}};
    const cell = {hasValue: true, receiver, value: 'result'};
    async function read() {
      return chain(source).get('base').get(await (events.push('await'), Promise.resolve('key'))).private(cell).value;
    }
    assert.equal(await read(), 'result');
    assert.deepEqual(events, ['base', 'await']);
    function* iterate() {
      return chain(source).get('base').get(yield 'key').private(cell).value;
    }
    const iterator = iterate();
    assert.deepEqual(iterator.next(), {value: 'key', done: false});
    assert.deepEqual(iterator.next('key'), {value: 'result', done: true});
    assert.deepEqual(events, ['base', 'await', 'base']);
  });

  test(`${implementation} grouped references retain receivers and terminate optional short circuits`, () => {
    const events = [];
    const receiver = {get factory() {
      events.push('get');
      return function () {assert.equal(this, receiver); events.push('call'); return receiver;};
    }};
    const cell = {hasValue: true, receiver, value: 'result'};
    assert.equal(chain.group(chain(receiver).get('factory')).optional()?.call().private(cell).value, 'result');
    assert.deepEqual(events, ['get', 'call']);
    const skipped = chain(null).optional()?.get('factory');
    assert.equal(chain.group(skipped).optional()?.call(events.push('argument')).private(cell).value, undefined);
    assert.throws(() => chain.group(skipped).get((events.push('computed'), 'key')).value, /TypeError|Cannot read/);
    assert.deepEqual(events, ['get', 'call', 'computed']);
    const reference = chain(receiver).get('factory');
    assert.equal(chain.group(reference), reference);
    assert.equal(chain.group(chain.group(reference)), reference);
  });
}
