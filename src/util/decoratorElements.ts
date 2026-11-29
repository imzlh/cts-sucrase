import type {DecoratedElement} from "../parser/decorators";

export interface AutoAccessorCodeOptions {
  isStatic: boolean;
  keyCode: string;
  privateName: string | null;
  storageName: string;
  storageCode?: string;
  descriptorName: string | null;
}

export interface AutoAccessorCode {
  members: string;
  descriptor: string | null;
}

export function createElementAccessCode(
  element: DecoratedElement,
  keyCode: string,
  privateName: string | null,
): string {
  const {kind, isPrivate} = element;
  if (
    kind !== "method" &&
    kind !== "getter" &&
    kind !== "setter" &&
    kind !== "field" &&
    kind !== "accessor"
  ) {
    throw new Error(`Cannot create decorator access for ${kind}`);
  }
  if (isPrivate && privateName === null) {
    throw new Error("A private decorator access requires a private name");
  }
  const member = isPrivate ? `.#${privateName}` : `[${keyCode}]`;
  const entries = [`has: receiver => ${isPrivate ? `#${privateName}` : keyCode} in receiver`];
  const checkReceiver = isPrivate
    ? ""
    : 'if (receiver === null || (typeof receiver !== "object" && typeof receiver !== "function")) throw new TypeError("Object expected");';
  if (kind !== "setter") {
    entries.push(`get: receiver => {${checkReceiver}return receiver${member};}`);
  }
  if (kind === "field" || kind === "accessor" || kind === "setter") {
    entries.push(`set: (receiver, value) => {${checkReceiver}receiver${member} = value;}`);
  }
  return `{${entries.join(",")}}`;
}

export function createAutoAccessorCode({
  isStatic,
  keyCode,
  privateName,
  storageName,
  storageCode,
  descriptorName,
}: AutoAccessorCodeOptions): AutoAccessorCode {
  const modifier = isStatic ? "static " : "";
  const key = privateName === null ? `[${keyCode}]` : `#${privateName}`;
  const storage = storageCode ?? `this.#${storageName}`;
  const useDescriptor = privateName !== null && descriptorName !== null;
  const getter = useDescriptor ? `Reflect.apply(${descriptorName}.get, this, [])` : storage;
  const setter = useDescriptor
    ? `Reflect.apply(${descriptorName}.set, this, [value])`
    : `${storage} = value`;
  return {
    members: `${modifier}get ${key}(){return ${getter};}${modifier}set ${key}(value){${setter};}`,
    descriptor: useDescriptor
      ? `{get(){return ${storage};},set(value){${storage} = value;}}`
      : null,
  };
}
