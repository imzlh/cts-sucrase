import type {DecoratedClass} from "../parser/decorators";
import type {Token} from "../parser/tokenizer";
import {TokenType as tt} from "../parser/tokenizer/types";
import {getIdentifierName, getStringValue} from "./getLiteralName";

export type DecoratorClassNamePlan =
  | {kind: "static"; nameCode: string}
  | {kind: "computed"; startToken: number; endToken: number; isClassField: boolean};

export function getDecoratorClassNamePlan(
  code: string,
  tokens: Array<Token>,
  decoratedClass: DecoratedClass,
): DecoratorClassNamePlan {
  if (decoratedClass.nameToken !== null) {
    return staticName(getIdentifierName(code, tokens[decoratedClass.nameToken]));
  }
  const context = decoratedClass.nameContext;
  if (context === null) {
    return staticName(decoratedClass.isDefaultExport ? "default" : "");
  }
  if (context.kind === "default") return staticName("default");
  if (context.kind === "identifier") {
    return staticName(getIdentifierName(code, tokens[context.token]));
  }
  const token = tokens[context.startToken];
  if (token.type === tt.bracketL) {
    return {
      kind: "computed",
      startToken: context.startToken + 1,
      endToken: context.endToken - 1,
      isClassField: context.isClassField,
    };
  }
  if (token.type === tt.hash) {
    return staticName(`#${getIdentifierName(code, tokens[context.startToken + 1])}`);
  }
  if (token.type === tt.string) return staticName(getStringValue(code, token));
  if (token.type === tt.num || token.type === tt.bigint) {
    const literal = code.slice(token.start, token.end);
    return {kind: "static", nameCode: `(${literal})+""`};
  }
  return staticName(getIdentifierName(code, token));
}

function staticName(name: string): DecoratorClassNamePlan {
  return {kind: "static", nameCode: JSON.stringify(name)};
}
