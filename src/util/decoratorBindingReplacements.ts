import type {DecoratedClass} from "../parser/decorators";
import type {Token} from "../parser/tokenizer";
import type {Scope} from "../parser/tokenizer/state";
import {TokenType as tt} from "../parser/tokenizer/types";
import {getDecoratorClassBindingReferences} from "./decoratorBindings";

export interface DecoratorClassBindingReplacement {
  code: string;
}

export function createDecoratorClassBindingReplacements(
  code: string,
  tokens: Array<Token>,
  scopes: Array<Scope>,
  decoratedClass: DecoratedClass,
  cellExpr: string,
): Map<number, DecoratorClassBindingReplacement> {
  const references = getDecoratorClassBindingReferences(code, tokens, scopes, decoratedClass);
  const replacements = new Map<number, DecoratorClassBindingReplacement>();
  if (references.size === 0) {
    return replacements;
  }
  const openingParens = getOpeningParens(tokens, decoratedClass);
  const value = `${cellExpr}.value`;
  for (const [tokenIndex, reference] of references) {
    const replacement = reference.isShorthand
      ? `${code.slice(tokens[tokenIndex].start, tokens[tokenIndex].end)}:${value}`
      : !reference.isJSX && isBareInvocation(tokens, tokenIndex, openingParens)
        ? `(0,${value})`
        : value;
    replacements.set(tokenIndex, {code: replacement});
  }
  return replacements;
}

function getOpeningParens(tokens: Array<Token>, decoratedClass: DecoratedClass): Map<number, number> {
  const openingParens = new Map<number, number>();
  const stack: Array<number> = [];
  for (
    let tokenIndex = decoratedClass.classToken;
    tokenIndex < decoratedClass.classEndToken;
    tokenIndex++
  ) {
    const token = tokens[tokenIndex];
    if (token.isType) {
      continue;
    }
    if (token.type === tt.parenL) {
      stack.push(tokenIndex);
    } else if (token.type === tt.parenR) {
      const opening = stack.pop();
      if (opening !== undefined) {
        openingParens.set(tokenIndex, opening);
      }
    }
  }
  return openingParens;
}

function isBareInvocation(
  tokens: Array<Token>,
  tokenIndex: number,
  openingParens: Map<number, number>,
): boolean {
  let expressionStart = tokenIndex;
  let expressionEnd = nextValueToken(tokens, tokenIndex + 1);
  while (tokens[expressionEnd]?.type === tt.parenR) {
    const opening = openingParens.get(expressionEnd);
    if (
      opening === undefined ||
      previousValueToken(tokens, expressionStart - 1) !== opening ||
      tokens[opening].subscriptStartIndex !== null
    ) {
      break;
    }
    expressionStart = opening;
    expressionEnd = nextValueToken(tokens, expressionEnd + 1);
  }
  const next = tokens[expressionEnd];
  if (next?.type === tt.backQuote) {
    return true;
  }
  if (next?.subscriptStartIndex !== expressionStart) {
    return false;
  }
  return next.type === tt.parenL ||
    (next.type === tt.questionDot &&
      tokens[nextValueToken(tokens, expressionEnd + 1)]?.type === tt.parenL);
}

function nextValueToken(tokens: Array<Token>, tokenIndex: number): number {
  while (tokens[tokenIndex]?.isType || tokens[tokenIndex]?.type === tt.nonNullAssertion) {
    tokenIndex++;
  }
  return tokenIndex;
}

function previousValueToken(tokens: Array<Token>, tokenIndex: number): number {
  while (tokens[tokenIndex]?.isType) {
    tokenIndex--;
  }
  return tokenIndex;
}
