import type {HelperManager} from "../HelperManager";
import type {Options} from "../index";
import type NameManager from "../NameManager";
import {ContextualKeyword} from "../parser/tokenizer/keywords";
import {TokenType as tt} from "../parser/tokenizer/types";
import type TokenProcessor from "../TokenProcessor";
import elideImportEquals from "../util/elideImportEquals";
import getDeclarationInfo, {
  hasDeclarationName,
  type DeclarationInfo,
  EMPTY_DECLARATION_INFO,
} from "../util/getDeclarationInfo";
import {
  type ImportExportSpecifierInfo,
  readImportExportSpecifierInfo,
} from "../util/getImportExportSpecifierInfo";
import {
  hasNonTypeIdentifier,
  type NonTypeIdentifierCache,
} from "../util/getNonTypeIdentifiers";
import isExportFrom from "../util/isExportFrom";
import {removeMaybeImportAttributes} from "../util/removeMaybeImportAttributes";
import shouldElideDefaultExport from "../util/shouldElideDefaultExport";
import Transformer from "./Transformer";

export default class ESMImportTransformer extends Transformer {
  private nonTypeIdentifierCache: NonTypeIdentifierCache = {__proto__: null};
  private declarationInfo: DeclarationInfo | null = null;

  constructor(
    readonly tokens: TokenProcessor,
    readonly nameManager: NameManager,
    readonly helperManager: HelperManager,
    readonly reactHotLoaderTransformer: null,
    readonly isTypeScriptTransformEnabled: boolean,
    readonly isFlowTransformEnabled: boolean,
    readonly keepUnusedImports: boolean,
    readonly options: Options,
  ) {
    super();
  }

  private removeImportAttributes(): void {
    if (!this.options.preserveImportAttributes) {
      removeMaybeImportAttributes(this.tokens);
    }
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
    if (
      tokenType === tt._import &&
      nextTokenType === tt.name &&
      thirdTokenType === tt.eq
    ) {
      return this.processImportEquals();
    }
    if (
      tokenType === tt._import &&
      nextTokenType === tt.name &&
      nextToken.contextualKeyword === ContextualKeyword._type &&
      thirdTokenType === tt.name &&
      tokenList[tokenIndex + 3]?.type === tt.eq
    ) {
      this.tokens.removeInitialToken();
      for (let i = 0; i < 7; i++) {
        this.tokens.removeToken();
      }
      return true;
    }
    if (tokenType === tt._import) {
      return this.processImport();
    }
    if (tokenType === tt._export && nextTokenType === tt._default) {
      return this.processExportDefault();
    }
    if (tokenType === tt._export && nextTokenType === tt.braceL) {
      return this.processNamedExports();
    }
    return false;
  }

  private processImportEquals(): boolean {
    const tokenList = this.tokens.tokens;
    const importName = this.tokens.identifierNameForToken(tokenList[this.tokens.currentIndex() + 1]);
    if (this.shouldAutomaticallyElideImportedName(importName)) {
      elideImportEquals(this.tokens);
    } else {
      this.tokens.replaceToken("const");
    }
    return true;
  }

  private processImport(): boolean {
    const tokenList = this.tokens.tokens;
    if (tokenList[this.tokens.currentIndex() + 1].type === tt.parenL) {
      return false;
    }

    const savedResultCodeLength = this.tokens.currentResultCodeLength();
    const savedTokenIndex = this.tokens.currentIndex();
    const allImportsRemoved = this.removeImportTypeBindings();
    if (allImportsRemoved) {
      this.tokens.restoreToState(savedResultCodeLength, savedTokenIndex);
      while (tokenList[this.tokens.currentIndex()].type !== tt.string) {
        this.tokens.removeToken();
      }
      this.tokens.removeToken();
      this.removeImportAttributes();
      if (tokenList[this.tokens.currentIndex()].type === tt.semi) {
        this.tokens.removeToken();
      }
    } else {
      const currentToken = tokenList[this.tokens.currentIndex()];
      if (
        currentToken.type === tt.name &&
        currentToken.contextualKeyword === ContextualKeyword._from &&
        tokenList[this.tokens.currentIndex() + 1].type === tt.string
      ) {
        this.tokens.copyToken();
        this.tokens.copyToken();
      }
      this.removeImportAttributes();
    }
    return true;
  }

  private removeImportTypeBindings(): boolean {
    this.tokens.copyExpectedToken(tt._import);
    const tokenIndex = this.tokens.currentIndex();
    const tokenList = this.tokens.tokens;
    const token = tokenList[tokenIndex];
    const nextToken = tokenList[tokenIndex + 1];
    if (
      token.type === tt.name &&
      token.contextualKeyword === ContextualKeyword._type &&
      nextToken.type !== tt.comma &&
      !(nextToken.type === tt.name && nextToken.contextualKeyword === ContextualKeyword._from)
    ) {
      return true;
    }

    if (token.type === tt.string) {
      this.tokens.copyToken();
      return false;
    }

    if (
      token.type === tt.name &&
      token.contextualKeyword === ContextualKeyword._module &&
      tokenList[tokenIndex + 2].type === tt.name &&
      tokenList[tokenIndex + 2].contextualKeyword === ContextualKeyword._from
    ) {
      this.tokens.copyToken();
    }

    let foundNonTypeImport = false;
    let foundAnyNamedImport = false;
    let needsComma = false;

    if (token.type === tt.name) {
      if (this.shouldAutomaticallyElideImportedName(this.tokens.identifierNameForToken(token))) {
        this.tokens.removeToken();
        if (tokenList[this.tokens.currentIndex()].type === tt.comma) {
          this.tokens.removeToken();
        }
      } else {
        foundNonTypeImport = true;
        this.tokens.copyToken();
        if (tokenList[this.tokens.currentIndex()].type === tt.comma) {
          needsComma = true;
          this.tokens.removeToken();
        }
      }
    }

    const currentIndex = this.tokens.currentIndex();
    if (tokenList[currentIndex].type === tt.star) {
      if (
        this.shouldAutomaticallyElideImportedName(this.tokens.identifierNameForToken(tokenList[currentIndex + 2]))
      ) {
        this.tokens.removeToken();
        this.tokens.removeToken();
        this.tokens.removeToken();
      } else {
        if (needsComma) {
          this.tokens.appendCode(",");
        }
        foundNonTypeImport = true;
        this.tokens.copyExpectedToken(tt.star);
        this.tokens.copyExpectedToken(tt.name);
        this.tokens.copyExpectedToken(tt.name);
      }
    } else if (tokenList[currentIndex].type === tt.braceL) {
      if (needsComma) {
        this.tokens.appendCode(",");
      }
      this.tokens.copyToken();
      const specifierInfo = makeSpecifierInfo();
      while (tokenList[this.tokens.currentIndex()].type !== tt.braceR) {
        foundAnyNamedImport = true;
        readImportExportSpecifierInfo(this.tokens, specifierInfo);
        const rightName = specifierInfo.rightName;
        if (
          specifierInfo.isType ||
          rightName == null ||
          this.shouldAutomaticallyElideImportedName(rightName)
        ) {
          while (this.tokens.currentIndex() < specifierInfo.endIndex) {
            this.tokens.removeToken();
          }
          if (tokenList[this.tokens.currentIndex()].type === tt.comma) {
            this.tokens.removeToken();
          }
        } else {
          foundNonTypeImport = true;
          while (this.tokens.currentIndex() < specifierInfo.endIndex) {
            this.tokens.copyToken();
          }
          if (tokenList[this.tokens.currentIndex()].type === tt.comma) {
            this.tokens.copyToken();
          }
        }
      }
      this.tokens.copyExpectedToken(tt.braceR);
    }

    if (this.keepUnusedImports) {
      return false;
    }
    if (this.isTypeScriptTransformEnabled) {
      return !foundNonTypeImport;
    } else if (this.isFlowTransformEnabled) {
      return foundAnyNamedImport && !foundNonTypeImport;
    } else {
      return false;
    }
  }

  private shouldAutomaticallyElideImportedName(name: string): boolean {
    return (
      this.isTypeScriptTransformEnabled &&
      !this.keepUnusedImports &&
      !hasNonTypeIdentifier(this.tokens, this.options, this.nonTypeIdentifierCache, name)
    );
  }

  private processExportDefault(): boolean {
    if (
      shouldElideDefaultExport(
        this.isTypeScriptTransformEnabled,
        this.tokens,
        this.getDeclarationInfo(),
      )
    ) {
      this.tokens.removeInitialToken();
      this.tokens.removeToken();
      this.tokens.removeToken();
      return true;
    }

    return false;
  }

  private processNamedExports(): boolean {
    if (!this.isTypeScriptTransformEnabled) {
      return false;
    }
    const tokenList = this.tokens.tokens;
    this.tokens.copyExpectedToken(tt._export);
    this.tokens.copyExpectedToken(tt.braceL);

    const isReExport = isExportFrom(this.tokens);
    let foundNonTypeExport = false;
    const specifierInfo = makeSpecifierInfo();
    while (tokenList[this.tokens.currentIndex()].type !== tt.braceR) {
      readImportExportSpecifierInfo(this.tokens, specifierInfo);
      const leftName = specifierInfo.leftName;
      if (
        specifierInfo.isType ||
        leftName == null ||
        (!isReExport && this.shouldElideExportedName(leftName))
      ) {
        while (this.tokens.currentIndex() < specifierInfo.endIndex) {
          this.tokens.removeToken();
        }
        if (tokenList[this.tokens.currentIndex()].type === tt.comma) {
          this.tokens.removeToken();
        }
      } else {
        foundNonTypeExport = true;
        while (this.tokens.currentIndex() < specifierInfo.endIndex) {
          this.tokens.copyToken();
        }
        if (tokenList[this.tokens.currentIndex()].type === tt.comma) {
          this.tokens.copyToken();
        }
      }
    }
    this.tokens.copyExpectedToken(tt.braceR);

    if (!this.keepUnusedImports && isReExport && !foundNonTypeExport) {
      this.tokens.removeToken();
      this.tokens.removeToken();
      this.removeImportAttributes();
    }

    return true;
  }

  private shouldElideExportedName(name: string): boolean {
    const declarationInfo = this.getDeclarationInfo();
    return (
      this.isTypeScriptTransformEnabled &&
      hasDeclarationName(declarationInfo.typeDeclarations, name) &&
      !hasDeclarationName(declarationInfo.valueDeclarations, name)
    );
  }

  private getDeclarationInfo(): DeclarationInfo {
    if (!this.isTypeScriptTransformEnabled) {
      return EMPTY_DECLARATION_INFO;
    }
    if (this.declarationInfo === null) {
      this.declarationInfo = getDeclarationInfo(this.tokens);
    }
    return this.declarationInfo;
  }
}

function makeSpecifierInfo(): ImportExportSpecifierInfo {
  return {isType: false, leftName: null, rightName: null, endIndex: 0};
}
