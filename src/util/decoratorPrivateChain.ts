import type {PrivateFieldCell, PrivateFieldReference} from "./decoratorHelpers";

export interface DecoratorPrivateChain {
  value: unknown;
  optional: () => DecoratorPrivateChain | undefined;
  readonly get: (key: PropertyKey) => DecoratorPrivateChain;
  readonly private: (cell: PrivateFieldCell) => DecoratorPrivateChain;
  readonly access: (
    read: (receiver: unknown) => unknown,
    write: (receiver: unknown, value: unknown) => void,
  ) => DecoratorPrivateChain;
  readonly call: (...args: Array<unknown>) => DecoratorPrivateChain;
  readonly invoke: (...args: Array<unknown>) => unknown;
  readonly optionalInvoke: ((...args: Array<unknown>) => unknown) | undefined;
}

export interface DecoratorPrivateChainFactory {
  (value: unknown, receiver?: unknown): DecoratorPrivateChain;
  readonly group: (reference: DecoratorPrivateChain | undefined) => DecoratorPrivateChain;
}

export function decoratorPrivateChainFactory(
  privateField: (receiver: unknown, cell: PrivateFieldCell) => PrivateFieldReference,
): DecoratorPrivateChainFactory {
  const apply = Reflect.apply;

  function privateChain(value: unknown, receiver?: unknown): DecoratorPrivateChain {
    return reference(() => value, undefined, receiver);
  }

  function reference(
    read: () => unknown,
    write: ((value: unknown) => void) | undefined,
    receiver: unknown,
  ): DecoratorPrivateChain {
    return {
      get value(): unknown {
        return read();
      },
      set value(value: unknown) {
        if (write === undefined) throw new TypeError("Invalid assignment target");
        write(value);
      },
      optional(): DecoratorPrivateChain | undefined {
        const value = read();
        return value === null || value === undefined ? undefined : privateChain(value, receiver);
      },
      get get(): DecoratorPrivateChain["get"] {
        const base = read() as Record<PropertyKey, unknown>;
        return (key) => reference(() => base[key], (value) => {base[key] = value;}, base);
      },
      get private(): DecoratorPrivateChain["private"] {
        const base = read();
        return (cell) => {
          const field = privateField(base, cell);
          return reference(() => field.value, (value) => {field.value = value;}, base);
        };
      },
      get access(): DecoratorPrivateChain["access"] {
        const base = read();
        return (get, set) => reference(() => get(base), (value) => set(base, value), base);
      },
      get call(): DecoratorPrivateChain["call"] {
        const value = read();
        return (...args) => privateChain(apply(value as Function, receiver, args));
      },
      get invoke(): DecoratorPrivateChain["invoke"] {
        const value = read();
        return (...args) => apply(value as Function, receiver, args);
      },
      get optionalInvoke(): DecoratorPrivateChain["optionalInvoke"] {
        const value = read();
        return value === null || value === undefined
          ? undefined
          : (...args) => apply(value as Function, receiver, args);
      },
    };
  }

  return Object.assign(privateChain, {
    group: (reference: DecoratorPrivateChain | undefined): DecoratorPrivateChain =>
      reference === undefined ? privateChain(undefined) : reference,
  });
}

export const decoratorPrivateChainFactorySource = String.raw`function decoratorPrivateChainFactory(privateField) {
  "use strict";
  var apply = Reflect.apply;

  function privateChain(value, receiver) {
    return reference(() => value, undefined, receiver);
  }

  function reference(read, write, receiver) {
    return {
      get value() {
        return read();
      },
      set value(value) {
        if (write === undefined) throw new TypeError("Invalid assignment target");
        write(value);
      },
      optional() {
        var value = read();
        return value === null || value === undefined ? undefined : privateChain(value, receiver);
      },
      get get() {
        var base = read();
        return key => reference(() => base[key], value => {base[key] = value;}, base);
      },
      get private() {
        var base = read();
        return cell => {
          var field = privateField(base, cell);
          return reference(() => field.value, value => {field.value = value;}, base);
        };
      },
      get access() {
        var base = read();
        return (get, set) => reference(() => get(base), value => set(base, value), base);
      },
      get call() {
        var value = read();
        return (...args) => privateChain(apply(value, receiver, args));
      },
      get invoke() {
        var value = read();
        return (...args) => apply(value, receiver, args);
      },
      get optionalInvoke() {
        var value = read();
        return value === null || value === undefined
          ? undefined
          : (...args) => apply(value, receiver, args);
      },
    };
  }

  return Object.assign(privateChain, {
    group: reference => reference === undefined ? privateChain(undefined) : reference,
  });
}`;
