import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const sourcePath = fileURLToPath(new URL('../src/util/decoratorHelpers.ts', import.meta.url));
const {outputFiles} = await build({
  entryPoints: [sourcePath],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'es2022',
  write: false,
});
const helpers = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
const {
  createMetadata,
  defineMetadata,
  decorateClass,
  emitDecoratorHelperCode,
  esDecorate,
  runInitializers,
} = helpers;

const emittedSandbox = {};
runInNewContext(`${emitDecoratorHelperCode([
  '_toDecoratorPropertyKey', '_applyDecorator', '_constructDecorator', '_appendDecoratorArguments', '_privateChain',
  '_esDecorate', '_decorateClass', '_runInitializers', '_createMetadata', '_defineMetadata',
  '_privateField', '_privateFieldIn', '_privateFieldOptional',
])}; globalThis.helpers = {
  applyDecorator: _applyDecorator,
  toDecoratorPropertyKey: _toDecoratorPropertyKey,
  constructDecorator: _constructDecorator,
  appendDecoratorArguments: _appendDecoratorArguments,
  privateChain: _privateChain,
  esDecorate: _esDecorate,
  decorateClass: _decorateClass,
  runInitializers: _runInitializers,
  createMetadata: _createMetadata,
  defineMetadata: _defineMetadata,
  privateField: _privateField,
  privateFieldIn: _privateFieldIn,
  privateFieldOptional: _privateFieldOptional,
};`, emittedSandbox);

for (const [implementation, runtime, reflect, arrayPrototype, object] of [
  ['runtime', helpers, Reflect, Array.prototype, Object],
  ['emitted', emittedSandbox.helpers,
    runInNewContext('Reflect', emittedSandbox),
    runInNewContext('Array.prototype', emittedSandbox),
    runInNewContext('Object', emittedSandbox)],
]) {
  test(`${implementation} captures call intrinsics before decorators replace mutable globals`, () => {
    const original = reflect.apply;
    const originalConstruct = reflect.construct;
    const receiver = {events: []};
    function method(value) {assert.equal(this, receiver); this.events.push(value); return value;}
    method.call = method.apply = () => {throw new Error('overridden function call');};
    const extras = [];
    try {
      class Original {}
      runtime.decorateClass(Original, [(_value, context) => {
        reflect.apply = () => {throw new Error('overridden Reflect.apply');};
        reflect.construct = () => {throw new Error('overridden Reflect.construct');};
        context.addInitializer(function () {this.events.push('initializer');});
      }], {kind: 'class', name: 'Original'}, extras);
      assert.equal(runtime.applyDecorator(method, receiver, ['hook']), 'hook');
      class Constructed {constructor(value) {this.value = value;}}
      const constructed = runtime.constructDecorator(Constructed, [3]);
      assert.equal(constructed instanceof Constructed, true);
      assert.equal(constructed.value, 3);
      runtime.runInitializers(receiver, extras);
      const cell = {hasValue: true, receiver, value: method};
      assert.equal(runtime.privateField(receiver, cell).invoke('private'), 'private');
      assert.equal(runtime.privateChain(receiver).private(cell).invoke('chain'), 'chain');
      assert.deepEqual(receiver.events, ['hook', 'initializer', 'private', 'chain']);
    } finally {
      reflect.apply = original;
      reflect.construct = originalConstruct;
    }
  });

  test(`${implementation} converts computed property keys with captured intrinsic ordering`, () => {
    const originalOwnKeys = reflect.ownKeys;
    const events = [];
    const key = {
      [Symbol.toPrimitive](hint) {
        events.push(hint);
        return Symbol('computed');
      },
    };
    try {
      reflect.ownKeys = () => {throw new Error('replaced ownKeys');};
      const result = runtime.toDecoratorPropertyKey(key);
      assert.equal(typeof result, 'symbol');
      assert.deepEqual(events, ['string']);
    } finally {
      reflect.ownKeys = originalOwnKeys;
    }
  });

  test(`${implementation} appends captured arguments without re-reading iterators or inherited setters`, () => {
    const iterator = Object.getOwnPropertyDescriptor(arrayPrototype, Symbol.iterator);
    const defineProperty = object.defineProperty;
    const prototype = Object.create(arrayPrototype, {
      1: {set() {throw new Error('inherited index setter');}},
    });
    const values = [2, 3];
    const target = Object.setPrototypeOf([1], prototype);
    let descriptor;
    try {
      Object.defineProperty(arrayPrototype, Symbol.iterator, {
        configurable: true,
        value() {throw new Error('iterator consumed twice');},
      });
      object.defineProperty = () => {throw new Error('replaced defineProperty');};
      assert.equal(runtime.appendDecoratorArguments(target, values), target);
      assert.equal(target.length, 3);
      assert.equal(target[0], 1);
      assert.equal(target[1], 2);
      assert.equal(target[2], 3);
      descriptor = Object.getOwnPropertyDescriptor(target, '1');
    } finally {
      object.defineProperty = defineProperty;
      Object.defineProperty(arrayPrototype, Symbol.iterator, iterator);
    }
    assert.deepEqual(descriptor, {
      configurable: true, enumerable: true, writable: true, value: 2,
    });
  });

  test(`${implementation} drains initializer queues without calling mutable array methods`, () => {
    const unshift = Array.prototype.unshift;
    const push = Array.prototype.push;
    const events = [];
    const record = value => {events[events.length] = value;};
    try {
      Array.prototype.unshift = () => {throw new Error('replaced unshift');};
      Array.prototype.push = () => {throw new Error('replaced push');};
      const initializers = [];
      const extras = [];
      runtime.esDecorate(null, {value: 1}, [
        (value, context) => {
          context.addInitializer(() => record('extra'));
          return value => {record('first'); return value + 1;};
        },
        value => value => {record('second'); return value * 2;},
      ], {kind: 'field', name: 'field', addInitializer() {}}, initializers, extras);
      assert.equal(runtime.runInitializers({}, initializers, 1), 4);
      runtime.runInitializers({}, extras);
      assert.deepEqual(events, ['first', 'second', 'extra']);
    } finally {
      Array.prototype.unshift = unshift;
      Array.prototype.push = push;
    }
  });

  test(`${implementation} decorators preserve explicit receivers without observing .call`, () => {
    const receiver = {calls: []};
    let capturedContext;
    function decorator(value, context) {
      assert.equal(this, receiver);
      this.calls.push(context.kind);
      capturedContext = context;
      context.addInitializer(function () {this.calls.push('initializer');});
      return value;
    }
    decorator.call = () => {throw new Error('overridden call');};
    class Original {}
    const extras = [];
    assert.equal(runtime.decorateClass(Original, [{decorator, receiver}], {
      kind: 'class', name: 'Original',
    }, extras), Original);
    runtime.runInitializers(receiver, extras);
    assert.deepEqual(receiver.calls, ['class', 'initializer']);
    assert.throws(() => capturedContext.addInitializer(function () {}), /after decoration has completed/);
  });

  test(`${implementation} closes each context before reading an accessor result`, () => {
    const events = [];
    let earlierContext;
    const descriptor = {get() {return 1;}, set(value) {}};
    const initializers = [];
    const extras = [];
    runtime.esDecorate(null, descriptor, [
      (_value, context) => {
        assert.throws(() => earlierContext.addInitializer(function () {}), /after decoration has completed/);
        return undefined;
      },
      (_value, context) => {
        earlierContext = context;
        return {
          get get() {
            events.push('get');
            assert.throws(() => context.addInitializer(function () {}), /after decoration has completed/);
            return undefined;
          },
          get set() {events.push('set'); return undefined;},
          get init() {events.push('init'); return value => value + 1;},
        };
      },
    ], {kind: 'accessor', name: 'value'}, initializers, extras);
    assert.deepEqual(events, ['get', 'set', 'init']);
    assert.equal(runtime.runInitializers({}, initializers, 2), 3);
    assert.equal(extras.length, 0);
  });

  test(`${implementation} accepts function objects as accessor decorator result objects`, () => {
    const descriptor = {get() {return 1;}, set(value) {}};
    const initializers = [];
    function result() {}
    result.get = function () {return 4;};
    result.init = value => value + 2;
    runtime.esDecorate(null, descriptor, [() => result], {
      kind: 'accessor', name: 'value',
    }, initializers, []);
    assert.equal(descriptor.get(), 4);
    assert.equal(runtime.runInitializers({}, initializers, 1), 3);
  });

  test(`${implementation} invokes initializer functions without their .call property`, () => {
    const receiver = {};
    function initializer(value) {
      assert.equal(this, receiver);
      return value + 1;
    }
    initializer.call = () => {throw new Error('overridden call');};
    assert.equal(runtime.runInitializers(receiver, [initializer], 2), 3);
  });

  test(`${implementation} private cells retain initialization and exact receiver brands`, () => {
    function Original() {}
    class Replacement extends Original {}
    const cell = {hasValue: false, receiver: Replacement, value: 3};
    assert.equal(runtime.privateFieldIn(Replacement, cell), false);
    assert.throws(() => runtime.privateField(Replacement, cell).value, /Invalid private field access/);
    cell.hasValue = true;
    assert.equal(runtime.privateFieldIn(Replacement, cell), true);
    assert.equal(runtime.privateFieldIn(Original, cell), false);
    assert.equal(runtime.privateFieldIn(new Proxy(Replacement, {}), cell), false);
    assert.equal(runtime.privateField(Replacement, cell).value, 3);
    assert.equal(runtime.privateField(Replacement, cell).value += 2, 5);
    assert.equal(cell.value, 5);
    assert.equal(runtime.privateField(Replacement, cell).value++, 5);
    assert.equal(cell.value, 6);
    for (const receiver of [undefined, null, false, 1, 'value', Symbol('value'), 1n]) {
      assert.throws(() => runtime.privateFieldIn(receiver, cell), /Object expected/);
    }
  });

  test(`${implementation} private cell assignments check brands after evaluating values`, () => {
    const receiver = {};
    const cell = {hasValue: true, receiver, value: 1};
    const events = [];
    assert.throws(() => {
      runtime.privateField({}, cell).value = (events.push('rhs'), 3);
    }, /Invalid private field access/);
    assert.deepEqual(events, ['rhs']);
    assert.equal(cell.value, 1);
    events.length = 0;
    assert.throws(() => {
      runtime.privateField({}, cell).value += (events.push('rhs'), 3);
    }, /Invalid private field access/);
    assert.deepEqual(events, []);
    assert.equal(cell.value, 1);
    assert.equal(runtime.privateField(receiver, cell).value = 4, 4);
    assert.equal(cell.value, 4);
  });

  test(`${implementation} private cell calls capture their target before arguments`, () => {
    const receiver = {};
    const events = [];
    const original = function (...args) {
      assert.equal(this, receiver);
      events.push('call');
      return args;
    };
    original.call = () => {throw new Error('overridden call');};
    original.apply = () => {throw new Error('overridden apply');};
    const cell = {hasValue: true, receiver, value: original};
    const result = runtime.privateField(receiver, cell).invoke(
      (events.push('argument'), cell.value = () => {throw new Error('wrong target');}, 2),
    );
    assert.deepEqual(result, [2]);
    assert.deepEqual(events, ['argument', 'call']);
    events.length = 0;
    assert.throws(() => {
      runtime.privateField({}, cell).invoke(events.push('argument'));
    }, /Invalid private field access/);
    assert.deepEqual(events, []);
    cell.value = 2;
    assert.throws(() => {
      runtime.privateField(receiver, cell).invoke(events.push('argument'));
    }, /(?:not a function|non-object|not callable)/);
    assert.deepEqual(events, ['argument']);
  });

  test(`${implementation} optional private cell access preserves continuous short circuits`, () => {
    const receiver = {};
    const events = [];
    const cell = {hasValue: true, receiver, value: null};
    for (const absent of [null, undefined]) {
      assert.equal(runtime.privateFieldOptional(absent, cell)?.value.name, undefined);
      assert.equal(runtime.privateFieldOptional(absent, cell)?.invoke(events.push('argument')), undefined);
      assert.equal(runtime.privateFieldOptional(absent, cell)?.optionalInvoke?.(events.push('argument')), undefined);
    }
    assert.deepEqual(events, []);
    assert.equal(runtime.privateField(receiver, cell).optionalInvoke?.(events.push('argument')), undefined);
    assert.deepEqual(events, []);
    cell.value = function (value) {
      assert.equal(this, receiver);
      return value;
    };
    assert.equal(runtime.privateFieldOptional(receiver, cell)?.optionalInvoke?.(3), 3);
    assert.throws(() => runtime.privateFieldOptional({}, cell)?.value, /Invalid private field access/);
    assert.throws(() => runtime.privateFieldOptional(2, cell)?.value, /Object expected/);
    cell.value = false;
    assert.throws(() => {
      runtime.privateField(receiver, cell).optionalInvoke?.(events.push('argument'));
    }, /(?:not a function|non-object|not callable)/);
    assert.deepEqual(events, ['argument']);
  });
}

test('emitted helper bundle is self-contained and exports requested ABI names', () => {
  const emitted = emitDecoratorHelperCode([
    '_esDecorate', '_decorateClass', '_runInitializers', '_createMetadata', '_defineMetadata',
  ]);
  assert.doesNotMatch(emitted, /\b(?:import|export)\b/);
  const sandbox = {};
  runInNewContext(`${emitted}\nglobalThis.helpers = {
    esDecorate: _esDecorate,
    decorateClass: _decorateClass,
    runInitializers: _runInitializers,
    createMetadata: _createMetadata,
    defineMetadata: _defineMetadata,
  };`, sandbox);

  class Example {
    method() { return 'base'; }
  }
  const extraInitializers = [];
  sandbox.helpers.esDecorate(Example, null, [method => function () {
    return `${method.call(this)}:decorated`;
  }], {kind: 'method', name: 'method', addInitializer() {}}, null, extraInitializers);
  assert.equal(new Example().method(), 'base:decorated');
  assert.equal(typeof sandbox.helpers.decorateClass, 'function');
  assert.equal(typeof sandbox.helpers.runInitializers, 'function');
  assert.equal(typeof sandbox.helpers.createMetadata, 'function');
  assert.equal(typeof sandbox.helpers.defineMetadata, 'function');
  assert.match(emitted, /_esDecorate/);
  assert.match(emitted, /_decorateClass/);
  assert.match(emitted, /_runInitializers/);
  assert.match(emitted, /_createMetadata/);
  assert.match(emitted, /_defineMetadata/);
});

test('emitted helpers preserve TypeScript descriptor and context behavior', () => {
  const emitted = emitDecoratorHelperCode({
    _esDecorate: 'esDecorate',
    _decorateClass: 'decorateClass',
    _runInitializers: 'runInitializers',
    _createMetadata: 'createMetadata',
    _defineMetadata: 'defineMetadata',
  });
  const sandbox = {};
  runInNewContext(`${emitted}; globalThis.helpers = {
    esDecorate, decorateClass, runInitializers, createMetadata, defineMetadata,
  };`, sandbox);

  class Example {
    method() { return 'base'; }
  }
  let capturedContext;
  const contextIn = Object.assign(Object.create({description: 'inherited'}), {
    kind: 'method',
    name: 'method',
    access: {get: object => object.method},
    addInitializer() {},
  });
  sandbox.helpers.esDecorate(Example, undefined, [(method, context) => {
    capturedContext = context;
    return function () { return `${method.call(this)}:decorated`; };
  }], contextIn, null, []);
  assert.equal(new Example().method(), 'base:decorated');
  assert.equal(capturedContext.description, 'inherited');
  assert.notEqual(capturedContext.access, contextIn.access);
  assert.equal(capturedContext.access.get, contextIn.access.get);

});

test('emitter deduplicates requested helpers and rejects unknown names', () => {
  const emitted = emitDecoratorHelperCode(['_esDecorate', '_esDecorate']);
  assert.equal((emitted.match(/_esDecorate/g) ?? []).length, 1);
  assert.throws(() => emitDecoratorHelperCode(['_unknown']), /Unknown decorator helper/);
});

test('method decorators apply in reverse and update public descriptors', () => {
  const events = [];
  class Example {
    method() {
      return 'base';
    }
  }
  const first = (method, context) => {
    assert.equal(this, undefined);
    events.push(`first:${context.kind}:${context.name}`);
    return function (...args) {
      return `first(${method.apply(this, args)})`;
    };
  };
  const second = function (method) {
    assert.equal(this, undefined);
    events.push('second');
    return function (...args) {
      return `second(${method.apply(this, args)})`;
    };
  };
  esDecorate(Example, null, [first, second], {
    kind: 'method', name: 'method', static: false, private: false,
    access: {has: object => 'method' in object, get: object => object.method},
    addInitializer() {},
  }, null, []);
  assert.deepEqual(events, ['second', 'first:method:method']);
  assert.equal(new Example().method(), 'first(second(base))');
  assert.equal(Object.getOwnPropertyDescriptor(Example.prototype, 'method').enumerable, false);
});

test('descriptor fallback accepts an omitted descriptor like TypeScript', () => {
  class Example {
    method() {
      return 'base';
    }
  }
  esDecorate(Example, undefined, [method => function () {
    return `${method.call(this)}:decorated`;
  }], {kind: 'method', name: 'method', addInitializer() {}}, null, []);
  assert.equal(new Example().method(), 'base:decorated');
});

test('decorator contexts copy inherited enumerable properties and accessors', () => {
  const extraInitializers = [];
  const inheritedContext = {description: 'inherited'};
  const contextIn = Object.assign(Object.create(inheritedContext), {
    kind: 'method',
    name: 'method',
    access: {get: object => object.method},
  });
  let capturedContext;
  esDecorate(null, {value() {}}, [(_value, context) => {
    capturedContext = context;
    return undefined;
  }], contextIn, null, extraInitializers);
  assert.equal(capturedContext.description, 'inherited');
  assert.notEqual(capturedContext.access, contextIn.access);
  assert.equal(capturedContext.access.get, contextIn.access.get);
});

test('getter and setter use the matching descriptor slot', () => {
  class Example {
    get value() { return this.inner; }
    set value(value) { this.inner = value; }
  }
  esDecorate(Example, null, [getter => function () { return getter.call(this) + 1; }], {
    kind: 'getter', name: 'value', static: false, addInitializer() {},
  }, null, []);
  esDecorate(Example, null, [setter => function (value) { setter.call(this, value * 2); }], {
    kind: 'setter', name: 'value', static: false, addInitializer() {},
  }, null, []);
  const instance = new Example();
  instance.value = 3;
  assert.equal(instance.value, 7);
});

test('accessor replacements compose, preserving omitted halves', () => {
  const descriptor = {
    get() { return this.value; },
    set(value) { this.value = value; },
  };
  const fieldInitializers = [];
  esDecorate(null, descriptor, [
    accessor => ({get() { return accessor.get.call(this) + 1; }, init(value) { return value + 1;}}),
    accessor => ({set(value) { accessor.set.call(this, value * 2); }, init(value) { return value * 3;}}),
  ], {kind: 'accessor', name: 'value', static: false, addInitializer() {}}, fieldInitializers, []);
  const instance = {value: 0};
  const initialized = runInitializers(instance, fieldInitializers, 2);
  descriptor.set.call(instance, initialized);
  assert.equal(descriptor.get.call(instance), 19);
});

test('accessor result getters run after the decorator context closes', () => {
  const extraInitializers = [];
  let capturedContext;
  esDecorate(null, {get() { return 1; }, set(value) {}}, [(_accessor, context) => {
    capturedContext = context;
    return {
      get init() {
        assert.throws(() => context.addInitializer(function () {}), /after decoration has completed/);
        return undefined;
      },
    };
  }], {kind: 'accessor', name: 'value', addInitializer() {}}, [], extraInitializers);
  assert.equal(extraInitializers.length, 0);
  assert.throws(() => capturedContext.addInitializer(() => {}), /after decoration has completed/);
});

test('contexts close before later decorators in the group are called', () => {
  const extraInitializers = [];
  let earlierContext;
  const decorators = [
    (_value, context) => {
      assert.throws(() => earlierContext.addInitializer(function () {}), /after decoration has completed/);
      return undefined;
    },
    (_value, context) => {
      earlierContext = context;
      return undefined;
    },
  ];
  esDecorate(null, {value() {}}, decorators, {
    kind: 'method', name: 'method', addInitializer() {},
  }, null, extraInitializers);
  assert.equal(extraInitializers.length, 0);
  assert.throws(() => earlierContext.addInitializer(() => {}), /after decoration has completed/);
});

test('a failed decorator leaves its context open, matching TypeScript helper state', () => {
  let capturedContext;
  const extraInitializers = [];
  assert.throws(() => esDecorate(null, {}, [(_value, context) => {
    capturedContext = context;
    context.addInitializer(function () {});
    throw new Error('decorator failed');
  }], {kind: 'method', name: 'method', addInitializer() {}}, null, extraInitializers), /decorator failed/);
  assert.doesNotThrow(() => capturedContext.addInitializer(function () {}));
  assert.equal(extraInitializers.length, 2);
});

test('a failed descriptor definition leaves its decorator context closed', () => {
  function Example() {}
  const prototype = new Proxy({method() {}}, {
    getOwnPropertyDescriptor(target, property) {
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
    defineProperty() {
      throw new Error('definition failed');
    },
  });
  Example.prototype = prototype;
  let capturedContext;
  const extraInitializers = [];
  assert.throws(() => esDecorate(Example, null, [(_value, context) => {
    capturedContext = context;
    return function () {};
  }], {kind: 'method', name: 'method', addInitializer() {}}, null, extraInitializers), /definition failed/);
  assert.throws(() => capturedContext.addInitializer(function () {}), /after decoration has completed/);
  assert.equal(extraInitializers.length, 0);
});

test('field initializer order and per-decorator addInitializer closure', () => {
  const calls = [];
  const initializers = [];
  const extraInitializers = [];
  let closedContext;
  esDecorate(null, null, [
    (_value, context) => {
      assert.equal(this, undefined);
      closedContext = context;
      context.addInitializer.call({unexpected: true}, function () { calls.push('extra:first'); });
      return value => { calls.push('init:first'); return value + 1; };
    },
    (_value, context) => {
      context.addInitializer(function () { calls.push('extra:second'); });
      return value => { calls.push('init:second'); return value * 2; };
    },
  ], {kind: 'field', name: 'value', addInitializer() {}}, initializers, extraInitializers);
  assert.equal(runInitializers({}, initializers, 3), 8);
  assert.deepEqual(calls, ['init:first', 'init:second']);
  assert.equal(extraInitializers.length, 2);
  runInitializers({}, extraInitializers);
  assert.deepEqual(calls, ['init:first', 'init:second', 'extra:second', 'extra:first']);
  assert.throws(() => closedContext.addInitializer(() => {}), /after decoration has completed/);
});

test('addInitializer and decorator return values reject invalid values', () => {
  for (const invalid of [null, false, 0, 'initializer', {}]) {
    assert.throws(() => esDecorate(null, null, [(_value, context) => {
      context.addInitializer(invalid);
    }], {kind: 'method', name: 'm', addInitializer() {}}, null, []), TypeError);
  }
  for (const kind of ['method', 'getter', 'setter', 'field']) {
    assert.throws(() => esDecorate(null, null, [() => null], {
      kind, name: 'x', addInitializer() {},
    }, kind === 'field' ? [] : null, []), TypeError);
  }
  for (const invalid of [null, false, 0, 'getter']) {
    assert.throws(() => esDecorate(null, {get() {}}, [() => ({get: invalid})], {
      kind: 'accessor', name: 'x', addInitializer() {},
    }, [], []), TypeError);
  }
  assert.throws(() => esDecorate(null, null, [() => null], {
    kind: 'accessor', name: 'x', addInitializer() {},
  }, [], []), TypeError);
});

test('undefined decorator results preserve class and field values', () => {
  class Original {}
  const classInitializers = [];
  const decorated = decorateClass(Original, [() => undefined], {
    kind: 'class', name: 'Original', addInitializer() {},
  }, classInitializers);
  assert.equal(decorated, Original);

  const fieldInitializers = [];
  esDecorate(null, null, [() => undefined], {
    kind: 'field', name: 'value', addInitializer() {},
  }, fieldInitializers, []);
  assert.deepEqual(fieldInitializers, []);
  assert.equal(runInitializers({}, fieldInitializers, 'initial'), 'initial');
});

test('class decorator replacement accepts functions and rejects invalid values', () => {
  class Original {}
  class Replacement extends Original {}
  const replacement = decorateClass(Original, [() => Replacement], {
    kind: 'class', name: 'Original', addInitializer() {},
  }, []);
  assert.equal(replacement, Replacement);

  let capturedContext;
  const extraInitializers = [];
  assert.throws(() => decorateClass(Original, [(_value, context) => {
    capturedContext = context;
    return null;
  }], {
    kind: 'class', name: 'Original', addInitializer() {},
  }, extraInitializers), {name: 'TypeError', message: 'Function expected'});
  assert.throws(() => capturedContext.addInitializer(function () {}), /after decoration has completed/);
  assert.equal(extraInitializers.length, 0);
});

test('emitted class helper matches TypeScript replacement and initializer validation', () => {
  const emitted = emitDecoratorHelperCode({
    _decorateClass: 'decorateClass',
  });
  const sandbox = {};
  runInNewContext(`${emitted}; globalThis.decorateClass = decorateClass;`, sandbox);

  class Original {}
  assert.equal(sandbox.decorateClass(Original, [() => undefined], {
    kind: 'class', name: 'Original', addInitializer() {},
  }, []), Original);
  assert.throws(() => sandbox.decorateClass(Original, [() => null], {
    kind: 'class', name: 'Original', addInitializer() {},
  }, []), {name: 'TypeError', message: 'Function expected'});
});

test('private member descriptors are mutated without public target access', () => {
  let privateClass;
  class Example {
    #method() { return 'original'; }
    static {
      const descriptor = {value: function () { return this.#method(); }};
      esDecorate(null, descriptor, [method => function () { return `${method.call(this)}!`; }], {
        kind: 'method', name: '#method', private: true, static: false,
        access: {has: object => #method in object, get: object => object.#method},
        addInitializer() {},
      }, null, []);
      privateClass = class extends this {
        value() { return descriptor.value.call(this); }
        hasBrand() { return #method in this; }
      };
    }
  }
  assert.equal(new privateClass().value(), 'original!');
  assert.equal(new privateClass().hasBrand(), true);
});

test('class replacement and class initializers use final constructor', () => {
  const calls = [];
  class Original {}
  class Replacement extends Original {}
  const extras = [];
  const replaced = decorateClass(Original, [
    (value, context) => {
      assert.equal(context.kind, 'class');
      context.addInitializer(function () { calls.push(this); });
      return Replacement;
    },
  ], {kind: 'class', name: 'Original', addInitializer() {}}, extras);
  assert.equal(replaced, Replacement);
  runInitializers(replaced, extras);
  assert.deepEqual(calls, [Replacement]);
});

test('metadata inherits from superclass and defines on replacement constructor', () => {
  const priorDescriptor = Object.getOwnPropertyDescriptor(Symbol, 'metadata');
  const metadataKey = priorDescriptor?.value ?? Symbol('metadata');
  if (priorDescriptor === undefined) {
    Object.defineProperty(Symbol, 'metadata', {configurable: true, value: metadataKey});
  }
  try {
    class Base {}
    class Derived {}
    const inherited = {base: true};
    defineMetadata(Base, inherited);
    const metadata = createMetadata(Base);
    assert.equal(Object.getPrototypeOf(metadata), inherited);
    metadata.own = true;
    class Replacement extends Base {}
    defineMetadata(Replacement, metadata);
    assert.equal(Replacement[metadataKey], metadata);
    assert.deepEqual(Object.getOwnPropertyDescriptor(Replacement, metadataKey), {
      configurable: true,
      enumerable: false,
      writable: true,
      value: metadata,
    });
    assert.equal(Replacement[metadataKey].base, true);
    assert.equal(Derived[metadataKey], undefined);
  } finally {
    if (priorDescriptor === undefined) {
      delete Symbol.metadata;
    }
  }
});

test('metadata helpers use the agreed host fallback when Symbol.metadata is unavailable', () => {
  const priorDescriptor = Object.getOwnPropertyDescriptor(Symbol, 'metadata');
  try {
    if (priorDescriptor !== undefined) delete Symbol.metadata;
    for (const runtime of [helpers, emittedSandbox.helpers]) {
      class Example {}
      const metadata = runtime.createMetadata(null);
      assert.equal(Object.getPrototypeOf(metadata), null);
      runtime.defineMetadata(Example, metadata);
      assert.deepEqual(Object.getOwnPropertyDescriptor(Example, Symbol.for('Symbol.metadata')), {
        configurable: true,
        enumerable: false,
        writable: true,
        value: metadata,
      });
      class Derived extends Example {}
      assert.equal(Object.getPrototypeOf(runtime.createMetadata(Derived)), metadata);
    }
  } finally {
    if (priorDescriptor !== undefined) {
      Object.defineProperty(Symbol, 'metadata', priorDescriptor);
    }
  }
});

test('metadata helpers reject invalid inherited metadata without modifying its parent', () => {
  const metadataKey = Symbol.metadata || Symbol.for('Symbol.metadata');
  for (const runtime of [helpers, emittedSandbox.helpers]) {
    for (const value of [false, 0, 'metadata', Symbol('metadata')]) {
      class Base {}
      Object.defineProperty(Base, metadataKey, {value});
      assert.throws(() => runtime.createMetadata(Base), {name: 'TypeError'});
      assert.equal(Base[metadataKey], value);
    }
    for (const value of [null, undefined]) {
      class Base {}
      Object.defineProperty(Base, metadataKey, {value});
      assert.equal(Object.getPrototypeOf(runtime.createMetadata(Base)), null);
    }
  }
});

test('runInitializers preserves value threading and no-value mode', () => {
  const calls = [];
  const initializers = [
    function (value) { calls.push([this, value]); return value + 1; },
    function (value) { calls.push([this, value]); return value * 3; },
  ];
  const receiver = {};
  assert.equal(runInitializers(receiver, initializers, 2), 9);
  assert.deepEqual(calls, [[receiver, 2], [receiver, 3]]);
  const sideEffects = [];
  assert.equal(runInitializers(receiver, [function () { sideEffects.push(this); }]), undefined);
  assert.deepEqual(sideEffects, [receiver]);
});

test('runInitializers calls functions without observing an overridden .call property', () => {
  const receiver = {};
  let actualThis;
  function initializer(value) {
    actualThis = this;
    return value + 1;
  }
  initializer.call = () => {
    throw new Error('overridden call');
  };
  assert.equal(runInitializers(receiver, [initializer], 4), 5);
  assert.equal(actualThis, receiver);

  const normalInitializer = function (value) {
    actualThis = this;
    return value + 1;
  };
  assert.equal(runInitializers(receiver, [normalInitializer], 4), 5);
  assert.equal(actualThis, receiver);
});
