import type {DecoratedClass} from "../parser/decorators";
import {IdentifierRole, type Token} from "../parser/tokenizer";
import type {Scope} from "../parser/tokenizer/state";
import {TokenType as tt} from "../parser/tokenizer/types";
import {getIdentifierName} from "./getLiteralName";

export interface DecoratorStaticPrivateReference {
  name: string;
  isDeclaration: boolean;
}

interface PrivateEnvironment {
  contextId: number;
  names: Set<string>;
}

export function getDecoratorStaticPrivateReferences(
  code: string,
  tokens: Array<Token>,
  _scopes: Array<Scope>,
  decoratedClass: DecoratedClass,
): Map<number, DecoratorStaticPrivateReference> {
  const references = new Map<number, DecoratorStaticPrivateReference>();
  const targetNames = new Set<string>();
  for (const element of decoratedClass.elements) {
    if (
      element.isStatic &&
      element.isPrivate &&
      (element.kind === "field" || element.kind === "accessor") &&
      element.keyStartToken !== null &&
      !tokens[element.keyStartToken + 1].isType
    ) {
      targetNames.add(getIdentifierName(code, tokens[element.keyStartToken + 1]));
    }
  }
  if (targetNames.size === 0) {
    return references;
  }

  const environments = new Map<number, PrivateEnvironment>();
  for (
    let tokenIndex = decoratedClass.classToken;
    tokenIndex < decoratedClass.classEndToken;
    tokenIndex++
  ) {
    const token = tokens[tokenIndex];
    if (token.type === tt._class && !token.isType && token.contextId !== null) {
      environments.set(token.contextId, {contextId: token.contextId, names: new Set()});
    }
  }
  for (
    let tokenIndex = decoratedClass.openBraceToken + 1;
    tokenIndex < decoratedClass.closeBraceToken;
    tokenIndex++
  ) {
    const token = tokens[tokenIndex];
    if (
      token.identifierRole === IdentifierRole.ObjectKey &&
      token.contextId !== null &&
      !token.isType &&
      tokens[tokenIndex - 1].type === tt.hash
    ) {
      environments.get(token.contextId)?.names.add(getIdentifierName(code, token));
    }
  }

  const targetContextId = tokens[decoratedClass.classToken].contextId;
  const activeEnvironments: Array<PrivateEnvironment> = [];
  for (
    let tokenIndex = decoratedClass.openBraceToken;
    tokenIndex <= decoratedClass.closeBraceToken;
    tokenIndex++
  ) {
    const token = tokens[tokenIndex];
    const environment = token.contextId === null ? undefined : environments.get(token.contextId);
    if (token.type === tt.braceL && environment) {
      activeEnvironments.push(environment);
    } else if (token.type === tt.braceR && environment) {
      activeEnvironments.pop();
    } else if (!token.isType && tokens[tokenIndex - 1]?.type === tt.hash) {
      const name = getIdentifierName(code, token);
      if (!targetNames.has(name)) {
        continue;
      }
      for (let scopeIndex = activeEnvironments.length - 1; scopeIndex >= 0; scopeIndex--) {
        const owner = activeEnvironments[scopeIndex];
        if (!owner.names.has(name)) {
          continue;
        }
        if (owner.contextId === targetContextId) {
          references.set(tokenIndex, {
            name,
            isDeclaration: token.identifierRole === IdentifierRole.ObjectKey,
          });
        }
        break;
      }
    }
  }
  return references;
}
