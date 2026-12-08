import {IdentifierRole} from "../parser/tokenizer";
import {TokenType as tt} from "../parser/tokenizer/types";
import type TokenProcessor from "../TokenProcessor";

export type DeclarationNameMap = {
  __proto__: null;
  [name: string]: true | null | undefined;
};

export interface DeclarationInfo {
  typeDeclarations: DeclarationNameMap;
  valueDeclarations: DeclarationNameMap;
}

const EMPTY_DECLARATION_NAMES: DeclarationNameMap = {__proto__: null};

export const EMPTY_DECLARATION_INFO: DeclarationInfo = {
  typeDeclarations: EMPTY_DECLARATION_NAMES,
  valueDeclarations: EMPTY_DECLARATION_NAMES,
};

export function hasDeclarationName(map: DeclarationNameMap, name: string): boolean {
  return map[name] === true;
}

export default function getDeclarationInfo(tokens: TokenProcessor): DeclarationInfo {
  let typeDeclarations: DeclarationNameMap | null = null;
  let valueDeclarations: DeclarationNameMap | null = null;
  const tokenList = tokens.tokens;
  for (let i = 0; i < tokenList.length; i++) {
    const token = tokenList[i];
    if (token.type === tt.name) {
      const role = token.identifierRole;
      if (
        role !== IdentifierRole.TopLevelDeclaration &&
        role !== IdentifierRole.ObjectShorthandTopLevelDeclaration &&
        role !== IdentifierRole.ImportDeclaration
      ) {
        continue;
      }
      const name = tokens.identifierNameForToken(token);
      if (token.isType) {
        (typeDeclarations ??= {__proto__: null})[name] = true;
      } else {
        (valueDeclarations ??= {__proto__: null})[name] = true;
      }
    }
  }
  return {
    typeDeclarations: typeDeclarations ?? EMPTY_DECLARATION_INFO.typeDeclarations,
    valueDeclarations: valueDeclarations ?? EMPTY_DECLARATION_INFO.valueDeclarations,
  };
}
