import {
  decoratorClassRuntimeBindings,
  decoratorClassRuntimeFactorySource,
  type DecoratorClassHelperName,
} from "./decoratorClassRuntime";
import {
  decoratorPrivateChainFactory,
  decoratorPrivateChainFactorySource,
} from "./decoratorPrivateChain";

export type DecoratorKind = "class" | "method" | "getter" | "setter" | "field" | "accessor";

export interface DecoratorAccess {
  has?: (receiver: object) => boolean;
  get?: (receiver: object) => unknown;
  set?: (receiver: object, value: unknown) => void;
}

export interface DecoratorContext {
  kind: DecoratorKind;
  name: string | symbol;
  static?: boolean;
  private?: boolean;
  access?: DecoratorAccess;
  metadata?: object;
  addInitializer: (initializer: Function) => void;
}

export interface DecoratorDefinition {
  decorator: Function;
  receiver: unknown;
}

export type Decorator = Function | DecoratorDefinition;

export interface PrivateFieldCell {
  hasValue: boolean;
  receiver: unknown;
  value: unknown;
}

export interface PrivateFieldReference {
  value: unknown;
  readonly invoke: (...args: Array<unknown>) => unknown;
  readonly optionalInvoke: ((...args: Array<unknown>) => unknown) | undefined;
}

export type DecoratorHelperName =
  | DecoratorClassHelperName
  | "_toDecoratorPropertyKey"
  | "_applyDecorator"
  | "_constructDecorator"
  | "_appendDecoratorArguments"
  | "_esDecorate"
  | "_decorateClass"
  | "_runInitializers"
  | "_createMetadata"
  | "_defineMetadata"
  | "_privateField"
  | "_privateFieldIn"
  | "_privateFieldOptional"
  | "_privateChain";

function decoratorHelperFactory() {
  const ownKeys = Reflect.ownKeys;
  const applyDecorator = Reflect.apply;
  const constructDecorator = Reflect.construct;
  const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  const defineProperty = Object.defineProperty;
  const createObject = Object.create;
  const getProperty = Reflect.get;

  function toDecoratorPropertyKey(value: unknown): string | symbol {
    return ownKeys({[value as PropertyKey]: 0})[0];
  }

  function appendInternal<Value>(items: Array<Value>, value: Value): void {
    defineProperty(items, items.length, {
      value, configurable: true, enumerable: true, writable: true,
    });
  }

  function prependInternal<Value>(items: Array<Value>, value: Value): void {
    for (let index = items.length; index > 0; index--) {
      defineProperty(items, index, {
        value: items[index - 1], configurable: true, enumerable: true, writable: true,
      });
    }
    defineProperty(items, 0, {value, configurable: true, enumerable: true, writable: true});
  }

  function appendDecoratorArguments(target: Array<unknown>, values: Array<unknown>): Array<unknown> {
    const offset = target.length;
    const length = values.length;
    for (let index = 0; index < length; index++) {
      defineProperty(target, offset + index, {
        value: values[index], configurable: true, enumerable: true, writable: true,
      });
    }
    return target;
  }

  function esDecorate(
    ctor: Function | null,
    descriptorIn: PropertyDescriptor | null,
    decorators: Array<Decorator>,
    contextIn: DecoratorContext,
    initializers: Array<Function> | null,
    extraInitializers: Array<Function>,
  ): void {
    const {kind} = contextIn;
    const key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
    const target = !descriptorIn && ctor ? (contextIn.static ? ctor : ctor.prototype) : null;
    const descriptor = (descriptorIn ||
      (target
        ? getOwnPropertyDescriptor(target, contextIn.name)
        : {})) as PropertyDescriptor;
    for (let index = decorators.length - 1; index >= 0; index--) {
      const contextState = {isOpen: true};
      const context = createDecoratorContext(contextIn, extraInitializers, contextState);
      const value =
        kind === "accessor" ? {get: descriptor.get, set: descriptor.set} : descriptor[key];
      const definition = decorators[index];
      const decorator = typeof definition === "function" ? definition : definition.decorator;
      const receiver = typeof definition === "function" ? undefined : definition.receiver;
      const result = applyDecorator(decorator, receiver, [value, context]);
      contextState.isOpen = false;

      if (kind === "accessor") {
        if (result === undefined) continue;
        if (result === null || (typeof result !== "object" && typeof result !== "function")) {
          throw new TypeError("Object expected");
        }
        const accessorResult = result as {get?: unknown; set?: unknown; init?: unknown};
        const getter = accept(accessorResult.get);
        if (getter !== undefined) descriptor.get = getter as () => unknown;
        const setter = accept(accessorResult.set);
        if (setter !== undefined) descriptor.set = setter as (value: unknown) => void;
        const initializer = accept(accessorResult.init);
        if (initializer !== undefined) prependInternal(initializers!, initializer);
      } else {
        const replacement = accept(result);
        if (replacement !== undefined) {
          if (kind === "field") {
            prependInternal(initializers!, replacement);
          } else {
            descriptor[key] = replacement;
          }
        }
      }
    }

    if (target !== null) {
      defineProperty(target, contextIn.name, descriptor);
    }
  }

  function decorateClass(
    ctor: Function,
    decorators: Array<Decorator>,
    context: DecoratorContext,
    extraInitializers: Array<Function>,
  ): Function {
    const descriptor: PropertyDescriptor = {value: ctor};
    esDecorate(null, descriptor, decorators, context, null, extraInitializers);
    return descriptor.value as Function;
  }

  function runInitializers(
    thisArg: unknown,
    initializers: Array<Function>,
    value?: unknown,
  ): unknown {
    const hasValue = arguments.length > 2;
    let currentValue = value;
    for (let index = 0; index < initializers.length; index++) {
      currentValue = applyDecorator(initializers[index], thisArg, hasValue ? [currentValue] : []);
    }
    return hasValue ? currentValue : undefined;
  }

  function createMetadata(superClass: Function | null): object | undefined {
    const metadataKey = getMetadataKey();
    if (metadataKey === undefined) return undefined;
    const superMetadata = superClass === null ? undefined : getProperty(superClass, metadataKey);
    return createObject(superMetadata ?? null);
  }

  function defineMetadata(ctor: Function, metadata: object | undefined): void {
    const metadataKey = getMetadataKey();
    if (metadataKey === undefined || metadata === undefined) return;
    defineProperty(ctor, metadataKey, {
      configurable: true,
      enumerable: false,
      writable: true,
      value: metadata,
    });
  }

  function privateField(receiver: unknown, cell: PrivateFieldCell): PrivateFieldReference {
    const read = (): unknown => {
      if (!privateFieldIn(receiver, cell)) throw new TypeError("Invalid private field access");
      return cell.value;
    };
    return {
      get value(): unknown {
        return read();
      },
      set value(value: unknown) {
        if (!privateFieldIn(receiver, cell)) throw new TypeError("Invalid private field access");
        cell.value = value;
      },
      get invoke(): (...args: Array<unknown>) => unknown {
        const value = read();
        return (...args: Array<unknown>): unknown =>
          applyDecorator(value as Function, receiver, args);
      },
      get optionalInvoke(): ((...args: Array<unknown>) => unknown) | undefined {
        const value = read();
        return value === null || value === undefined
          ? undefined
          : (...args: Array<unknown>): unknown => applyDecorator(value as Function, receiver, args);
      },
    };
  }

  function privateFieldOptional(
    receiver: unknown,
    cell: PrivateFieldCell,
  ): PrivateFieldReference | undefined {
    return receiver === null || receiver === undefined ? undefined : privateField(receiver, cell);
  }

  function privateFieldIn(receiver: unknown, cell: PrivateFieldCell): boolean {
    if (receiver === null || (typeof receiver !== "object" && typeof receiver !== "function")) {
      throw new TypeError("Object expected");
    }
    return cell.hasValue && receiver === cell.receiver;
  }

  function createDecoratorContext(
    contextIn: DecoratorContext,
    extraInitializers: Array<Function>,
    contextState: {isOpen: boolean},
  ): DecoratorContext {
    const context = {} as DecoratorContext;
    for (const property in contextIn) {
      (context as unknown as Record<string, unknown>)[property] =
        property === "access" ? {} : (contextIn as unknown as Record<string, unknown>)[property];
    }
    const access = context.access as DecoratorAccess | undefined;
    for (const property in contextIn.access as DecoratorAccess) {
      (access as unknown as Record<string, unknown>)[property] = (
        contextIn.access as unknown as Record<string, unknown>
      )[property];
    }
    context.addInitializer = (initializer: Function): void => {
      if (!contextState.isOpen) {
        throw new TypeError("Cannot add initializers after decoration has completed");
      }
      appendInternal(extraInitializers, accept(initializer || null)!);
    };
    return context;
  }

  function accept(value: unknown): Function | undefined {
    if (typeof value !== "function") {
      if (value !== undefined) throw new TypeError("Function expected");
      return undefined;
    }
    return value;
  }

  function getMetadataKey(): symbol | undefined {
    if (typeof Symbol !== "function") return undefined;
    return (Symbol as unknown as {metadata?: symbol}).metadata || Symbol.for("Symbol.metadata");
  }

  return {
    toDecoratorPropertyKey,
    applyDecorator,
    constructDecorator,
    appendDecoratorArguments,
    esDecorate,
    decorateClass,
    runInitializers,
    createMetadata,
    defineMetadata,
    privateField,
    privateFieldIn,
    privateFieldOptional,
    privateChain: decoratorPrivateChainFactory(privateField),
  };
}

const decoratorHelperFactorySource = String.raw`function decoratorHelperFactory() {
  var ownKeys = Reflect.ownKeys;
  var applyDecorator = Reflect.apply;
  var constructDecorator = Reflect.construct;
  var getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  var defineProperty = Object.defineProperty;
  var createObject = Object.create;
  var getProperty = Reflect.get;

  function toDecoratorPropertyKey(value) {
    return ownKeys({[value]: 0})[0];
  }

  function appendInternal(items, value) {
    defineProperty(items, items.length, {
      value, configurable: true, enumerable: true, writable: true,
    });
  }

  function prependInternal(items, value) {
    for (var index = items.length; index > 0; index--) {
      defineProperty(items, index, {
        value: items[index - 1], configurable: true, enumerable: true, writable: true,
      });
    }
    defineProperty(items, 0, {value, configurable: true, enumerable: true, writable: true});
  }

  function appendDecoratorArguments(target, values) {
    var offset = target.length;
    var length = values.length;
    for (var index = 0; index < length; index++) {
      defineProperty(target, offset + index, {
        value: values[index], configurable: true, enumerable: true, writable: true,
      });
    }
    return target;
  }

  function esDecorate(ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
    var kind = contextIn.kind;
    var key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
    var target = !descriptorIn && ctor
      ? contextIn.static ? ctor : ctor.prototype
      : null;
    var descriptor = descriptorIn || (target
      ? getOwnPropertyDescriptor(target, contextIn.name)
      : {});
    for (var index = decorators.length - 1; index >= 0; index--) {
      var contextState = {isOpen: true};
      var context = createDecoratorContext(contextIn, extraInitializers, contextState);
      var value = kind === "accessor"
        ? {get: descriptor.get, set: descriptor.set}
        : descriptor[key];
      var definition = decorators[index];
      var decorator = typeof definition === "function" ? definition : definition.decorator;
      var receiver = typeof definition === "function" ? undefined : definition.receiver;
      var result = applyDecorator(decorator, receiver, [value, context]);
      contextState.isOpen = false;

      if (kind === "accessor") {
        if (result === undefined) continue;
        if (result === null || (typeof result !== "object" && typeof result !== "function")) {
          throw new TypeError("Object expected");
        }
        var getter = accept(result.get);
        if (getter !== undefined) descriptor.get = getter;
        var setter = accept(result.set);
        if (setter !== undefined) descriptor.set = setter;
        var initializer = accept(result.init);
        if (initializer !== undefined) prependInternal(initializers, initializer);
      } else {
        var replacement = accept(result);
        if (replacement !== undefined) {
          if (kind === "field") {
            prependInternal(initializers, replacement);
          } else {
            descriptor[key] = replacement;
          }
        }
      }
    }

    if (target !== null) {
      defineProperty(target, contextIn.name, descriptor);
    }
  }

  function decorateClass(ctor, decorators, context, extraInitializers) {
    var descriptor = {value: ctor};
    esDecorate(null, descriptor, decorators, context, null, extraInitializers);
    return descriptor.value;
  }

  function runInitializers(thisArg, initializers, value) {
    var hasValue = arguments.length > 2;
    var currentValue = value;
    for (var index = 0; index < initializers.length; index++) {
      currentValue = applyDecorator(initializers[index], thisArg, hasValue ? [currentValue] : []);
    }
    return hasValue ? currentValue : undefined;
  }

  function createMetadata(superClass) {
    var metadataKey = getMetadataKey();
    if (metadataKey === undefined) return undefined;
    var superMetadata = superClass === null ? undefined : getProperty(superClass, metadataKey);
    return createObject(superMetadata ?? null);
  }

  function defineMetadata(ctor, metadata) {
    var metadataKey = getMetadataKey();
    if (metadataKey === undefined || metadata === undefined) return;
    defineProperty(ctor, metadataKey, {
      configurable: true,
      enumerable: false,
      writable: true,
      value: metadata,
    });
  }

  function privateField(receiver, cell) {
    var read = function () {
      if (!privateFieldIn(receiver, cell)) throw new TypeError("Invalid private field access");
      return cell.value;
    };
    return {
      get value() {
        return read();
      },
      set value(value) {
        if (!privateFieldIn(receiver, cell)) throw new TypeError("Invalid private field access");
        cell.value = value;
      },
      get invoke() {
        var value = read();
        return (...args) => applyDecorator(value, receiver, args);
      },
      get optionalInvoke() {
        var value = read();
        return value === null || value === undefined
          ? undefined
          : (...args) => applyDecorator(value, receiver, args);
      },
    };
  }

  function privateFieldOptional(receiver, cell) {
    return receiver === null || receiver === undefined ? undefined : privateField(receiver, cell);
  }

  function privateFieldIn(receiver, cell) {
    if (receiver === null || (typeof receiver !== "object" && typeof receiver !== "function")) {
      throw new TypeError("Object expected");
    }
    return cell.hasValue && receiver === cell.receiver;
  }

  function createDecoratorContext(contextIn, extraInitializers, contextState) {
    var context = {};
    for (var property in contextIn) {
      context[property] = property === "access" ? {} : contextIn[property];
    }
    for (var property in contextIn.access) {
      context.access[property] = contextIn.access[property];
    }
    context.addInitializer = function (initializer) {
      if (!contextState.isOpen) {
        throw new TypeError("Cannot add initializers after decoration has completed");
      }
      appendInternal(extraInitializers, accept(initializer || null));
    };
    return context;
  }

  function accept(value) {
    if (typeof value !== "function") {
      if (value !== undefined) throw new TypeError("Function expected");
      return undefined;
    }
    return value;
  }

  function getMetadataKey() {
    if (typeof Symbol !== "function") return undefined;
    return Symbol.metadata || Symbol.for("Symbol.metadata");
  }

  return {
    toDecoratorPropertyKey,
    applyDecorator, constructDecorator, appendDecoratorArguments,
    esDecorate, decorateClass, runInitializers, createMetadata, defineMetadata,
    privateField, privateFieldIn, privateFieldOptional,
    privateChain: (${decoratorPrivateChainFactorySource})(privateField),
  };
}`;

const runtimeHelpers = decoratorHelperFactory();

export const toDecoratorPropertyKey = runtimeHelpers.toDecoratorPropertyKey;
export const applyDecorator = runtimeHelpers.applyDecorator;
export const constructDecorator = runtimeHelpers.constructDecorator;
export const appendDecoratorArguments = runtimeHelpers.appendDecoratorArguments;

export const esDecorate = runtimeHelpers.esDecorate as (
  ctor: Function | null,
  descriptorIn: PropertyDescriptor | null,
  decorators: Array<Decorator>,
  contextIn: DecoratorContext,
  initializers: Array<Function> | null,
  extraInitializers: Array<Function>,
) => void;

export const decorateClass = runtimeHelpers.decorateClass as (
  ctor: Function,
  decorators: Array<Decorator>,
  context: DecoratorContext,
  extraInitializers: Array<Function>,
) => Function;

export const runInitializers = runtimeHelpers.runInitializers as (
  thisArg: unknown,
  initializers: Array<Function>,
  value?: unknown,
) => unknown;

export const createMetadata = runtimeHelpers.createMetadata as (
  superClass: Function | null,
) => object | undefined;
export const defineMetadata = runtimeHelpers.defineMetadata as (
  ctor: Function,
  metadata: object | undefined,
) => void;

export const privateField = runtimeHelpers.privateField;
export const privateFieldIn = runtimeHelpers.privateFieldIn;
export const privateFieldOptional = runtimeHelpers.privateFieldOptional;
export const privateChain = runtimeHelpers.privateChain;

export function emitDecoratorHelperCode(
  aliasesOrNames:
    Readonly<Partial<Record<DecoratorHelperName, string>>> | readonly DecoratorHelperName[],
): string {
  const bindings: Record<DecoratorHelperName, string> = {
    ...decoratorClassRuntimeBindings,
    _toDecoratorPropertyKey: "toDecoratorPropertyKey",
    _applyDecorator: "applyDecorator",
    _constructDecorator: "constructDecorator",
    _appendDecoratorArguments: "appendDecoratorArguments",
    _esDecorate: "esDecorate",
    _decorateClass: "decorateClass",
    _runInitializers: "runInitializers",
    _createMetadata: "createMetadata",
    _defineMetadata: "defineMetadata",
    _privateField: "privateField",
    _privateFieldIn: "privateFieldIn",
    _privateFieldOptional: "privateFieldOptional",
    _privateChain: "privateChain",
  };
  let aliases: Partial<Record<DecoratorHelperName, string>>;
  if (Array.isArray(aliasesOrNames)) {
    aliases = {};
    for (const name of aliasesOrNames as readonly DecoratorHelperName[]) {
      aliases[name] = name;
    }
  } else {
    aliases = {...(aliasesOrNames as Readonly<Partial<Record<DecoratorHelperName, string>>>)};
  }
  const requested = Object.keys(aliases) as Array<DecoratorHelperName>;
  for (const name of requested) {
    if (!Object.prototype.hasOwnProperty.call(bindings, name)) {
      throw new TypeError(`Unknown decorator helper: ${String(name)}`);
    }
    if (!/^[$A-Z_a-z][$\w]*$/.test(aliases[name]!)) {
      throw new TypeError(`Invalid decorator helper alias: ${String(aliases[name])}`);
    }
  }
  const groups: Array<{source: string; names: Array<DecoratorHelperName>}> = [
    {source: decoratorHelperFactorySource, names: []},
    {source: decoratorClassRuntimeFactorySource, names: []},
  ];
  for (const name of requested) {
    groups[Object.prototype.hasOwnProperty.call(decoratorClassRuntimeBindings, name) ? 1 : 0]
      .names.push(name);
  }
  return groups.filter((group) => group.names.length > 0).map((group) => {
    const destructuring = group.names.map((name) => `${bindings[name]}: ${aliases[name]}`).join(", ");
    return `const {${destructuring}} = (${group.source})();`;
  }).join("\n");
}
