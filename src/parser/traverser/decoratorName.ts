import type {DecoratorClassNameContext} from "../decorators";
import {TokenType as tt} from "../tokenizer/types";
import {state} from "./base";

export function recordDecoratorClassName(
  expressionStartToken: number,
  expressionEndToken: number,
  context: DecoratorClassNameContext,
): void {
  for (let index = state.classes.length - 1; index >= 0; index--) {
    const decoratedClass = state.classes[index];
    if (
      !decoratedClass.isExpression ||
      decoratedClass.nameToken !== null ||
      decoratedClass.statementStartToken < expressionStartToken ||
      decoratedClass.classEndToken > expressionEndToken
    ) {
      continue;
    }
    let openParens = 0;
    let closeParens = 0;
    let isAnonymousClass = true;
    for (
      let tokenIndex = expressionStartToken;
      tokenIndex < decoratedClass.statementStartToken;
      tokenIndex++
    ) {
      const token = state.tokens[tokenIndex];
      if (token.isType) continue;
      if (token.type === tt.parenL) openParens++;
      else isAnonymousClass = false;
    }
    for (
      let tokenIndex = decoratedClass.classEndToken;
      tokenIndex < expressionEndToken;
      tokenIndex++
    ) {
      const token = state.tokens[tokenIndex];
      if (token.isType || token.type === tt.nonNullAssertion) continue;
      if (token.type === tt.parenR) closeParens++;
      else isAnonymousClass = false;
    }
    if (isAnonymousClass && openParens === closeParens) {
      decoratedClass.nameContext = context;
      return;
    }
  }
}
