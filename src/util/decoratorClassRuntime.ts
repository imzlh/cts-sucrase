import type {Decorator} from "./decoratorHelpers";

export interface DecoratorClassElement {
  decorators: Array<Decorator>;
  key: string | symbol;
  index: number;
  target: object;
  descriptor: PropertyDescriptor;
}

export interface DecoratorClassState {
  original: Function;
  final: Function | undefined;
  ready: boolean;
  elements: Array<DecoratorClassElement | undefined>;
  fieldNames: Array<string | symbol | undefined>;
  cell: {value: Function};
  staticHost?: new (target: Function) => object;
  decorate?: (decorators: Array<Decorator>, name: string) => void;
  initialize?: () => void;
}

export type DecoratorClassHelperName =
  | "_captureDecoratorElement"
  | "_captureDecoratorName"
  | "_takeDecoratorName"
  | "_captureDecoratorFieldName"
  | "_getDecoratorFieldName"
  | "_captureDecoratorOriginal"
  | "_registerDecoratorStaticHost"
  | "_decoratorStaticBase"
  | "_decorateClassDefinition"
  | "_initializeClassDefinition"
  | "_registerDecoratorClass"
  | "_decoratorClassState"
  | "_decoratorClassBinding"
  | "_finishDecoratorClass"
  | "_setAnonymousDecoratorClassName"
  | "_setDecoratorFunctionName"
  | "_defineDecoratorProperty"
  | "_getDecoratorSuperclass";

function decoratorClassRuntimeFactory() {
  const ownKeys = Reflect.ownKeys;
  const deleteProperty = Reflect.deleteProperty;
  const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  const defineProperty = Object.defineProperty;
  const getPrototypeOf = Object.getPrototypeOf;
  const capturedElements = new WeakMap<symbol,
    {key: string | symbol; index: number} & (
      {kind: "element"; decorators: Array<Decorator>} | {kind: "field"}
    )
  >();
  const capturedNames = new Map<unknown, string | symbol>();
  const capturedOriginals = new WeakMap<symbol, Function>();
  const classStates = new WeakMap<Function, DecoratorClassState>();

  class DecoratorStaticBase {
    constructor(target: Function) {
      return target;
    }
  }

  function captureDecoratorOriginal(original: Function): symbol {
    const marker = Symbol();
    capturedOriginals.set(marker, original);
    return marker;
  }

  function registerDecoratorStaticHost(host: Function): Function {
    const registered = classStates.get(host);
    if (registered !== undefined) return registered.original;
    for (const key of ownKeys(host.prototype)) {
      if (typeof key !== "symbol") continue;
      const original = capturedOriginals.get(key);
      if (original === undefined) continue;
      const state = decoratorClassState(original);
      deleteProperty(host.prototype, key);
      capturedOriginals.delete(key);
      state.staticHost = host as new (target: Function) => object;
      classStates.set(host, state);
      return original;
    }
    throw new TypeError("Decorator static host has no original class");
  }

  function captureDecoratorElement(
    decorators: Array<Decorator>,
    key: unknown,
    index: number,
    isStatic = false,
  ): symbol {
    const propertyKey = toPropertyKey(key);
    if (isStatic && propertyKey === "prototype") {
      throw new TypeError("Classes may not have a static property named 'prototype'");
    }
    const marker = Symbol();
    capturedElements.set(marker, {kind: "element", decorators, key: propertyKey, index});
    return marker;
  }

  function captureDecoratorName(key: unknown, site: unknown, isStatic = false): string | symbol {
    const propertyKey = toPropertyKey(key);
    if (isStatic && propertyKey === "prototype") {
      throw new TypeError("Classes may not have a static property named 'prototype'");
    }
    capturedNames.set(site, propertyKey);
    return propertyKey;
  }

  function takeDecoratorName(site: unknown): string | symbol {
    const key = capturedNames.get(site);
    if (key === undefined) throw new TypeError("Decorator name is not captured");
    capturedNames.delete(site);
    return key;
  }

  function captureDecoratorFieldName(key: unknown, index: number): symbol {
    const marker = Symbol();
    capturedElements.set(marker, {kind: "field", key: toPropertyKey(key), index});
    return marker;
  }

  function getDecoratorFieldName(original: Function, index: number): string | symbol {
    const key = decoratorClassState(original).fieldNames[index];
    if (key === undefined) throw new TypeError("Decorator field name is not registered");
    return key;
  }

  function toPropertyKey(key: unknown): string | symbol {
    return ownKeys({[key as PropertyKey]: 0})[0];
  }

  function registerDecoratorClass(original: Function): DecoratorClassState {
    const registered = classStates.get(original);
    if (registered !== undefined) return registered;
    const state: DecoratorClassState = {
      original,
      final: undefined,
      ready: false,
      elements: [],
      fieldNames: [],
      cell: {
        get value(): Function {
          if (!state.ready) throw new ReferenceError("Class binding is not initialized");
          return state.final!;
        },
        set value(_value: Function) {
          if (!state.ready) throw new ReferenceError("Class binding is not initialized");
          throw new TypeError("Assignment to constant class binding");
        },
      },
    };
    classStates.set(original, state);
    for (const target of [original, original.prototype]) {
      for (const key of ownKeys(target)) {
        if (typeof key !== "symbol") continue;
        const captured = capturedElements.get(key);
        if (captured === undefined) continue;
        if (captured.kind === "field") {
          state.fieldNames[captured.index] = captured.key;
        } else {
          const descriptor = getOwnPropertyDescriptor(target, key)!;
          state.elements[captured.index] = {
            decorators: captured.decorators,
            key: captured.key,
            index: captured.index,
            target,
            descriptor,
          };
        }
        deleteProperty(target, key);
        capturedElements.delete(key);
      }
    }
    return state;
  }

  function decoratorClassState(original: Function): DecoratorClassState {
    const state = classStates.get(original);
    if (state === undefined) throw new TypeError("Decorator class is not registered");
    return state;
  }

  function decoratorClassBinding(original: Function): {value: Function} {
    return decoratorClassState(original).cell;
  }

  function finishDecoratorClass(
    name: string | symbol,
    decorators: Array<Decorator>,
    original: Function,
  ): Function {
    const state = decoratorClassState(original);
    decorateClassDefinition(name, decorators, original);
    initializeClassDefinition(state);
    return state.final!;
  }

  function decorateClassDefinition(
    name: string | symbol,
    decorators: Array<Decorator>,
    original: Function,
  ): DecoratorClassState {
    const state = decoratorClassState(original);
    setDecoratorFunctionName(original, name);
    state.decorate!(decorators, original.name);
    return state;
  }

  function initializeClassDefinition(state: DecoratorClassState): Function {
    state.initialize!();
    return state.final!;
  }

  function setDecoratorFunctionName<Value>(value: Value, key: string | symbol, prefix?: string): Value {
    const name = typeof key === "symbol" ? {[key]() {}}[key].name : key;
    defineProperty(value, "name", {
      value: prefix === undefined ? name : `${prefix} ${name}`,
      configurable: true,
      enumerable: false,
      writable: false,
    });
    return value;
  }

  function setAnonymousDecoratorClassName<Value extends Function>(
    original: Value,
    name: string | symbol,
    force = false,
  ): Value {
    if (force || typeof getOwnPropertyDescriptor(original, "name")?.value === "string") {
      setDecoratorFunctionName(original, name);
    }
    return original;
  }

  return {
    captureDecoratorElement,
    captureDecoratorName,
    takeDecoratorName,
    captureDecoratorFieldName,
    getDecoratorFieldName,
    captureDecoratorOriginal,
    registerDecoratorStaticHost,
    decoratorStaticBase: DecoratorStaticBase,
    decorateClassDefinition,
    initializeClassDefinition,
    registerDecoratorClass,
    decoratorClassState,
    decoratorClassBinding,
    finishDecoratorClass,
    setAnonymousDecoratorClassName,
    setDecoratorFunctionName,
    defineDecoratorProperty: defineProperty,
    getDecoratorSuperclass: getPrototypeOf,
  };
}

export const decoratorClassRuntimeFactorySource = String.raw`function decoratorClassRuntimeFactory() {
  var ownKeys = Reflect.ownKeys;
  var deleteProperty = Reflect.deleteProperty;
  var getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  var defineProperty = Object.defineProperty;
  var getPrototypeOf = Object.getPrototypeOf;
  var capturedElements = new WeakMap();
  var capturedNames = new Map();
  var capturedOriginals = new WeakMap();
  var classStates = new WeakMap();

  class DecoratorStaticBase {
    constructor(target) {
      return target;
    }
  }

  function captureDecoratorOriginal(original) {
    var marker = Symbol();
    capturedOriginals.set(marker, original);
    return marker;
  }

  function registerDecoratorStaticHost(host) {
    var registered = classStates.get(host);
    if (registered !== undefined) return registered.original;
    for (var key of ownKeys(host.prototype)) {
      if (typeof key !== "symbol") continue;
      var original = capturedOriginals.get(key);
      if (original === undefined) continue;
      var state = decoratorClassState(original);
      deleteProperty(host.prototype, key);
      capturedOriginals.delete(key);
      state.staticHost = host;
      classStates.set(host, state);
      return original;
    }
    throw new TypeError("Decorator static host has no original class");
  }

  function captureDecoratorElement(decorators, key, index, isStatic) {
    var propertyKey = toPropertyKey(key);
    if (isStatic && propertyKey === "prototype") {
      throw new TypeError("Classes may not have a static property named 'prototype'");
    }
    var marker = Symbol();
    capturedElements.set(marker, {kind: "element", decorators, key: propertyKey, index});
    return marker;
  }

  function captureDecoratorName(key, site, isStatic) {
    var propertyKey = toPropertyKey(key);
    if (isStatic && propertyKey === "prototype") {
      throw new TypeError("Classes may not have a static property named 'prototype'");
    }
    capturedNames.set(site, propertyKey);
    return propertyKey;
  }

  function takeDecoratorName(site) {
    var key = capturedNames.get(site);
    if (key === undefined) throw new TypeError("Decorator name is not captured");
    capturedNames.delete(site);
    return key;
  }

  function captureDecoratorFieldName(key, index) {
    var marker = Symbol();
    capturedElements.set(marker, {kind: "field", key: toPropertyKey(key), index});
    return marker;
  }

  function getDecoratorFieldName(original, index) {
    var key = decoratorClassState(original).fieldNames[index];
    if (key === undefined) throw new TypeError("Decorator field name is not registered");
    return key;
  }

  function toPropertyKey(key) {
    return ownKeys({[key]: 0})[0];
  }

  function registerDecoratorClass(original) {
    var registered = classStates.get(original);
    if (registered !== undefined) return registered;
    var state = {
      original,
      final: undefined,
      ready: false,
      elements: [],
      fieldNames: [],
      cell: {
        get value() {
          if (!state.ready) throw new ReferenceError("Class binding is not initialized");
          return state.final;
        },
        set value(value) {
          if (!state.ready) throw new ReferenceError("Class binding is not initialized");
          throw new TypeError("Assignment to constant class binding");
        },
      },
    };
    classStates.set(original, state);
    for (var target of [original, original.prototype]) {
      for (var key of ownKeys(target)) {
        if (typeof key !== "symbol") continue;
        var captured = capturedElements.get(key);
        if (captured === undefined) continue;
        if (captured.kind === "field") {
          state.fieldNames[captured.index] = captured.key;
        } else {
          var descriptor = getOwnPropertyDescriptor(target, key);
          state.elements[captured.index] = {
            decorators: captured.decorators,
            key: captured.key,
            index: captured.index,
            target,
            descriptor,
          };
        }
        deleteProperty(target, key);
        capturedElements.delete(key);
      }
    }
    return state;
  }

  function decoratorClassState(original) {
    var state = classStates.get(original);
    if (state === undefined) throw new TypeError("Decorator class is not registered");
    return state;
  }

  function decoratorClassBinding(original) {
    return decoratorClassState(original).cell;
  }

  function finishDecoratorClass(name, decorators, original) {
    var state = decoratorClassState(original);
    decorateClassDefinition(name, decorators, original);
    initializeClassDefinition(state);
    return state.final;
  }

  function decorateClassDefinition(name, decorators, original) {
    var state = decoratorClassState(original);
    setDecoratorFunctionName(original, name);
    state.decorate(decorators, original.name);
    return state;
  }

  function initializeClassDefinition(state) {
    state.initialize();
    return state.final;
  }

  function setDecoratorFunctionName(value, key, prefix) {
    var name = typeof key === "symbol" ? {[key]() {}}[key].name : key;
    defineProperty(value, "name", {
      value: prefix === undefined ? name : prefix + ' ' + name,
      configurable: true,
      enumerable: false,
      writable: false,
    });
    return value;
  }

  function setAnonymousDecoratorClassName(original, name, force) {
    if (force || typeof getOwnPropertyDescriptor(original, "name")?.value === "string") {
      setDecoratorFunctionName(original, name);
    }
    return original;
  }

  return {
    captureDecoratorElement, captureDecoratorName, takeDecoratorName,
    captureDecoratorFieldName, getDecoratorFieldName,
    captureDecoratorOriginal, registerDecoratorStaticHost, decoratorStaticBase: DecoratorStaticBase,
    decorateClassDefinition, initializeClassDefinition,
    registerDecoratorClass, decoratorClassState,
    decoratorClassBinding, finishDecoratorClass, setAnonymousDecoratorClassName,
    setDecoratorFunctionName,
    defineDecoratorProperty: defineProperty, getDecoratorSuperclass: getPrototypeOf,
  };
}`;

export const decoratorClassRuntimeBindings: Record<DecoratorClassHelperName, string> = {
  _captureDecoratorElement: "captureDecoratorElement",
  _captureDecoratorName: "captureDecoratorName",
  _takeDecoratorName: "takeDecoratorName",
  _captureDecoratorFieldName: "captureDecoratorFieldName",
  _getDecoratorFieldName: "getDecoratorFieldName",
  _captureDecoratorOriginal: "captureDecoratorOriginal",
  _registerDecoratorStaticHost: "registerDecoratorStaticHost",
  _decoratorStaticBase: "decoratorStaticBase",
  _decorateClassDefinition: "decorateClassDefinition",
  _initializeClassDefinition: "initializeClassDefinition",
  _registerDecoratorClass: "registerDecoratorClass",
  _decoratorClassState: "decoratorClassState",
  _decoratorClassBinding: "decoratorClassBinding",
  _finishDecoratorClass: "finishDecoratorClass",
  _setAnonymousDecoratorClassName: "setAnonymousDecoratorClassName",
  _setDecoratorFunctionName: "setDecoratorFunctionName",
  _defineDecoratorProperty: "defineDecoratorProperty",
  _getDecoratorSuperclass: "getDecoratorSuperclass",
};

const runtime = decoratorClassRuntimeFactory();

export const captureDecoratorElement = runtime.captureDecoratorElement;
export const captureDecoratorName = runtime.captureDecoratorName;
export const takeDecoratorName = runtime.takeDecoratorName;
export const captureDecoratorFieldName = runtime.captureDecoratorFieldName;
export const getDecoratorFieldName = runtime.getDecoratorFieldName;
export const captureDecoratorOriginal = runtime.captureDecoratorOriginal;
export const registerDecoratorStaticHost = runtime.registerDecoratorStaticHost;
export const decoratorStaticBase = runtime.decoratorStaticBase;
export const decorateClassDefinition = runtime.decorateClassDefinition;
export const initializeClassDefinition = runtime.initializeClassDefinition;
export const registerDecoratorClass = runtime.registerDecoratorClass;
export const decoratorClassState = runtime.decoratorClassState;
export const decoratorClassBinding = runtime.decoratorClassBinding;
export const finishDecoratorClass = runtime.finishDecoratorClass;
export const setAnonymousDecoratorClassName = runtime.setAnonymousDecoratorClassName;
export const setDecoratorFunctionName = runtime.setDecoratorFunctionName;
export const defineDecoratorProperty = runtime.defineDecoratorProperty;
export const getDecoratorSuperclass = runtime.getDecoratorSuperclass;
