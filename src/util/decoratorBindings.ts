import type {DecoratedClass} from "../parser/decorators";
import {
  IdentifierRole,
  isDeclaration,
  isFunctionScopedDeclaration,
  type Token,
} from "../parser/tokenizer";
import type {Scope} from "../parser/tokenizer/state";
import {TokenType as tt} from "../parser/tokenizer/types";
import {getIdentifierName} from "./getLiteralName";

export interface DecoratorClassBindingReference {
  name: string;
  isShorthand: boolean;
  isJSX: boolean;
}

export function getDecoratorClassBindingReferences(
  code: string,
  tokens: Array<Token>,
  scopes: Array<Scope>,
  decoratedClass: DecoratedClass,
): Map<number, DecoratorClassBindingReference> {
  const references = new Map<number, DecoratorClassBindingReference>();
  if (decoratedClass.nameToken === null) {
    return references;
  }
  const name = getIdentifierName(code, tokens[decoratedClass.nameToken]);
  const shadowedScopes = new Set<Scope>();
  const activeScopes: Array<Scope> = [];
  let scopeIndex = scopes.length - 1;
  for (let tokenIndex = tokens.length - 1; tokenIndex >= decoratedClass.classToken; tokenIndex--) {
    while (activeScopes.length > 0 && activeScopes[activeScopes.length - 1].startTokenIndex > tokenIndex) {
      activeScopes.pop();
    }
    while (scopeIndex >= 0 && scopes[scopeIndex].endTokenIndex === tokenIndex + 1) {
      activeScopes.push(scopes[scopeIndex--]);
    }
    const token = tokens[tokenIndex];
    if (
      tokenIndex === decoratedClass.nameToken ||
      tokenIndex >= decoratedClass.classEndToken ||
      token.isType ||
      token.type !== tt.name ||
      !isDeclaration(token) ||
      getIdentifierName(code, token) !== name
    ) {
      continue;
    }
    let ownerIndex = activeScopes.length - 1;
    if (isFunctionScopedDeclaration(token) && !isFunctionName(tokens, tokenIndex)) {
      while (ownerIndex >= 0 && !activeScopes[ownerIndex].isFunctionScope) {
        ownerIndex--;
      }
    }
    if (ownerIndex >= 0) {
      shadowedScopes.add(activeScopes[ownerIndex]);
    }
  }
  const shadows = [...shadowedScopes].sort((left, right) =>
    left.startTokenIndex - right.startTokenIndex || right.endTokenIndex - left.endTokenIndex,
  );
  let shadowIndex = 0;
  let shadowEnd = -1;
  for (
    let tokenIndex = decoratedClass.nameToken + 1;
    tokenIndex < decoratedClass.classEndToken;
    tokenIndex++
  ) {
    while (shadowIndex < shadows.length && shadows[shadowIndex].startTokenIndex <= tokenIndex) {
      shadowEnd = Math.max(shadowEnd, shadows[shadowIndex++].endTokenIndex);
    }
    const token = tokens[tokenIndex];
    if (
      tokenIndex < shadowEnd ||
      token.isType ||
      (token.type !== tt.name && token.type !== tt.jsxName) ||
      tokens[tokenIndex - 1]?.type === tt.hash ||
      (token.identifierRole !== IdentifierRole.Access &&
        token.identifierRole !== IdentifierRole.ObjectShorthand) ||
      getIdentifierName(code, token) !== name
    ) {
      continue;
    }
    if (token.type === tt.jsxName) {
      const firstChar = code.charCodeAt(token.start);
      if (firstChar >= 97 && firstChar <= 122 && tokens[tokenIndex + 1]?.type !== tt.dot) {
        continue;
      }
    }
    references.set(tokenIndex, {
      name,
      isShorthand: token.identifierRole === IdentifierRole.ObjectShorthand,
      isJSX: token.type === tt.jsxName,
    });
  }
  return references;
}

function isFunctionName(tokens: Array<Token>, tokenIndex: number): boolean {
  return tokens[tokenIndex - 1]?.type === tt._function ||
    (tokens[tokenIndex - 1]?.type === tt.star && tokens[tokenIndex - 2]?.type === tt._function);
}
