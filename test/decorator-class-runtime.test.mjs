import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

async function loadModule(path) {
  const {outputFiles} = await build({
    entryPoints: [fileURLToPath(new URL(path, import.meta.url))],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'es2022',
    write: false,
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
}

const helpers = await loadModule('../src/util/decoratorHelpers.ts');
const runtime = await loadModule('../src/util/decoratorClassRuntime.ts');
const sandbox = {};
runInNewContext(`${helpers.emitDecoratorHelperCode([
  '_captureDecoratorElement', '_registerDecoratorClass', '_decoratorClassState',
  '_decoratorClassBinding', '_finishDecoratorClass', '_setDecoratorFunctionName',
  '_captureDecoratorName', '_takeDecoratorName',
  '_captureDecoratorFieldName', '_getDecoratorFieldName',
  '_decorateClassDefinition', '_initializeClassDefinition',
  '_setAnonymousDecoratorClassName',
  '_captureDecoratorOriginal', '_registerDecoratorStaticHost', '_decoratorStaticBase',
])};globalThis.helpers={
  captureDecoratorElement:_captureDecoratorElement,
  captureDecoratorName:_captureDecoratorName,
  takeDecoratorName:_takeDecoratorName,
  captureDecoratorFieldName:_captureDecoratorFieldName,
  getDecoratorFieldName:_getDecoratorFieldName,
  decorateClassDefinition:_decorateClassDefinition,
  initializeClassDefinition:_initializeClassDefinition,
  setAnonymousDecoratorClassName:_setAnonymousDecoratorClassName,
  captureDecoratorOriginal:_captureDecoratorOriginal,
  registerDecoratorStaticHost:_registerDecoratorStaticHost,
  decoratorStaticBase:_decoratorStaticBase,
  registerDecoratorClass:_registerDecoratorClass,
  decoratorClassState:_decoratorClassState,
  decoratorClassBinding:_decoratorClassBinding,
  finishDecoratorClass:_finishDecoratorClass,
  setDecoratorFunctionName:_setDecoratorFunctionName,
};`, sandbox);

for (const [implementation, api, symbolPrototype] of [
  ['runtime', runtime, Symbol.prototype],
  ['emitted', sandbox.helpers, runInNewContext('Symbol.prototype', sandbox)],
]) {
  test(`${implementation} class markers retain source entries and consume property keys exactly once`, () => {
    const conversions = [];
    const decorators = [() => {}];
    const key = {[Symbol.toPrimitive](hint) {conversions.push(hint); return 'duplicate';}};
    const first = api.captureDecoratorElement(decorators, key, 1);
    const second = api.captureDecoratorElement([], 'duplicate', 4);
    const staticKey = Symbol('static');
    const third = api.captureDecoratorElement([], staticKey, 7);
    class Original {
      [first]() {return 'first';}
      [second]() {return 'second';}
      static [third]() {return 'static';}
    }
    const state = api.registerDecoratorClass(Original);
    assert.deepEqual(conversions, ['string']);
    assert.equal(state.original, Original);
    assert.equal(state.elements[0], undefined);
    assert.equal(state.elements[1].decorators, decorators);
    assert.equal(state.elements[1].key, 'duplicate');
    assert.equal(state.elements[1].descriptor.value(), 'first');
    assert.equal(state.elements[4].descriptor.value(), 'second');
    assert.equal(state.elements[7].key, staticKey);
    assert.equal(state.elements[1].target, Original.prototype);
    assert.equal(state.elements[7].target, Original);
    assert.deepEqual(Reflect.ownKeys(Original.prototype), ['constructor']);
    assert.deepEqual(Reflect.ownKeys(Original), ['length', 'name', 'prototype']);
    assert.equal(api.registerDecoratorClass(Original), state);
    assert.equal(api.decoratorClassState(Original), state);
  });

  test(`${implementation} class registration keeps intrinsic reflection after globals are replaced`, () => {
    const ownKeys = symbolPrototype === Symbol.prototype ? Reflect.ownKeys : runInNewContext('Reflect.ownKeys', sandbox);
    const deleteProperty = symbolPrototype === Symbol.prototype ? Reflect.deleteProperty : runInNewContext('Reflect.deleteProperty', sandbox);
    const objectDefineProperty = symbolPrototype === Symbol.prototype ? Object.defineProperty : runInNewContext('Object.defineProperty', sandbox);
    const originalOwnKeys = Reflect.ownKeys;
    const originalDeleteProperty = Reflect.deleteProperty;
    const originalDefineProperty = Object.defineProperty;
    const marker = api.captureDecoratorElement([], 'method', 0);
    try {
      Reflect.ownKeys = () => {throw new Error('replaced ownKeys');};
      Reflect.deleteProperty = () => {throw new Error('replaced deleteProperty');};
      Object.defineProperty = () => {throw new Error('replaced defineProperty');};
      class Original {[marker]() {return 1;}}
      const state = api.registerDecoratorClass(Original);
      assert.equal(state.elements[0].descriptor.value(), 1);
      const remaining = ownKeys(Original.prototype);
      assert.equal(remaining.length, 1);
      assert.equal(remaining[0], 'constructor');
      assert.equal(typeof deleteProperty, 'function');
      assert.equal(typeof objectDefineProperty, 'function');
    } finally {
      Reflect.ownKeys = originalOwnKeys;
      Reflect.deleteProperty = originalDeleteProperty;
      Object.defineProperty = originalDefineProperty;
    }
  });

  test(`${implementation} class bindings keep TDZ, immutable writes, and final replacement identity`, () => {
    const key = api.captureDecoratorElement([], 'method', 0);
    class Original {
      static [key]() {return api.decoratorClassBinding(Original).value;}
    }
    const state = api.registerDecoratorClass(Original);
    const cell = api.decoratorClassBinding(Original);
    const events = [];
    state.decorate = (decorators, name) => {
      assert.equal(name, 'Subject');
      assert.equal(Original.name, name);
      assert.deepEqual(Reflect.ownKeys(Original), ['length', 'name', 'prototype']);
      assert.throws(() => state.elements[0].descriptor.value(), /not initialized/);
      assert.throws(() => {cell.value = (events.push('rhs-before'), Original);}, /not initialized/);
      assert.deepEqual(decorators, []);
      class Replacement extends Original {}
      state.final = Replacement;
      state.ready = true;
      assert.equal(state.elements[0].descriptor.value(), Replacement);
    };
    state.initialize = () => {};
    const prepared = api.decorateClassDefinition('Subject', [], Original);
    assert.equal(prepared, state);
    const final = api.initializeClassDefinition(prepared);
    assert.equal(cell.value, final);
    assert.equal(api.decoratorClassBinding(Original), cell);
    assert.throws(() => {cell.value = (events.push('rhs-after'), Original);}, /constant class binding/);
    assert.deepEqual(events, ['rhs-before', 'rhs-after']);
  });

  test(`${implementation} reentrant and abrupt class evaluations do not share pending state`, () => {
    const states = [];
    function make(label, nested) {
      const marker = api.captureDecoratorElement([], label, 0);
      const original = class {[marker]() {return label;}};
      const state = api.registerDecoratorClass(original);
      states.push(state);
      state.decorate = () => {
        if (nested) assert.equal(make('inner', false).name, 'inner');
        assert.equal(state.elements[0].descriptor.value(), label);
        state.final = original;
        state.ready = true;
      };
      state.initialize = () => {};
      return api.finishDecoratorClass(label, [], original);
    }
    assert.equal(make('outer', true).name, 'outer');
    assert.equal(states.length, 2);
    assert.notEqual(states[0], states[1]);
    const failed = class {};
    const state = api.registerDecoratorClass(failed);
    const failure = new Error('decoration failed');
    state.decorate = () => {throw failure;};
    assert.throws(() => api.finishDecoratorClass('Failed', [], failed), error => error === failure);
    assert.equal(state.ready, false);
    assert.throws(() => api.decoratorClassBinding(failed).value, /not initialized/);
    assert.equal(make('after', false).name, 'after');
  });

  test(`${implementation} static hosts stamp native private fields on the final constructor`, () => {
    const events = [];
    let original;
    let replacement;
    let earlyBrand;
    let state;
    class Host extends api.decoratorStaticBase {
      [api.captureDecoratorOriginal(class Original {
        static {
          original = this;
          state = api.registerDecoratorClass(this);
          state.decorate = () => {
            replacement = class Replacement extends this {};
            state.final = replacement;
            state.ready = true;
          };
          state.initialize = () => {new state.staticHost(state.final);};
        }
        [(earlyBrand = value => eval('#value in value'), 'probe')]() {}
        static has(value) {return #value in value;}
        static read(value) {return eval('value.#value');}
        static initialize() {
          events.push(['initialize', this, eval('#value in this')]);
          return 7;
        }
        static observe() {events.push(['after', this, eval('#value in this')]);}
      })]() {}
      #value = api.decoratorClassState(Host).original.initialize.call(this);
      #observe = api.decoratorClassState(Host).original.observe.call(this);
      static {assert.equal(api.registerDecoratorStaticHost(this), original);}
    }
    assert.equal(state.staticHost, Host);
    assert.equal(api.decoratorClassState(Host), state);
    assert.equal(api.registerDecoratorStaticHost(Host), original);
    assert.deepEqual(Reflect.ownKeys(Host.prototype), ['constructor']);
    assert.equal(earlyBrand(original), false);
    assert.equal(original.has(original), false);
    const prepared = api.decorateClassDefinition('Subject', [], original);
    assert.equal(events.length, 0);
    assert.equal(earlyBrand(replacement), false);
    assert.equal(api.initializeClassDefinition(prepared), replacement);
    assert.equal(original.has(original), false);
    assert.equal(original.has(replacement), true);
    assert.equal(original.read(replacement), 7);
    assert.deepEqual(events, [
      ['initialize', replacement, false], ['after', replacement, true],
    ]);
    assert.throws(() => original.read(original), /private|brand|member/);
    assert.throws(() => new Host(replacement), /already|twice|initialize/);
  });

  test(`${implementation} failed static stamping preserves earlier native fields`, () => {
    let original;
    let state;
    let later = false;
    const failure = new Error('static initialization failed');
    class Host extends api.decoratorStaticBase {
      [api.captureDecoratorOriginal(class {
        static {original = this; state = api.registerDecoratorClass(this);}
        static first(value) {return eval('value.#first');}
        static hasFirst(value) {return #first in value;}
        static hasSecond(value) {return #second in value;}
      })]() {}
      #first = 3;
      #second = (() => {throw failure;})();
      #later = later = true;
      static {api.registerDecoratorStaticHost(this);}
    }
    const final = class {};
    assert.equal(state.staticHost, Host);
    assert.throws(() => new Host(final), error => error === failure);
    assert.equal(original.hasFirst(final), true);
    assert.equal(original.first(final), 3);
    assert.equal(original.hasSecond(final), false);
    assert.equal(later, false);
    assert.equal(original.hasFirst(original), false);
    assert.equal(original.hasSecond(original), false);
    assert.throws(() => api.registerDecoratorStaticHost(class {}), /no original class/);
  });

  test(`${implementation} function names preserve property keys and native descriptor flags`, () => {
    for (const [key, prefix, expected] of [
      ['method', undefined, 'method'],
      ['#private', 'get', 'get #private'],
      ['', 'get', 'get '],
      [Symbol('value'), 'set', 'set [value]'],
      [Symbol(), undefined, ''],
      [Symbol(), 'get', 'get '],
      [Symbol(''), undefined, '[]'],
    ]) {
      const value = function () {};
      Object.defineProperty(value, 'name', {value: 'old', writable: true, enumerable: true});
      assert.equal(api.setDecoratorFunctionName(value, key, prefix), value);
      assert.deepEqual(Object.getOwnPropertyDescriptor(value, 'name'), {
        configurable: true, enumerable: false, writable: false, value: expected,
      });
    }
  });

  test(`${implementation} static prototype keys reject before later element effects`, () => {
    const events = [];
    const key = {[Symbol.toPrimitive](hint) {events.push(hint); return 'prototype';}};
    assert.throws(() => class {
      static [api.captureDecoratorElement([], key, 0, true)]() {}
      [events.push('later')]() {}
      static {events.push('block');}
    }, /static property named 'prototype'/);
    assert.deepEqual(events, ['string']);
    assert.equal(typeof api.captureDecoratorElement([], 'prototype', 0), 'symbol');
    const symbol = Symbol('prototype');
    const marker = api.captureDecoratorElement([], symbol, 1, true);
    class Original {static [marker]() {}}
    assert.equal(api.registerDecoratorClass(Original).elements[1].key, symbol);
  });

  test(`${implementation} inferred outer class names preserve user static name members`, () => {
    const original = class Synthetic {};
    assert.equal(api.setAnonymousDecoratorClassName(original, Symbol('field')), original);
    assert.deepEqual(Object.getOwnPropertyDescriptor(original, 'name'), {
      value: '[field]', configurable: true, enumerable: false, writable: false,
    });
    for (const subject of [
      class Synthetic {static name() {return 'method';}},
      class Synthetic {static get name() {return 'getter';}},
      class Synthetic {static set name(value) {}},
    ]) {
      const descriptor = Object.getOwnPropertyDescriptor(subject, 'name');
      assert.equal(api.setAnonymousDecoratorClassName(subject, 'field'), subject);
      assert.deepEqual(Object.getOwnPropertyDescriptor(subject, 'name'), descriptor);
      api.setAnonymousDecoratorClassName(subject, 'computed', true);
      assert.deepEqual(Object.getOwnPropertyDescriptor(subject, 'name'), {
        value: 'computed', configurable: true, enumerable: false, writable: false,
      });
    }
    const expected = Symbol('own-name');
    const subject = class Synthetic {};
    Object.defineProperty(subject, 'name', {value: expected});
    api.setAnonymousDecoratorClassName(subject, 'field');
    assert.equal(subject.name, expected);
  });

  test(`${implementation} function naming does not observe symbol description properties`, () => {
    const descriptor = Object.getOwnPropertyDescriptor(symbolPrototype, 'description');
    const symbol = Symbol('internal');
    Object.defineProperty(symbolPrototype, 'description', {
      configurable: true,
      get() {throw new Error('symbol description getter observed');},
    });
    try {
      const value = api.setDecoratorFunctionName(function () {}, symbol, 'get');
      assert.equal(value.name, 'get [internal]');
    } finally {
      Object.defineProperty(symbolPrototype, 'description', descriptor);
    }
  });

  test(`${implementation} computed names convert once and consume before reentrant work`, () => {
    const site = 'computed-name';
    const events = [];
    function key(label, value) {
      return {[Symbol.toPrimitive](hint) {events.push([label, hint]); return value;}};
    }
    const symbol = Symbol('computed');
    const value = {[api.captureDecoratorName(key('outer', symbol), site)]: (() => {
      const name = api.takeDecoratorName(site);
      assert.equal(api.captureDecoratorName(key('inner', 'nested'), site), 'nested');
      assert.equal(api.takeDecoratorName(site), 'nested');
      return api.setDecoratorFunctionName(class {}, name);
    })()};
    assert.equal(value[symbol].name, '[computed]');
    assert.deepEqual(events, [['outer', 'string'], ['inner', 'string']]);
    assert.throws(() => api.takeDecoratorName(site), /not captured/);
    const failure = new Error('key conversion');
    assert.throws(() => api.captureDecoratorName({[Symbol.toPrimitive]() {throw failure;}}, site), error => error === failure);
    assert.throws(() => api.takeDecoratorName(site), /not captured/);
    assert.equal(api.captureDecoratorName(undefined, site), 'undefined');
    assert.equal(api.takeDecoratorName(site), 'undefined');
    assert.equal(api.captureDecoratorName(-0, site), '0');
    assert.equal(api.takeDecoratorName(site), '0');
  });

  test(`${implementation} field-name markers are owned by each class evaluation`, () => {
    const conversions = [];
    function create(label, nested = false) {
      const marker = api.captureDecoratorFieldName({
        [Symbol.toPrimitive](hint) {
          conversions.push([label, hint]);
          if (nested) assert.equal(api.getDecoratorFieldName(create('inner'), 2), 'inner');
          return label;
        },
      }, 2);
      class Original {[marker]() {}}
      api.registerDecoratorClass(Original);
      assert.deepEqual(Reflect.ownKeys(Original.prototype), ['constructor']);
      assert.equal(api.getDecoratorFieldName(Original, 2), label);
      assert.equal(api.decoratorClassState(Original).elements[2], undefined);
      assert.throws(() => api.getDecoratorFieldName(Original, 1), /not registered/);
      return Original;
    }
    const outer = create('outer', true);
    const second = create('second');
    assert.equal(api.getDecoratorFieldName(outer, 2), 'outer');
    assert.equal(api.getDecoratorFieldName(second, 2), 'second');
    assert.deepEqual(conversions, [['outer', 'string'], ['inner', 'string'], ['second', 'string']]);
    const unused = api.captureDecoratorFieldName('abrupt', 2);
    assert.throws(() => class {[unused]() {} [(() => {throw new Error('abrupt');})()]() {}}, /abrupt/);
    assert.equal(api.getDecoratorFieldName(create('after'), 2), 'after');
  });

  test(`${implementation} class phases allow lexical bindings to initialize before statics`, () => {
    const events = [];
    let state;
    let captured;
    const decorators = [];
    const Subject = api.decorateClassDefinition('Subject', decorators, class {
      static {
        state = api.registerDecoratorClass(this);
        state.decorate = (receivedDecorators, name) => {
          assert.equal(receivedDecorators, decorators);
          assert.equal(name, 'Subject');
          assert.throws(() => eval('Subject'), ReferenceError);
          captured = () => eval('Subject');
          assert.throws(() => captured(), ReferenceError);
          state.final = class Replacement extends this {};
          state.ready = true;
          events.push('decorate');
        };
        state.initialize = () => {
          assert.equal(eval('Subject'), state.final);
          assert.equal(captured(), state.final);
          assert.throws(() => eval('Subject = null'), TypeError);
          events.push('static');
        };
      }
    }).final;
    assert.deepEqual(events, ['decorate']);
    assert.equal(api.initializeClassDefinition(state), Subject);
    assert.deepEqual(events, ['decorate', 'static']);
    assert.equal(captured(), Subject);
  });

  test(`${implementation} class names normalize symbols before decoration and initialization`, () => {
    const symbol = Symbol('inferred');
    class Original {}
    const state = api.registerDecoratorClass(Original);
    const events = [];
    state.decorate = (_decorators, name) => {
      assert.equal(name, '[inferred]');
      assert.equal(Original.name, '[inferred]');
      events.push('decorate');
      state.final = Original;
      state.ready = true;
    };
    state.initialize = () => {events.push('initialize');};
    assert.equal(api.finishDecoratorClass(symbol, [], Original), Original);
    assert.deepEqual(events, ['decorate', 'initialize']);
    const Failed = class {};
    const failed = api.registerDecoratorClass(Failed);
    const failure = new Error('decoration failed');
    failed.decorate = () => {throw failure;};
    failed.initialize = () => {events.push('unreachable');};
    assert.throws(() => api.finishDecoratorClass('Failed', [], Failed), error => error === failure);
    assert.deepEqual(events, ['decorate', 'initialize']);
  });

  test(`${implementation} outer field-name captures preserve effects and reject static prototype early`, () => {
    const events = [];
    const site = 'field-site';
    const symbol = Symbol('field');
    let original;
    class Outer {
      static [api.captureDecoratorFieldName(api.captureDecoratorName({
        [Symbol.toPrimitive](hint) {events.push(hint); return symbol;},
      }, site), 1)]() {}
      [api.takeDecoratorName(site)] = api.setDecoratorFunctionName(
        (events.push('field'), class {}),
        api.getDecoratorFieldName(Outer, 1),
      );
      static {original = this; api.registerDecoratorClass(this);}
    }
    assert.equal(original, Outer);
    assert.deepEqual(events, ['string']);
    assert.equal(api.getDecoratorFieldName(Outer, 1), symbol);
    assert.deepEqual(Reflect.ownKeys(Outer), ['length', 'name', 'prototype']);
    assert.equal(new Outer()[symbol].name, '[field]');
    assert.deepEqual(events, ['string', 'field']);
    assert.throws(() => class {
      static [api.captureDecoratorFieldName(api.captureDecoratorName({
        [Symbol.toPrimitive]() {events.push('prototype'); return 'prototype';},
      }, site, true), 1)]() {}
      static [api.takeDecoratorName(site)] = events.push('initializer');
      [events.push('later')]() {}
    }, /static property named 'prototype'/);
    assert.deepEqual(events, ['string', 'field', 'prototype']);
    assert.throws(() => api.takeDecoratorName(site), /not captured/);
  });
}
