import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const sourcePath = fileURLToPath(new URL('../src/util/decoratorElements.ts', import.meta.url));
const {outputFiles} = await build({
  entryPoints: [sourcePath],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'es2022',
  write: false,
});
const {createElementAccessCode, createAutoAccessorCode} = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`
);

function createPublicAccess(kind, key) {
  const code = createElementAccessCode({kind, isPrivate: false}, 'key', null);
  return Function('key', `return class {static access = ${code};}.access;`)(key);
}

test('public access follows live properties, inherited keys, and element capabilities', () => {
  const key = Symbol('value');
  const receiver = Object.create({[key]: 2});
  const access = createPublicAccess('field', key);
  assert.equal(access.has(receiver), true);
  assert.equal(access.get(receiver), 2);
  assert.equal(access.set(receiver, 3), undefined);
  assert.equal(access.get(receiver), 3);
  assert.equal(Object.getOwnPropertyDescriptor(receiver, key).value, 3);
  assert.deepEqual(Object.keys(createPublicAccess('method', key)), ['has', 'get']);
  assert.deepEqual(Object.keys(createPublicAccess('getter', key)), ['has', 'get']);
  assert.deepEqual(Object.keys(createPublicAccess('setter', key)), ['has', 'set']);
});

test('public access reads boxed primitive receivers and rejects invalid has/set receivers', () => {
  const access = createPublicAccess('field', 'length');
  for (const receiver of [null, undefined]) {
    assert.throws(() => access.get(receiver), TypeError);
  }
  for (const receiver of [null, undefined, false, 2, 'value', Symbol('value'), 1n]) {
    assert.throws(() => access.has(receiver), TypeError);
    assert.throws(() => access.set(receiver, 1), TypeError);
  }
  assert.equal(access.get('value'), 5);
  assert.equal(access.get(false), undefined);
  assert.throws(() => access.set(Object.freeze({length: 1}), 2), TypeError);
  function receiver() {}
  assert.equal(access.get(receiver), 0);
});

test('private access preserves brands, live values, and inherited instances', () => {
  const fieldAccess = createElementAccessCode({kind: 'field', isPrivate: true}, 'unused', 'value');
  const methodAccess = createElementAccessCode({kind: 'method', isPrivate: true}, 'unused', 'method');
  const Example = Function(`return class {
    #value = 2;
    #method() {return this.#value;}
    static fieldAccess = ${fieldAccess};
    static methodAccess = ${methodAccess};
  };`)();
  class Derived extends Example {}
  const receiver = new Derived();
  assert.equal(Example.fieldAccess.has(receiver), true);
  assert.equal(Example.fieldAccess.has({}), false);
  assert.equal(Example.fieldAccess.set(receiver, 5), undefined);
  assert.equal(Example.methodAccess.get(receiver).call(receiver), 5);
  assert.throws(() => Example.fieldAccess.get({}), TypeError);
  assert.throws(() => Example.fieldAccess.set({}, 1), TypeError);
  assert.throws(() => Example.methodAccess.get({}), TypeError);
  assert.throws(() => Example.fieldAccess.has(2), TypeError);
});

test('public auto-accessors keep per-instance private storage and native descriptors', () => {
  const key = Symbol('value');
  const code = createAutoAccessorCode({
    isStatic: false, keyCode: 'key', privateName: null, storageName: 'storage', descriptorName: null,
  });
  const Example = Function('key', `return class {#storage = 1;${code.members}};`)(key);
  const first = new Example();
  const second = new Example();
  first[key] = 4;
  assert.equal(first[key], 4);
  assert.equal(second[key], 1);
  const descriptor = Object.getOwnPropertyDescriptor(Example.prototype, key);
  assert.equal(descriptor.enumerable, false);
  assert.equal(descriptor.configurable, true);
  assert.throws(() => descriptor.get.call({}), TypeError);
  assert.throws(() => descriptor.set.call({}, 2), TypeError);
  assert.equal(code.descriptor, null);
});

test('private auto-accessor wrappers observe descriptor replacements without exposing storage', () => {
  const code = createAutoAccessorCode({
    isStatic: false, keyCode: 'unused', privateName: 'value', storageName: 'storage',
    descriptorName: 'descriptor',
  });
  const access = createElementAccessCode({kind: 'accessor', isPrivate: true}, 'unused', 'value');
  const Example = Function(`let descriptor; return class {
    #storage = 1;
    ${code.members}
    static access = ${access};
    static {
      descriptor = ${code.descriptor};
      const original = descriptor.get;
      descriptor.get = function () {return Reflect.apply(original, this, []) * 2;};
      descriptor.get.call = () => {throw new Error('overridden call');};
    }
  };`)();
  const receiver = new Example();
  assert.equal(Example.access.get(receiver), 2);
  assert.equal(Example.access.set(receiver, 4), undefined);
  assert.equal(Example.access.get(receiver), 8);
  assert.deepEqual(Reflect.ownKeys(receiver), []);
  assert.throws(() => Example.access.get({}), TypeError);
});

test('static auto-accessors enforce the defining constructor brand', () => {
  const code = createAutoAccessorCode({
    isStatic: true, keyCode: '"value"', privateName: null, storageName: 'storage', descriptorName: null,
  });
  const Example = Function(`return class {static #storage = 1;${code.members}};`)();
  class Derived extends Example {}
  Example.value = 3;
  assert.equal(Example.value, 3);
  assert.throws(() => Derived.value, TypeError);
  assert.throws(() => {Derived.value = 4;}, TypeError);
});

test('static auto-accessors can use relocated storage while preserving private accessor brands', () => {
  const publicCode = createAutoAccessorCode({
    isStatic: true, keyCode: '"value"', privateName: null, storageName: 'unused',
    storageCode: 'readStorage(this).value', descriptorName: null,
  });
  const privateCode = createAutoAccessorCode({
    isStatic: true, keyCode: 'unused', privateName: 'value', storageName: 'unused',
    storageCode: 'readStorage(this).value', descriptorName: 'descriptor',
  });
  const accessCode = createElementAccessCode({kind: 'accessor', isPrivate: true}, 'unused', 'value');
  const {Original, Replacement} = Function(`
    let receiver;
    const storage = {value: 2};
    function readStorage(value) {
      if (value !== receiver) throw new TypeError('Invalid storage receiver');
      return storage;
    }
    let descriptor;
    class Original {
      ${publicCode.members}
      ${privateCode.members}
      static access = ${accessCode};
      static {descriptor = ${privateCode.descriptor};}
    }
    class Replacement extends Original {}
    receiver = Replacement;
    return {Original, Replacement};
  `)();
  assert.equal(Replacement.value, 2);
  Replacement.value = 5;
  assert.equal(Replacement.value, 5);
  assert.throws(() => Original.value, /Invalid storage receiver/);
  assert.equal(Original.access.has(Original), true);
  assert.equal(Original.access.has(Replacement), false);
  assert.throws(() => Original.access.get(Original), /Invalid storage receiver/);
  assert.throws(() => Original.access.get(Replacement), TypeError);
});
