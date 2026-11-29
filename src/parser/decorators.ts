export interface DecoratorRecord {
  startToken: number;
  endToken: number;
  expressionStartToken: number;
  expressionEndToken: number;
  start: number;
  end: number;
  expressionStart: number;
  expressionEnd: number;
}

export type DecoratorClassNameContext =
  | {kind: "identifier"; token: number}
  | {kind: "property"; startToken: number; endToken: number; isClassField: boolean}
  | {kind: "default"};

export type DecoratedElementKind =
  | "method"
  | "getter"
  | "setter"
  | "field"
  | "accessor"
  | "static-block"
  | "constructor"
  | "invalid";

export interface DecoratedElement {
  startToken: number;
  memberStartToken: number;
  endToken: number;
  start: number;
  end: number;
  decorators: Array<DecoratorRecord>;
  kind: DecoratedElementKind;
  modifierStartToken: number;
  modifierEndToken: number;
  modifierStart: number;
  modifierEnd: number;
  keyStartToken: number | null;
  keyEndToken: number | null;
  keyExpressionStartToken: number | null;
  keyExpressionEndToken: number | null;
  valueStartToken: number | null;
  valueEndToken: number | null;
  bodyStartToken: number | null;
  bodyEndToken: number | null;
  isStatic: boolean;
  isPrivate: boolean;
  isComputed: boolean;
  isAsync: boolean;
  isGenerator: boolean;
  isAbstract: boolean;
  isDeclare: boolean;
  isReadonly: boolean;
  isAutoAccessor: boolean;
  isDefinite: boolean;
  isOptional: boolean;
  hasInitializer: boolean;
  hasSemicolon: boolean;
  isBareField: boolean;
  isInvalidTarget: boolean;
  paramsStartToken: number | null;
  paramsEndToken: number | null;
  parameterCount: number | null;
  hasParameterDecorators: boolean;
  hasParameterProperties: boolean;
}

export interface DecoratedClass {
  classToken: number;
  classStartToken: number;
  classEndToken: number;
  statementStartToken: number;
  statementEndToken: number;
  startToken: number;
  endToken: number;
  start: number;
  end: number;
  headerStartToken: number;
  headerEndToken: number;
  openBraceToken: number;
  closeBraceToken: number;
  nameToken: number | null;
  nameContext: DecoratorClassNameContext | null;
  modifierStartToken: number;
  modifierEndToken: number;
  exportToken: number | null;
  defaultToken: number | null;
  heritageStartToken: number | null;
  heritageEndToken: number | null;
  isExpression: boolean;
  isExported: boolean;
  isDefaultExport: boolean;
  isAbstract: boolean;
  isDeclare: boolean;
  decorators: Array<DecoratorRecord>;
  elements: Array<DecoratedElement>;
}

export function createDecoratorRecord(
  startToken: number,
  endToken: number,
  expressionStartToken: number,
  expressionEndToken: number,
  tokens: Array<{start: number; end: number}>,
): DecoratorRecord {
  return {
    startToken,
    endToken,
    expressionStartToken,
    expressionEndToken,
    start: tokens[startToken]?.start ?? 0,
    end: tokens[endToken - 1]?.end ?? tokens[startToken]?.end ?? 0,
    expressionStart: tokens[expressionStartToken]?.start ?? 0,
    expressionEnd: tokens[expressionEndToken - 1]?.end ?? tokens[expressionStartToken]?.end ?? 0,
  };
}
