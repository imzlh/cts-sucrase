import type {Token} from "../parser/tokenizer";
import {ContextualKeyword} from "../parser/tokenizer/keywords";
import {TokenType as tt} from "../parser/tokenizer/types";
import type TokenProcessor from "../TokenProcessor";
import isIdentifier from "../util/isIdentifier";
import type RootTransformer from "./RootTransformer";
import Transformer from "./Transformer";

/** Local const for enum members; null when unused or would shadow the IIFE param. */
function enumLocalBinding(enumName: string, variableName: string | null): string | null {
  if (variableName == null || variableName === enumName) return null;
  return variableName;
}

export default class TypeScriptTransformer extends Transformer {
  private simpleEnumCode = "";
  private simpleEnumEndIndex = 0;

  constructor(
    readonly rootTransformer: RootTransformer,
    readonly tokens: TokenProcessor,
    readonly isImportsTransformEnabled: boolean,
  ) {
    super();
  }

  process(): boolean {
    const tokenIndex = this.tokens.currentIndex();
    const tokenList = this.tokens.tokens;
    const token = tokenList[tokenIndex];
    const nextToken = tokenList[tokenIndex + 1];
    const thirdToken = tokenList[tokenIndex + 2];
    const tokenType = token.type;
    const nextTokenType = nextToken?.type;
    const thirdTokenType = thirdToken?.type;

    if (tokenType === tt._export && nextTokenType === tt.eq) {
      this.processExportEquals();
      return true;
    }

    if (
      (tokenType === tt.parenR && this.rootTransformer.processPossibleArrowParamEnd()) ||
      ((tokenType === tt._async ||
        (tokenType === tt.name && token.contextualKeyword === ContextualKeyword._async)) &&
        this.rootTransformer.processPossibleAsyncArrowWithTypeParams()) ||
      (token.isType && this.rootTransformer.processPossibleTypeRange())
    ) {
      return true;
    }
    switch (tokenType) {
      case tt._public:
      case tt._protected:
      case tt._private:
      case tt._abstract:
      case tt._readonly:
      case tt._override:
      case tt.nonNullAssertion:
        this.tokens.removeInitialToken();
        return true;
    }
    if (tokenType === tt._enum || (tokenType === tt._const && nextTokenType === tt._enum)) {
      this.processEnum();
      return true;
    }
    if (
      tokenType === tt._export &&
      (nextTokenType === tt._enum || (nextTokenType === tt._const && thirdTokenType === tt._enum))
    ) {
      this.processEnum(true);
      return true;
    }
    return false;
  }

  processExportEquals(): void {
    this.tokens.replaceToken("module.exports");
    this.tokens.copyExpectedToken(tt.eq);
  }

  processEnum(isExport: boolean = false): void {
    if (this.tryProcessSimpleEnum(isExport)) {
      return;
    }
    this.tokens.removeInitialToken();
    const tokenList = this.tokens.tokens;
    while (true) {
      const tokenType = tokenList[this.tokens.currentIndex()].type;
      if (tokenType !== tt._const && tokenType !== tt._enum) {
        break;
      }
      this.tokens.removeToken();
    }
    const enumName = this.tokens.identifierNameForToken(tokenList[this.tokens.currentIndex()]);
    this.tokens.removeToken();
    if (isExport && !this.isImportsTransformEnabled) {
      this.tokens.appendCode("export ");
    }
    this.tokens.appendCode(`var ${enumName}; (function (${enumName})`);
    this.tokens.copyExpectedToken(tt.braceL);
    this.processEnumBody(enumName);
    this.tokens.copyExpectedToken(tt.braceR);
    if (isExport && this.isImportsTransformEnabled) {
      this.tokens.appendCode(`)(${enumName} || (exports.${enumName} = ${enumName} = {}));`);
    } else {
      this.tokens.appendCode(`)(${enumName} || (${enumName} = {}));`);
    }
  }

  processEnumBody(enumName: string): void {
    let previousValueCode = null;
    const keyInfo = makeEnumKeyInfo();
    const tokenList = this.tokens.tokens;
    while (true) {
      if (tokenList[this.tokens.currentIndex()].type === tt.braceR) {
        break;
      }
      this.extractEnumKeyInfo(tokenList[this.tokens.currentIndex()], keyInfo);
      this.tokens.removeInitialToken();

      const tokenIndex = this.tokens.currentIndex();
      const tokenType = tokenList[tokenIndex].type;
      if (
        tokenType === tt.eq &&
        tokenList[tokenIndex + 1].type === tt.string &&
        (tokenList[tokenIndex + 2].type === tt.comma || tokenList[tokenIndex + 2].type === tt.braceR)
      ) {
        this.processStringLiteralEnumMember(enumName, keyInfo.nameStringCode, keyInfo.variableName);
      } else if (tokenType === tt.eq) {
        this.processExplicitValueEnumMember(enumName, keyInfo.nameStringCode, keyInfo.variableName);
      } else {
        this.processImplicitValueEnumMember(
          enumName,
          keyInfo.nameStringCode,
          keyInfo.variableName,
          previousValueCode,
        );
      }
      if (tokenList[this.tokens.currentIndex()].type === tt.comma) {
        this.tokens.removeToken();
      }

      // Prefer the local const name only when it was actually emitted (not
      // suppressed for shadowing the enum IIFE parameter — QuickJS rejects that).
      if (keyInfo.variableName != null && keyInfo.variableName !== enumName) {
        previousValueCode = keyInfo.variableName;
      } else {
        previousValueCode = `${enumName}[${keyInfo.nameStringCode}]`;
      }
    }
  }

  extractEnumKeyInfo(nameToken: Token, result: EnumKeyInfo): void {
    if (nameToken.type === tt.name) {
      const name = this.tokens.identifierNameForToken(nameToken);
      result.nameStringCode = `"${name}"`;
      result.variableName = isIdentifier(name) ? name : null;
    } else if (nameToken.type === tt.string) {
      const name = this.tokens.stringValueForToken(nameToken);
      result.nameStringCode = this.tokens.code.slice(nameToken.start, nameToken.end);
      result.variableName = isIdentifier(name) ? name : null;
    } else {
      throw new Error("Expected name or string at beginning of enum element.");
    }
  }

  processStringLiteralEnumMember(
    enumName: string,
    nameStringCode: string,
    variableName: string | null,
  ): void {
    // Local const must not shadow the enum IIFE param (QuickJS rejects it).
    const local = enumLocalBinding(enumName, variableName);
    if (local != null) {
      this.tokens.appendCode(`const ${local}`);
      this.tokens.copyToken();
      this.tokens.copyToken();
      this.tokens.appendCode(`; ${enumName}[${nameStringCode}] = ${local};`);
    } else {
      this.tokens.appendCode(`${enumName}[${nameStringCode}]`);
      this.tokens.copyToken();
      this.tokens.copyToken();
      this.tokens.appendCode(";");
    }
  }

  processExplicitValueEnumMember(
    enumName: string,
    nameStringCode: string,
    variableName: string | null,
  ): void {
    const rhsEndIndex = this.tokens.tokens[this.tokens.currentIndex()].rhsEndIndex!;
    if (rhsEndIndex == null) {
      throw new Error("Expected rhsEndIndex on enum assign.");
    }

    const local = enumLocalBinding(enumName, variableName);
    if (local != null) {
      this.tokens.appendCode(`const ${local}`);
      this.tokens.copyToken();
      while (this.tokens.currentIndex() < rhsEndIndex) {
        this.rootTransformer.processToken();
      }
      this.tokens.appendCode(
        `; ${enumName}[${enumName}[${nameStringCode}] = ${local}] = ${nameStringCode};`,
      );
    } else {
      this.tokens.appendCode(`${enumName}[${enumName}[${nameStringCode}]`);
      this.tokens.copyToken();
      while (this.tokens.currentIndex() < rhsEndIndex) {
        this.rootTransformer.processToken();
      }
      this.tokens.appendCode(`] = ${nameStringCode};`);
    }
  }

  processImplicitValueEnumMember(
    enumName: string,
    nameStringCode: string,
    variableName: string | null,
    previousValueCode: string | null,
  ): void {
    let valueCode = previousValueCode != null ? `${previousValueCode} + 1` : "0";
    const local = enumLocalBinding(enumName, variableName);
    if (local != null) {
      this.tokens.appendCode(`const ${local} = ${valueCode}; `);
      valueCode = local;
    }
    this.tokens.appendCode(
      `${enumName}[${enumName}[${nameStringCode}] = ${valueCode}] = ${nameStringCode};`,
    );
  }

  private tryProcessSimpleEnum(isExport: boolean): boolean {
    if (isExport) {
      return false;
    }
    const tokenList = this.tokens.tokens;
    let enumTokenIndex = this.tokens.currentIndex();
    if (tokenList[enumTokenIndex].type === tt._const) {
      enumTokenIndex++;
    }
    if (tokenList[enumTokenIndex].type !== tt._enum) {
      return false;
    }
    const nameIndex = enumTokenIndex + 1;
    const braceIndex = nameIndex + 1;
    if (tokenList[nameIndex].type !== tt.name ||
        tokenList[braceIndex].type !== tt.braceL) {
      return false;
    }
    const enumName = this.tokens.identifierNameForToken(tokenList[nameIndex]);
    if (!this.readSimpleEnumEntries(braceIndex + 1, enumName)) {
      return false;
    }
    this.tokens.replaceToken(`var ${enumName} = ${enumName} || {};`);
    while (this.tokens.currentIndex() < this.simpleEnumEndIndex) {
      this.tokens.removeToken();
    }
    if (this.simpleEnumCode) {
      this.tokens.appendCode(` ${this.simpleEnumCode}`);
    }
    return true;
  }

  private readSimpleEnumEntries(startIndex: number, enumName: string): boolean {
    let code = "";
    let index = startIndex;
    let nextNumericValue: number | null = 0;
    const tokens = this.tokens.tokens;
    let value: SimpleEnumValueResult | null = null;
    while (true) {
      const token = tokens[index];
      if (!token) {
        return false;
      }
      if (token.type === tt.braceR) {
        this.simpleEnumCode = code;
        this.simpleEnumEndIndex = index + 1;
        return true;
      }
      if (token.type === tt.comma) {
        index++;
        continue;
      }
      let nameStringCode: string;
      if (token.type === tt.name) {
        nameStringCode = `"${this.tokens.identifierNameForToken(token)}"`;
      } else if (token.type === tt.string) {
        nameStringCode = this.tokens.rawCodeForToken(token);
      } else {
        return false;
      }
      index++;

      let valueCode: string;
      let numericValue: number | null;
      if (tokens[index].type === tt.eq) {
        const rhsEndIndex = tokens[index].rhsEndIndex;
        if (rhsEndIndex == null) {
          return false;
        }
        value ??= makeSimpleEnumValueResult();
        if (!this.readSimpleEnumValue(index + 1, rhsEndIndex, value)) {
          return false;
        }
        valueCode = value.code;
        numericValue = value.numericValue;
        index = rhsEndIndex;
      } else {
        if (nextNumericValue == null) {
          return false;
        }
        valueCode = String(nextNumericValue);
        numericValue = nextNumericValue;
      }

      if (code) {
        code += " ";
      }
      code += `${enumName}[${nameStringCode}] = ${valueCode};`;
      if (numericValue == null) {
        nextNumericValue = null;
      } else {
        code += ` ${enumName}[${valueCode}] = ${nameStringCode};`;
        nextNumericValue = numericValue + 1;
      }
    }
  }

  private readSimpleEnumValue(
    startIndex: number,
    endIndex: number,
    result: SimpleEnumValueResult,
  ): boolean {
    const tokens = this.tokens.tokens;
    if (endIndex === startIndex + 1) {
      const token = tokens[startIndex];
      if (token.type === tt.string) {
        result.code = this.tokens.rawCodeForToken(token);
        result.numericValue = null;
        return true;
      }
      if (token.type === tt.num) {
        const code = this.tokens.rawCodeForToken(token);
        const numericValue = this.parseSimpleEnumNumber(code);
        if (Number.isFinite(numericValue)) {
          result.code = code;
          result.numericValue = numericValue;
          return true;
        }
      }
    }
    if (endIndex === startIndex + 2 &&
        tokens[startIndex].type === tt.minus &&
        tokens[startIndex + 1].type === tt.num) {
      const code = `-${this.tokens.rawCodeForToken(tokens[startIndex + 1])}`;
      const numericValue = this.parseSimpleEnumNumber(code);
      if (Number.isFinite(numericValue)) {
        result.code = code;
        result.numericValue = numericValue;
        return true;
      }
    }
    return false;
  }

  private parseSimpleEnumNumber(code: string): number {
    const underscoreIndex = code.indexOf("_");
    if (underscoreIndex === -1) {
      return Number(code);
    }
    let cleaned = code.slice(0, underscoreIndex);
    for (let i = underscoreIndex + 1; i < code.length; i++) {
      const charCode = code.charCodeAt(i);
      if (charCode !== 95) {
        cleaned += code[i];
      }
    }
    return Number(cleaned);
  }
}

interface EnumKeyInfo {
  nameStringCode: string;
  variableName: string | null;
}

function makeEnumKeyInfo(): EnumKeyInfo {
  return {nameStringCode: "", variableName: null};
}

interface SimpleEnumValueResult {
  code: string;
  numericValue: number | null;
}

function makeSimpleEnumValueResult(): SimpleEnumValueResult {
  return {code: "", numericValue: null};
}
