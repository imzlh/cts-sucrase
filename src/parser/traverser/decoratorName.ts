import type {DecoratorClassNameContext} from "../decorators";
import {TokenType as tt} from "../tokenizer/types";
import {state} from "./base";

export function recordDecoratorClassName(
  expressionStartToken: number,
  expressionEndToken: number,
  context: DecoratorClassNameContext,
): void {
  const lastClass = state.classes[state.classes.length - 1];
  if (lastClass === undefined || lastClass.classEndToken <= expressionStartToken) {
    return;
  }
  let openParens = 0;
  let prefixEndToken = expressionStartToken;
  while (prefixEndToken < expressionEndToken) {
    const token = state.tokens[prefixEndToken];
    if (token.isType) {
      prefixEndToken++;
    } else if (token.type === tt.parenL) {
      openParens++;
      prefixEndToken++;
    } else {
      break;
    }
  }
  for (let index = state.classes.length - 1; index >= 0; index--) {
    const decoratedClass = state.classes[index];
    // Classes are appended in completion order, including nested classes.
    if (decoratedClass.classEndToken <= expressionStartToken) {
      break;
    }
    if (
      !decoratedClass.isExpression ||
      decoratedClass.nameToken !== null ||
      decoratedClass.statementStartToken < expressionStartToken ||
      decoratedClass.statementStartToken > prefixEndToken ||
      decoratedClass.classEndToken > expressionEndToken
    ) {
      continue;
    }
    let closeParens = 0;
    let isAnonymousClass = true;
    for (
      let tokenIndex = decoratedClass.classEndToken;
      tokenIndex < expressionEndToken;
      tokenIndex++
    ) {
      const token = state.tokens[tokenIndex];
      if (token.isType || token.type === tt.nonNullAssertion) continue;
      if (token.type === tt.parenR) closeParens++;
      else {
        isAnonymousClass = false;
        break;
      }
    }
    if (isAnonymousClass && openParens === closeParens) {
      decoratedClass.nameContext = context;
      return;
    }
  }
}
