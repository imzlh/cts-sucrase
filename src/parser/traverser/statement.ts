/* eslint max-len: 0 */

import {getIdentifierName, getStringValue} from "../../util/getLiteralName";
import {
  createDecoratorRecord,
  type DecoratedClass,
  type DecoratedElement,
  type DecoratedElementKind,
  type DecoratorRecord,
} from "../decorators";
import type {ExpressionOwner} from "../expressionOwners";
import {File} from "../index";
import {
  flowAfterParseClassSuper,
  flowAfterParseVarHead,
  flowParseExportDeclaration,
  flowParseExportStar,
  flowParseIdentifierStatement,
  flowParseImportSpecifier,
  flowParseTypeAnnotation,
  flowParseTypeParameterDeclaration,
  flowShouldDisallowExportDefaultSpecifier,
  flowShouldParseExportDeclaration,
  flowShouldParseExportStar,
  flowStartParseFunctionParams,
  flowStartParseImportSpecifiers,
  flowTryParseExportDefaultExpression,
  flowTryParseStatement,
} from "../plugins/flow";
import {
  tsAfterParseClassSuper,
  tsAfterParseVarHead,
  tsIsDeclarationStart,
  tsParseExportDeclaration,
  tsParseExportSpecifier,
  tsParseIdentifierStatement,
  tsParseImportEqualsDeclaration,
  tsParseImportSpecifier,
  tsParseMaybeDecoratorArguments,
  TS_CLASS_MEMBER_MODIFIER_MASK,
  tsParseModifiers,
  tsStartParseFunctionParams,
  tsTryParseClassMemberWithIsStatic,
  tsTryParseExport,
  tsTryParseExportDefaultExpression,
  tsTryParseStatementContent,
  tsTryParseTypeAnnotation,
  tsTryParseTypeParameters,
} from "../plugins/typescript";
import {
  eat,
  eatTypeToken,
  IdentifierRole,
  lookaheadType,
  lookaheadTypeAndKeyword,
  match,
  next,
  nextTokenStart,
  nextTokenStartSince,
  popTypeContext,
  pushTypeContext,
} from "../tokenizer";
import {ContextualKeyword} from "../tokenizer/keywords";
import {appendScope} from "../tokenizer/state";
import {type TokenType, TokenType as tt} from "../tokenizer/types";
import {charCodes} from "../util/charcodes";
import {
  getNextContextId,
  input,
  isFlowEnabled,
  isTypeScriptEnabled,
  restoreParserState,
  state,
  withAwaitYieldContext,
  withFunctionContext,
  withFunctionParametersContext,
} from "./base";
import {recordDecoratorClassName} from "./decoratorName";
import {
  parseCallExpressionArguments,
  parseExprAtom,
  parseExpression,
  parseExprSubscripts,
  parseFunctionBodyAndFinish,
  parseIdentifier,
  parseMaybeAssign,
  parseMethod,
  parseObj,
  parseParenExpression,
  parsePropertyName,
  parseTemplate,
} from "./expression";
import {
  parseBindingAtom,
  parseBindingIdentifier,
  parseBindingList,
  parseImportedIdentifier,
} from "./lval";
import {
  canInsertSemicolon,
  eatContextual,
  expect,
  expectContextual,
  hasFollowingLineBreak,
  hasPrecedingLineBreak,
  isContextual,
  isLineTerminator,
  isLookaheadContextual,
  semicolon,
  unexpected,
} from "./util";

export function parseTopLevel(): File {
  parseBlockBody(tt.eof);
  appendScope(state.scopes, 0, state.tokens.length, true);
  if (state.scopeDepth !== 0) {
    throw new Error(`Invalid scope depth at end of file: ${state.scopeDepth}`);
  }
  const invalidAwaitYieldDecorator = state.awaitYieldDecoratorCandidates[0];
  if (invalidAwaitYieldDecorator) {
    unexpected("Expression expected", state.tokens[invalidAwaitYieldDecorator.tokenIndex].start);
  }
  return new File(
    state.tokens,
    state.scopes,
    state.decoratedClasses.slice().sort((left, right) => left.classToken - right.classToken),
    state.classes.slice().sort((left, right) => left.classToken - right.classToken),
    state.expressionOwners,
  );
}

// Parse a single statement.
//
// If expecting a statement and finding a slash operator, parse a
// regular expression literal. This is to handle cases like
// `if (foo) /blah/.exec(foo)`, where looking at the previous token
// does not help.

export function parseStatement(
  declaration: boolean,
  isExported: boolean = false,
  isDefaultExport: boolean = false,
  decorators: Array<DecoratorRecord> = [],
  exportToken: number | null = null,
  statementStartToken: number | null = null,
): void {
  if (match(tt.at)) {
    decorators = decorators.concat(parseDecorators());
  }
  if (
    decorators.length > 0 &&
    state.type !== tt._class &&
    state.type !== tt._export &&
    !isDecoratedAbstractClassStart() &&
    !isDecoratedDeclareClassStart()
  ) {
    unexpected();
    return;
  }
  if (isFlowEnabled) {
    if (flowTryParseStatement()) {
      return;
    }
  }
  parseStatementContent(
    declaration,
    decorators,
    isExported,
    isDefaultExport,
    statementStartToken ?? exportToken ?? decorators[0]?.startToken ?? null,
    exportToken,
  );
}

function isDecoratedAbstractClassStart(): boolean {
  return isTypeScriptEnabled && match(tt.name) &&
    state.contextualKeyword === ContextualKeyword._abstract && lookaheadType() === tt._class;
}

function parseStatementContent(
  declaration: boolean,
  decorators: Array<DecoratorRecord> = [],
  isExported: boolean = false,
  isDefaultExport: boolean = false,
  statementStartToken: number | null = null,
  exportToken: number | null = null,
): void {
  if (decorators.length > 0 && isDecoratedAbstractClassStart()) {
    state.type = tt._abstract;
    next();
    parseClass(true, false, decorators, isExported, isDefaultExport, statementStartToken, exportToken);
    return;
  }
  if (decorators.length > 0 && isDecoratedDeclareClassStart()) {
    const classModifierStartToken = state.tokens.length;
    state.type = tt._declare;
    next();
    if (isDecoratedAbstractClassStart()) {
      state.type = tt._abstract;
      next();
    }
    if (!match(tt._class)) {
      unexpected();
      return;
    }
    parseClass(
      true,
      false,
      decorators,
      isExported,
      isDefaultExport,
      statementStartToken,
      exportToken,
      null,
      classModifierStartToken,
    );
    return;
  }
  if (isTypeScriptEnabled) {
    if (tsTryParseStatementContent()) {
      return;
    }
  }

  const starttype = state.type;

  // Most types of statements are recognized by the keyword they
  // start with. Many are trivial to parse, some require a bit of
  // complexity.

  switch (starttype) {
    case tt._break:
    case tt._continue:
      parseBreakContinueStatement();
      return;
    case tt._debugger:
      parseDebuggerStatement();
      return;
    case tt._do:
      parseDoStatement();
      return;
    case tt._for:
      parseForStatement();
      return;
    case tt._function:
      if (lookaheadType() === tt.dot) break;
      if (!declaration) unexpected();
      parseFunctionStatement();
      return;

    case tt._class:
      if (!declaration) unexpected();
      parseClass(true, false, decorators, isExported, isDefaultExport, statementStartToken, exportToken);
      return;

    case tt._if:
      parseIfStatement();
      return;
    case tt._return:
      parseReturnStatement();
      return;
    case tt._switch:
      parseSwitchStatement();
      return;
    case tt._throw:
      parseThrowStatement();
      return;
    case tt._try:
      parseTryStatement();
      return;

    case tt._let:
    case tt._const:
      if (!declaration) unexpected(); // NOTE: falls through to _var

    case tt._var:
      parseVarStatement(starttype !== tt._var, !declaration);
      return;

    case tt._while:
      parseWhileStatement();
      return;
    case tt.braceL:
      parseBlock();
      return;
    case tt.semi:
      parseEmptyStatement();
      return;
    case tt._export:
    case tt._import: {
      const nextType = lookaheadType();
      if (nextType === tt.parenL || nextType === tt.dot) {
        break;
      }
      next();
      if (starttype === tt._import) {
        parseImport();
      } else {
        parseExport(decorators, state.tokens.length - 1, statementStartToken);
      }
      return;
    }
    case tt.name:
      if (state.contextualKeyword === ContextualKeyword._async) {
        const functionStart = state.start;
        // peek ahead and see if next token is a function
        const savedPotentialArrowAt = state.potentialArrowAt;
        const savedNoAnonFunctionType = state.noAnonFunctionType;
        const savedInDisallowConditionalTypesContext = state.inDisallowConditionalTypesContext;
        const savedTokensLength = state.tokens.length;
        const savedScopesLength = state.scopes.length;
        const savedDecoratedClassesLength = state.decoratedClasses.length;
        const savedClassesLength = state.classes.length;
        const savedExpressionOwnersLength = state.expressionOwners.length;
        const savedAwaitYieldDecoratorCandidatesLength = state.awaitYieldDecoratorCandidates.length;
        const savedModuleSyntaxTokensLength = state.moduleSyntaxTokens.length;
        const savedPos = state.pos;
        const savedType = state.type;
        const savedContextualKeyword = state.contextualKeyword;
        const savedStart = state.start;
        const savedEnd = state.end;
        const savedIsType = state.isType;
        const savedScopeDepth = state.scopeDepth;
        const savedError = state.error;
        next();
        if (match(tt._function) && !canInsertSemicolon()) {
          expect(tt._function);
          parseFunction(functionStart, true, false, true);
          return;
        } else {
          restoreParserState(
            savedPotentialArrowAt,
            savedNoAnonFunctionType,
            savedInDisallowConditionalTypesContext,
            savedTokensLength,
            savedScopesLength,
            savedDecoratedClassesLength,
            savedClassesLength,
            savedExpressionOwnersLength,
            savedAwaitYieldDecoratorCandidatesLength,
            savedModuleSyntaxTokensLength,
            savedPos,
            savedType,
            savedContextualKeyword,
            savedStart,
            savedEnd,
            savedIsType,
            savedScopeDepth,
            savedError,
          );
        }
      } else if (
        state.contextualKeyword === ContextualKeyword._using &&
        !hasFollowingLineBreak() &&
        // Statements like `using[0]` and `using in foo` aren't actual using
        // declarations.
        lookaheadType() === tt.name
      ) {
        parseVarStatement(true, !declaration);
        return;
      } else if (startsAwaitUsing()) {
        expectContextual(ContextualKeyword._await);
        parseVarStatement(true, !declaration);
        return;
      }
    default:
      // Do nothing.
      break;
  }

  // If the statement does not start with a statement keyword or a
  // brace, it's an ExpressionStatement or LabeledStatement. We
  // simply start parsing an expression, and afterwards, if the
  // next token is a colon and the expression was a simple
  // Identifier node, we switch to interpreting it as a label.
  const initialTokensLength = state.tokens.length;
  parseExpression();
  const expressionEndToken = state.tokens.length;
  let simpleName = null;
  if (state.tokens.length === initialTokensLength + 1) {
    const token = state.tokens[state.tokens.length - 1];
    if (token.type === tt.name) {
      simpleName = token.contextualKeyword;
    }
  }
  if (simpleName == null) {
    semicolon();
    state.expressionOwners.push({
      kind: "expression-statement", startToken: initialTokensLength, endToken: expressionEndToken,
      statementStartToken: initialTokensLength, statementEndToken: state.tokens.length,
      isSingleStatementBody: !declaration,
    });
    return;
  }
  if (eat(tt.colon)) {
    parseLabeledStatement();
  } else {
    // This was an identifier, so we might want to handle flow/typescript-specific cases.
    parseIdentifierStatement(simpleName);
  }
}

function isDecoratedDeclareClassStart(): boolean {
  if (!isTypeScriptEnabled || !isContextual(ContextualKeyword._declare)) {
    return false;
  }
  const nextToken = lookaheadTypeAndKeyword();
  return nextToken.type === tt._class ||
    (nextToken.type === tt.name && nextToken.contextualKeyword === ContextualKeyword._abstract);
}

/**
 * Determine if we're positioned at an `await using` declaration.
 *
 * Note that this can happen either in place of a regular variable declaration
 * or in a loop body, and in both places, there are similar-looking cases where
 * we need to return false.
 *
 * Examples returning true:
 * await using foo = bar();
 * for (await using a of b) {}
 *
 * Examples returning false:
 * await using
 * await using + 1
 * await using instanceof T
 * for (await using;;) {}
 *
 * For now, we early return if we don't see `await`, then do a simple
 * backtracking-based lookahead for the `using` and identifier tokens. In the
 * future, this could be optimized with a character-based approach.
 */
function startsAwaitUsing(): boolean {
  if (!isContextual(ContextualKeyword._await)) {
    return false;
  }
  const savedPotentialArrowAt = state.potentialArrowAt;
  const savedNoAnonFunctionType = state.noAnonFunctionType;
  const savedInDisallowConditionalTypesContext = state.inDisallowConditionalTypesContext;
  const savedTokensLength = state.tokens.length;
  const savedScopesLength = state.scopes.length;
  const savedDecoratedClassesLength = state.decoratedClasses.length;
  const savedClassesLength = state.classes.length;
  const savedExpressionOwnersLength = state.expressionOwners.length;
  const savedAwaitYieldDecoratorCandidatesLength = state.awaitYieldDecoratorCandidates.length;
  const savedModuleSyntaxTokensLength = state.moduleSyntaxTokens.length;
  const savedPos = state.pos;
  const savedType = state.type;
  const savedContextualKeyword = state.contextualKeyword;
  const savedStart = state.start;
  const savedEnd = state.end;
  const savedIsType = state.isType;
  const savedScopeDepth = state.scopeDepth;
  const savedError = state.error;
  // await
  next();
  if (!isContextual(ContextualKeyword._using) || hasPrecedingLineBreak()) {
    restoreParserState(
      savedPotentialArrowAt,
      savedNoAnonFunctionType,
      savedInDisallowConditionalTypesContext,
      savedTokensLength,
      savedScopesLength,
      savedDecoratedClassesLength,
      savedClassesLength,
      savedExpressionOwnersLength,
      savedAwaitYieldDecoratorCandidatesLength,
      savedModuleSyntaxTokensLength,
      savedPos,
      savedType,
      savedContextualKeyword,
      savedStart,
      savedEnd,
      savedIsType,
      savedScopeDepth,
      savedError,
    );
    return false;
  }
  // using
  next();
  if (!match(tt.name) || hasPrecedingLineBreak()) {
    restoreParserState(
      savedPotentialArrowAt,
      savedNoAnonFunctionType,
      savedInDisallowConditionalTypesContext,
      savedTokensLength,
      savedScopesLength,
      savedDecoratedClassesLength,
      savedClassesLength,
      savedExpressionOwnersLength,
      savedAwaitYieldDecoratorCandidatesLength,
      savedModuleSyntaxTokensLength,
      savedPos,
      savedType,
      savedContextualKeyword,
      savedStart,
      savedEnd,
      savedIsType,
      savedScopeDepth,
      savedError,
    );
    return false;
  }
  restoreParserState(
    savedPotentialArrowAt,
    savedNoAnonFunctionType,
    savedInDisallowConditionalTypesContext,
    savedTokensLength,
    savedScopesLength,
    savedDecoratedClassesLength,
    savedClassesLength,
    savedExpressionOwnersLength,
    savedAwaitYieldDecoratorCandidatesLength,
    savedModuleSyntaxTokensLength,
    savedPos,
    savedType,
    savedContextualKeyword,
    savedStart,
    savedEnd,
    savedIsType,
    savedScopeDepth,
    savedError,
  );
  return true;
}

export function parseDecorators(): Array<DecoratorRecord> {
  const decorators: Array<DecoratorRecord> = [];
  while (match(tt.at)) {
    const startToken = state.tokens.length;
    parseDecorator();
    const endToken = state.tokens.length;
    decorators.push(createDecoratorRecord(
      startToken,
      endToken,
      startToken + 1,
      endToken,
      state.tokens,
    ));
  }
  return decorators;
}

function parseDecorator(): void {
  next();
  const startTokenIndex = state.tokens.length;
  const isAwaitAtom = isContextual(ContextualKeyword._await);
  const isYieldAtom = match(tt._yield);
  if ((isAwaitAtom && state.awaitContext) || (isYieldAtom && state.yieldContext)) {
    state.awaitYieldDecoratorCandidates.push({
      tokenIndex: startTokenIndex,
      isAwait: isAwaitAtom,
      awaitContext: state.awaitContext,
      yieldContext: state.yieldContext,
      functionDepth: state.functionDepth,
    });
  }
  const isAwaitOrYieldAtom = isAwaitAtom || isYieldAtom;
  const isSuperAtom = match(tt._super);
  if (isAwaitOrYieldAtom) {
    // Decorator expressions use IdentifierName atoms here. In particular, `@await` and
    // `@yield` are valid decorator names even though the ordinary expression parser treats
    // them as unary expressions in their respective contexts.
    parseIdentifier();
  } else {
    parseExprAtom();
  }
  let superSuffix = false;
  while (!state.error) {
    if (isTypeScriptEnabled && !hasPrecedingLineBreak() && eat(tt.bang)) {
      state.tokens[state.tokens.length - 1].type = tt.nonNullAssertion;
      continue;
    }
    if (eat(tt.dot)) {
      state.tokens[state.tokens.length - 1].subscriptStartIndex = startTokenIndex;
      parseIdentifier();
      superSuffix = true;
      continue;
    }
    if (eat(tt.questionDot)) {
      if (isSuperAtom && !superSuffix) {
        unexpected("'super' must be followed by an argument list or member access.");
        break;
      }
      state.tokens[startTokenIndex].isOptionalChainStart = true;
      state.tokens[state.tokens.length - 1].subscriptStartIndex = startTokenIndex;
      if (eat(tt.bracketL)) {
        parseExpression();
        expect(tt.bracketR);
      } else if (eat(tt.parenL)) {
        const callContextId = getNextContextId();
        state.tokens[state.tokens.length - 1].contextId = callContextId;
        parseCallExpressionArguments();
        state.tokens[state.tokens.length - 1].contextId = callContextId;
      } else if (isTypeScriptEnabled && (match(tt.lessThan) || match(tt.bitShiftL))) {
        parseMaybeDecoratorArguments(startTokenIndex);
      } else {
        parseIdentifier();
      }
      continue;
    }
    if (match(tt.parenL) || (isTypeScriptEnabled && (match(tt.lessThan) || match(tt.bitShiftL)))) {
      parseMaybeDecoratorArguments(startTokenIndex);
      superSuffix = true;
      continue;
    }
    if (match(tt.backQuote)) {
      if (isSuperAtom) {
        unexpected("'super' must be followed by an argument list or member access.");
        break;
      }
      if (state.tokens[startTokenIndex].isOptionalChainStart) {
        unexpected("Invalid tagged template on optional chain");
        break;
      }
      parseTemplate();
      continue;
    }
    break;
  }
  if (isSuperAtom && !superSuffix) {
    unexpected("'super' must be followed by an argument list or member access.");
  }
  if (state.tokens.length > startTokenIndex && state.tokens[startTokenIndex].isOptionalChainStart) {
    state.tokens[state.tokens.length - 1].isOptionalChainEnd = true;
  }
}

function parseMaybeDecoratorArguments(startTokenIndex: number): void {
  if (isTypeScriptEnabled) {
    tsParseMaybeDecoratorArguments(startTokenIndex);
  } else {
    baseParseMaybeDecoratorArguments(startTokenIndex);
  }
}

export function baseParseMaybeDecoratorArguments(startTokenIndex: number): void {
  if (eat(tt.parenL)) {
    state.tokens[state.tokens.length - 1].subscriptStartIndex = startTokenIndex;
    const callContextId = getNextContextId();
    state.tokens[state.tokens.length - 1].contextId = callContextId;
    parseCallExpressionArguments();
    state.tokens[state.tokens.length - 1].contextId = callContextId;
  }
}

function parseBreakContinueStatement(): void {
  next();
  if (!isLineTerminator()) {
    parseIdentifier();
    semicolon();
  }
}

function parseDebuggerStatement(): void {
  next();
  semicolon();
}

function parseDoStatement(): void {
  const statementStartToken = state.tokens.length;
  next();
  const bodyStartToken = state.tokens.length;
  parseStatement(false);
  const bodyEndToken = state.tokens.length;
  expect(tt._while);
  const startToken = state.tokens.length + 1;
  parseParenExpression();
  const endToken = state.tokens.length - 1;
  eat(tt.semi);
  state.expressionOwners.push({
    kind: "do-test", startToken, endToken, statementStartToken, statementEndToken: state.tokens.length,
    bodyStartToken, bodyEndToken,
  });
}

function parseForStatement(): void {
  state.scopeDepth++;
  const startTokenIndex = state.tokens.length;
  parseAmbiguousForStatement();
  const endTokenIndex = state.tokens.length;
  appendScope(state.scopes, startTokenIndex, endTokenIndex, false);
  state.scopeDepth--;
}

/**
 * Determine if this token is a `using` declaration (explicit resource
 * management) as part of a loop.
 * https://github.com/tc39/proposal-explicit-resource-management
 */
function isUsingInLoop(): boolean {
  if (!isContextual(ContextualKeyword._using)) {
    return false;
  }
  // This must be `for (using of`, where `using` is the name of the loop
  // variable.
  if (isLookaheadContextual(ContextualKeyword._of)) {
    return false;
  }
  return true;
}

// Disambiguating between a `for` and a `for`/`in` or `for`/`of`
// loop is non-trivial. Basically, we have to parse the init `var`
// statement or expression, disallowing the `in` operator (see
// the second parameter to `parseExpression`), and then check
// whether the next token is `in` or `of`. When there is no init
// part (semicolon immediately after the opening parenthesis), it
// is a regular `for` loop.
function parseAmbiguousForStatement(): void {
  const statementStartToken = state.tokens.length;
  next();

  let forAwait = false;
  if (isContextual(ContextualKeyword._await)) {
    forAwait = true;
    next();
  }
  expect(tt.parenL);

  if (match(tt.semi)) {
    if (forAwait) {
      unexpected();
    }
    parseFor([], statementStartToken);
    return;
  }

  const isAwaitUsing = startsAwaitUsing();
  if (isAwaitUsing || match(tt._var) || match(tt._let) || match(tt._const) || isUsingInLoop()) {
    if (isAwaitUsing) {
      expectContextual(ContextualKeyword._await);
    }
    const declarationToken = state.tokens.length;
    const isBlockScope = state.type !== tt._var;
    next();
    const initializers = parseVar(true, isBlockScope);
    for (const owner of initializers) {
      owner.kind = "for-init";
      owner.declarationToken = declarationToken;
    }
    if (match(tt._in) || isContextual(ContextualKeyword._of)) {
      parseForIn(forAwait, initializers, statementStartToken);
      return;
    }
    parseFor(initializers, statementStartToken);
    return;
  }

  const startToken = state.tokens.length;
  parseExpression(true);
  const initializer: ExpressionOwner = {
    kind: "for-init", startToken, endToken: state.tokens.length,
    statementStartToken, statementEndToken: state.tokens.length,
  };
  if (match(tt._in) || isContextual(ContextualKeyword._of)) {
    parseForIn(forAwait, [initializer], statementStartToken);
    return;
  }
  if (forAwait) {
    unexpected();
  }
  parseFor([initializer], statementStartToken);
}

function parseFunctionStatement(): void {
  const functionStart = state.start;
  next();
  parseFunction(functionStart, true);
}

function parseIfStatement(): void {
  const statementStartToken = state.tokens.length;
  next();
  const startToken = state.tokens.length + 1;
  parseParenExpression();
  const endToken = state.tokens.length - 1;
  const bodyStartToken = state.tokens.length;
  parseStatement(false);
  if (eat(tt._else)) {
    parseStatement(false);
  }
  state.expressionOwners.push({
    kind: "if-test", startToken, endToken, statementStartToken, statementEndToken: state.tokens.length,
    bodyStartToken, bodyEndToken: state.tokens.length,
  });
}

function parseReturnStatement(): void {
  const statementStartToken = state.tokens.length;
  next();

  // In `return` (and `break`/`continue`), the keywords with
  // optional arguments, we eagerly look for a semicolon or the
  // possibility to insert one.

  if (!isLineTerminator()) {
    const startToken = state.tokens.length;
    parseExpression();
    const endToken = state.tokens.length;
    semicolon();
    state.expressionOwners.push({
      kind: "return", startToken, endToken, statementStartToken, statementEndToken: state.tokens.length,
    });
  }
}

function parseSwitchStatement(): void {
  const statementStartToken = state.tokens.length;
  next();
  const startToken = state.tokens.length + 1;
  parseParenExpression();
  const endToken = state.tokens.length - 1;
  state.scopeDepth++;
  const startTokenIndex = state.tokens.length;
  expect(tt.braceL);

  // Don't bother validation; just go through any sequence of cases, defaults, and statements.
  while (!match(tt.braceR) && !state.error) {
    if (match(tt._case) || match(tt._default)) {
      const isCase = match(tt._case);
      next();
      if (isCase) {
        const caseStartToken = state.tokens.length;
        parseExpression();
        state.expressionOwners.push({
          kind: "switch-case", startToken: caseStartToken, endToken: state.tokens.length,
          statementStartToken: caseStartToken - 1, statementEndToken: state.tokens.length + 1,
        });
      }
      expect(tt.colon);
    } else {
      parseStatement(true);
    }
  }
  next(); // Closing brace
  const endTokenIndex = state.tokens.length;
  appendScope(state.scopes, startTokenIndex, endTokenIndex, false);
  state.scopeDepth--;
  state.expressionOwners.push({
    kind: "switch-discriminant", startToken, endToken, statementStartToken,
    statementEndToken: state.tokens.length, bodyStartToken: startTokenIndex, bodyEndToken: state.tokens.length,
  });
}

function parseThrowStatement(): void {
  const statementStartToken = state.tokens.length;
  next();
  const startToken = state.tokens.length;
  parseExpression();
  const endToken = state.tokens.length;
  semicolon();
  state.expressionOwners.push({
    kind: "throw", startToken, endToken, statementStartToken, statementEndToken: state.tokens.length,
  });
}

function parseCatchClauseParam(): void {
  parseBindingAtom(true /* isBlockScope */);

  if (isTypeScriptEnabled) {
    tsTryParseTypeAnnotation();
  }
}

function parseTryStatement(): void {
  next();

  parseBlock();

  if (match(tt._catch)) {
    next();
    let catchBindingStartTokenIndex = null;
    if (match(tt.parenL)) {
      state.scopeDepth++;
      catchBindingStartTokenIndex = state.tokens.length;
      expect(tt.parenL);
      parseCatchClauseParam();
      expect(tt.parenR);
    }
    parseBlock();
    if (catchBindingStartTokenIndex != null) {
      // We need a special scope for the catch binding which includes the binding itself and the
      // catch block.
      const endTokenIndex = state.tokens.length;
      appendScope(state.scopes, catchBindingStartTokenIndex, endTokenIndex, false);
      state.scopeDepth--;
    }
  }
  if (eat(tt._finally)) {
    parseBlock();
  }
}

export function parseVarStatement(isBlockScope: boolean, isSingleStatementBody = false): void {
  const statementStartToken = state.tokens.length;
  next();
  const initializers = parseVar(false, isBlockScope);
  semicolon();
  for (const owner of initializers) {
    owner.statementStartToken = statementStartToken;
    owner.statementEndToken = state.tokens.length;
    owner.declarationToken = statementStartToken;
    owner.isSingleStatementBody = isSingleStatementBody;
    state.expressionOwners.push(owner);
  }
}

function parseWhileStatement(): void {
  const statementStartToken = state.tokens.length;
  next();
  const startToken = state.tokens.length + 1;
  parseParenExpression();
  const endToken = state.tokens.length - 1;
  const bodyStartToken = state.tokens.length;
  parseStatement(false);
  state.expressionOwners.push({
    kind: "while-test", startToken, endToken, statementStartToken, statementEndToken: state.tokens.length,
    bodyStartToken, bodyEndToken: state.tokens.length,
  });
}

function parseEmptyStatement(): void {
  next();
}

function parseLabeledStatement(): void {
  parseStatement(true);
}

/**
 * Parse a statement starting with an identifier of the given name. Subclasses match on the name
 * to handle statements like "declare".
 */
function parseIdentifierStatement(contextualKeyword: ContextualKeyword): void {
  if (isTypeScriptEnabled) {
    tsParseIdentifierStatement(contextualKeyword);
  } else if (isFlowEnabled) {
    flowParseIdentifierStatement(contextualKeyword);
  } else {
    semicolon();
  }
}

// Parse a semicolon-enclosed block of statements.
export function parseBlock(isFunctionScope: boolean = false, contextId: number = 0): void {
  const startTokenIndex = state.tokens.length;
  state.scopeDepth++;
  expect(tt.braceL);
  if (contextId) {
    state.tokens[state.tokens.length - 1].contextId = contextId;
  }
  parseBlockBody(tt.braceR);
  if (contextId) {
    state.tokens[state.tokens.length - 1].contextId = contextId;
  }
  const endTokenIndex = state.tokens.length;
  appendScope(state.scopes, startTokenIndex, endTokenIndex, isFunctionScope);
  state.scopeDepth--;
}

export function parseBlockBody(end: TokenType): void {
  while (!eat(end) && !state.error) {
    parseStatement(true);
  }
}

// Parse a regular `for` loop. The disambiguation code in
// `parseStatement` will already have parsed the init statement or
// expression.

function parseFor(owners: Array<ExpressionOwner>, statementStartToken: number): void {
  expect(tt.semi);
  if (!match(tt.semi)) {
    const startToken = state.tokens.length;
    parseExpression();
    owners.push({
      kind: "for-test", startToken, endToken: state.tokens.length,
      statementStartToken, statementEndToken: state.tokens.length,
    });
  }
  expect(tt.semi);
  if (!match(tt.parenR)) {
    const startToken = state.tokens.length;
    parseExpression();
    owners.push({
      kind: "for-update", startToken, endToken: state.tokens.length,
      statementStartToken, statementEndToken: state.tokens.length,
    });
  }
  expect(tt.parenR);
  const bodyStartToken = state.tokens.length;
  parseStatement(false);
  recordForExpressionOwners(owners, statementStartToken, bodyStartToken);
}

// Parse a `for`/`in` and `for`/`of` loop, which are almost
// same from parser's perspective.

function parseForIn(forAwait: boolean, owners: Array<ExpressionOwner>, statementStartToken: number): void {
  if (forAwait) {
    eatContextual(ContextualKeyword._of);
  } else {
    next();
  }
  const startToken = state.tokens.length;
  parseExpression();
  owners.push({
    kind: "for-right", startToken, endToken: state.tokens.length,
    statementStartToken, statementEndToken: state.tokens.length,
  });
  expect(tt.parenR);
  const bodyStartToken = state.tokens.length;
  parseStatement(false);
  recordForExpressionOwners(owners, statementStartToken, bodyStartToken);
}

function recordForExpressionOwners(
  owners: Array<ExpressionOwner>,
  statementStartToken: number,
  bodyStartToken: number,
): void {
  for (const owner of owners) {
    owner.statementStartToken = statementStartToken;
    owner.statementEndToken = state.tokens.length;
    owner.bodyStartToken = bodyStartToken;
    owner.bodyEndToken = state.tokens.length;
    state.expressionOwners.push(owner);
  }
}

// Parse a list of variable declarations.

function parseVar(isFor: boolean, isBlockScope: boolean): Array<ExpressionOwner> {
  const initializers: Array<ExpressionOwner> = [];
  while (true) {
    const bindingStartToken = state.tokens.length;
    parseVarHead(isBlockScope);
    const bindingEndToken = state.tokens.length;
    if (eat(tt.eq)) {
      const eqIndex = state.tokens.length - 1;
      parseMaybeAssign(isFor);
      state.tokens[eqIndex].rhsEndIndex = state.tokens.length;
      initializers.push({
        kind: "variable-initializer", startToken: eqIndex + 1, endToken: state.tokens.length,
        statementStartToken: bindingStartToken, statementEndToken: state.tokens.length,
        bindingStartToken, bindingEndToken,
      });
      if (state.tokens[bindingStartToken].type === tt.name) {
        recordDecoratorClassName(eqIndex + 1, state.tokens.length, {
          kind: "identifier", token: bindingStartToken,
        });
      }
    }
    if (!eat(tt.comma)) {
      break;
    }
  }
  return initializers;
}

function parseVarHead(isBlockScope: boolean): void {
  parseBindingAtom(isBlockScope);
  if (isTypeScriptEnabled) {
    tsAfterParseVarHead();
  } else if (isFlowEnabled) {
    flowAfterParseVarHead();
  }
}

// Parse a function declaration or literal (depending on the
// `isStatement` parameter).

export function parseFunction(
  functionStart: number,
  isStatement: boolean,
  optionalId: boolean = false,
  isAsync: boolean = false,
): void {
  const isGenerator = eat(tt.star);

  if (isStatement && !optionalId && !match(tt.name) && !match(tt._yield)) {
    unexpected();
  }

  let nameScopeStartTokenIndex = null;

  if (match(tt.name)) {
    // Expression-style functions should limit their name's scope to the function body, so we make
    // a new function scope to enforce that.
    if (!isStatement) {
      nameScopeStartTokenIndex = state.tokens.length;
      state.scopeDepth++;
    }
    parseBindingIdentifier(false);
  }

  const startTokenIndex = state.tokens.length;
  state.scopeDepth++;
  withFunctionParametersContext(isAsync, isGenerator, () => parseFunctionParams());
  withFunctionContext(isAsync, isGenerator, () => {
    parseFunctionBodyAndFinish(functionStart);
  });
  const endTokenIndex = state.tokens.length;
  // In addition to the block scope of the function body, we need a separate function-style scope
  // that includes the params.
  appendScope(state.scopes, startTokenIndex, endTokenIndex, true, true);
  state.scopeDepth--;
  if (nameScopeStartTokenIndex !== null) {
    appendScope(state.scopes, nameScopeStartTokenIndex, endTokenIndex, true);
    state.scopeDepth--;
  }
}

export function parseFunctionParams(
  allowModifiers: boolean = false,
  funcContextId: number = 0,
): {startToken: number; endToken: number} {
  if (isTypeScriptEnabled) {
    tsStartParseFunctionParams();
  } else if (isFlowEnabled) {
    flowStartParseFunctionParams();
  }

  const startToken = state.tokens.length;
  expect(tt.parenL);
  if (funcContextId) {
    state.tokens[state.tokens.length - 1].contextId = funcContextId;
  }
  parseBindingList(
    tt.parenR,
    false /* isBlockScope */,
    false /* allowEmpty */,
    allowModifiers,
    funcContextId,
  );
  if (funcContextId) {
    state.tokens[state.tokens.length - 1].contextId = funcContextId;
  }
  return {startToken, endToken: state.tokens.length};
}

// Parse a class declaration or literal (depending on the
// `isStatement` parameter).

export function parseClass(
  isStatement: boolean,
  optionalId: boolean = false,
  decorators: Array<DecoratorRecord> = [],
  isExported: boolean = false,
  isDefaultExport: boolean = false,
  statementStartToken: number | null = null,
  exportToken: number | null = null,
  defaultToken: number | null = null,
  classModifierStartToken: number | null = null,
): void {
  // Put a context ID on the class keyword, the open-brace, and the close-brace, so that later
  // code can easily navigate to meaningful points on the class.
  const classStartToken = state.tokens.length;
  const contextId = getNextContextId();
  let actualClassModifierStartToken = classModifierStartToken ?? classStartToken;
  if (classModifierStartToken === null) {
    while (actualClassModifierStartToken > 0) {
      const tokenType = state.tokens[actualClassModifierStartToken - 1].type;
      if (tokenType !== tt._abstract && tokenType !== tt._declare) {
        break;
      }
      actualClassModifierStartToken--;
    }
  }
  const classModifiers = state.tokens.slice(actualClassModifierStartToken, classStartToken);
  const isAbstract = classModifiers.some((token) => token.type === tt._abstract);
  const isDeclare = classModifiers.some((token) => token.type === tt._declare);

  state.classDepth++;
  next();
  state.tokens[state.tokens.length - 1].contextId = contextId;
  state.tokens[state.tokens.length - 1].isExpression = !isStatement;
  // Like with functions, we declare a special "name scope" from the start of the name to the end
  // of the class, but only with expression-style classes, to represent the fact that the name is
  // available to the body of the class but not an outer declaration.
  let nameScopeStartTokenIndex = null;
  if (!isStatement) {
    nameScopeStartTokenIndex = state.tokens.length;
    state.scopeDepth++;
  }
  parseClassId(isStatement, optionalId);
  const heritage = parseClassSuper();
  const openBraceIndex = state.tokens.length;
  const elements = parseClassBody(contextId);
  state.classDepth--;
  if (state.error) {
    return;
  }
  state.tokens[openBraceIndex].contextId = contextId;
  state.tokens[state.tokens.length - 1].contextId = contextId;
  if (nameScopeStartTokenIndex !== null) {
    const endTokenIndex = state.tokens.length;
    appendScope(state.scopes, nameScopeStartTokenIndex, endTokenIndex, false);
    state.scopeDepth--;
  }
  if (heritage !== null) {
    state.expressionOwners.push({
      kind: "class-heritage", ...heritage,
      statementStartToken: classStartToken, statementEndToken: state.tokens.length,
      awaitContext: state.awaitContext,
      yieldContext: state.yieldContext,
    });
  }
  {
    const classToken = classStartToken;
    const nameToken = state.tokens[classToken + 1]?.type === tt.name ? classToken + 1 : null;
    const classInfo: DecoratedClass = {
      classToken,
      classStartToken: classToken,
      classEndToken: state.tokens.length,
      statementStartToken:
        statementStartToken ?? exportToken ?? decorators[0]?.startToken ?? actualClassModifierStartToken,
      statementEndToken: state.tokens.length,
      startToken:
        decorators[0]?.startToken ??
        elements.find((element) => element.decorators.length > 0)?.startToken ??
        classToken,
      endToken: state.tokens.length,
      start:
        decorators[0]?.start ??
        elements.find((element) => element.decorators.length > 0)?.start ??
        state.tokens[classToken].start,
      end: state.tokens[state.tokens.length - 1].end,
      headerStartToken: classToken,
      headerEndToken: openBraceIndex,
      openBraceToken: openBraceIndex,
      closeBraceToken: state.tokens.length - 1,
      nameToken,
      nameContext: null,
      modifierStartToken: actualClassModifierStartToken,
      modifierEndToken: classToken,
      exportToken,
      defaultToken,
      heritageStartToken: heritage?.startToken ?? null,
      heritageEndToken: heritage?.endToken ?? null,
      isExpression: !isStatement,
      isExported,
      isDefaultExport,
      isAbstract,
      isDeclare,
      decorators,
      elements,
    };
    state.classes.push(classInfo);
    if (decorators.length > 0 || elements.some((element) => element.decorators.length > 0)) {
      state.decoratedClasses.push(classInfo);
    }
  }
}

function isClassProperty(): boolean {
  return match(tt.eq) || match(tt.semi) || match(tt.braceR) || match(tt.bang) || match(tt.colon);
}

function isClassMethod(): boolean {
  return match(tt.parenL) || match(tt.lessThan);
}

interface ParsedClassMember {
  kind: DecoratedElementKind;
  modifierStartToken: number;
  modifierEndToken: number;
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
  paramsStartToken: number | null;
  paramsEndToken: number | null;
  parameterCount: number | null;
  hasParameterDecorators: boolean;
  hasParameterProperties: boolean;
}

interface ParsedParameterMetadata {
  paramsStartToken: number;
  paramsEndToken: number;
  parameterCount: number;
  hasParameterDecorators: boolean;
  hasParameterProperties: boolean;
  bodyStartToken: number | null;
  bodyEndToken: number | null;
}

interface ParsedPropertyMetadata {
  valueStartToken: number | null;
  valueEndToken: number | null;
  isDefinite: boolean;
  hasInitializer: boolean;
  hasSemicolon: boolean;
}

interface ParsedClassMemberOptions {
  isStatic: boolean;
  isAsync?: boolean;
  isGenerator?: boolean;
  parameters?: ParsedParameterMetadata;
  body?: {startToken: number; endToken: number};
  property?: ParsedPropertyMetadata;
  isOptional?: boolean;
}

function parseClassBody(classContextId: number): Array<DecoratedElement> {
  const elements: Array<DecoratedElement> = [];
  const privateDeclarations = new Map<string, {kind: DecoratedElementKind; isStatic: boolean; paired: boolean}>();
  expect(tt.braceL);

  while (!eat(tt.braceR) && !state.error) {
    if (eat(tt.semi)) {
      continue;
    }

    const decorators: Array<DecoratorRecord> = [];
    while (match(tt.at)) {
      const startToken = state.tokens.length;
      parseDecorator();
      const endToken = state.tokens.length;
      decorators.push(createDecoratorRecord(startToken, endToken, startToken + 1, endToken, state.tokens));
    }
    if (decorators.length > 0 && match(tt.semi)) {
      unexpected("Decorators must precede a class element");
      break;
    }
    const memberStartToken = state.tokens.length;
    const memberStart = state.start;
    const parsedMember = parseClassMember(memberStart, classContextId);
    if (parsedMember.isPrivate && !parsedMember.isDeclare && !parsedMember.isAbstract &&
      (parsedMember.kind === "field" || parsedMember.kind === "accessor" || parsedMember.bodyStartToken !== null)) {
      const keyToken = state.tokens[parsedMember.keyEndToken! - 1];
      const name = getIdentifierName(input, keyToken);
      const previous = privateDeclarations.get(name);
      const accessorPair = previous !== undefined && !previous.paired &&
        previous.isStatic === parsedMember.isStatic &&
        ((previous.kind === "getter" && parsedMember.kind === "setter") ||
          (previous.kind === "setter" && parsedMember.kind === "getter"));
      if (previous !== undefined && !accessorPair) {
        unexpected(`Private name #${name} has already been declared`, keyToken.start);
        break;
      }
      privateDeclarations.set(name, {kind: parsedMember.kind, isStatic: parsedMember.isStatic, paired: accessorPair});
    }
    const endToken = state.tokens.length;
    if (parsedMember.keyExpressionStartToken !== null && parsedMember.keyExpressionEndToken !== null &&
      parsedMember.isComputed) {
      state.expressionOwners.push({
        kind: "class-key", startToken: parsedMember.keyExpressionStartToken,
        endToken: parsedMember.keyExpressionEndToken,
        statementStartToken: memberStartToken, statementEndToken: endToken,
        awaitContext: state.awaitContext,
        yieldContext: state.yieldContext,
      });
    }
    if (parsedMember.valueStartToken !== null && parsedMember.valueEndToken !== null) {
      state.expressionOwners.push({
        kind: "class-field", startToken: parsedMember.valueStartToken,
        endToken: parsedMember.valueEndToken,
        statementStartToken: memberStartToken, statementEndToken: endToken,
      });
    }
    elements.push({
      startToken: decorators[0]?.startToken ?? memberStartToken,
      memberStartToken,
      endToken,
      start: decorators[0]?.start ?? memberStart,
      end: state.tokens[endToken - 1]?.end ?? memberStart,
      decorators,
      ...parsedMember,
      modifierStart: state.tokens[parsedMember.modifierStartToken]?.start ?? memberStart,
      modifierEnd:
        state.tokens[parsedMember.modifierEndToken]?.start ??
        state.tokens[parsedMember.modifierEndToken - 1]?.end ??
        memberStart,
      isInvalidTarget:
        parsedMember.kind === "constructor" ||
        parsedMember.kind === "static-block" ||
        parsedMember.kind === "invalid",
    });
  }
  return elements;
}

function createParsedClassMember(
  kind: DecoratedElementKind,
  modifierStartToken: number,
  modifierEndToken: number,
  keyStartToken: number | null,
  keyEndToken: number | null,
  options: ParsedClassMemberOptions,
): ParsedClassMember {
  const {
    isStatic,
    isAsync = false,
    isGenerator = false,
    parameters,
    body,
    property,
    isOptional = false,
  } = options;
  const keyToken = keyStartToken === null ? null : state.tokens[keyStartToken];
  if (keyStartToken !== null && keyEndToken !== null) {
    const isPrivate = keyToken?.type === tt.hash;
    const isConstructorName = isClassConstructorName(
      keyStartToken + (isPrivate ? 1 : 0),
      keyEndToken,
    );
    if (isConstructorName) {
      const isField = kind === "field" || kind === "accessor";
      if (isPrivate || isField || (!isStatic && kind !== "constructor")) {
        unexpected(
          isPrivate
            ? "Class constructor may not be private"
            : isField
              ? "Classes may not have a field named 'constructor'"
              : "Class constructor may not be an async method, generator, or accessor",
          keyToken?.start,
        );
      }
    }
    if (isStatic && !isPrivate && keyToken?.type !== tt.bracketL &&
      classPropertyLiteralName(keyStartToken, keyEndToken) === "prototype") {
      unexpected("Classes may not have a static property named 'prototype'", keyToken?.start);
    }
  }
  const keyExpressionStartToken =
    keyStartToken === null ? null : keyToken?.type === tt.bracketL ? keyStartToken + 1 : keyStartToken;
  const keyExpressionEndToken =
    keyEndToken === null ? null : keyToken?.type === tt.bracketL ? keyEndToken - 1 : keyEndToken;
  const modifierTokens = state.tokens.slice(modifierStartToken, modifierEndToken);
  if (
    property?.valueStartToken !== null && property?.valueStartToken !== undefined &&
    property.valueEndToken !== null && keyStartToken !== null && keyEndToken !== null
  ) {
    recordDecoratorClassName(property.valueStartToken, property.valueEndToken, {
      kind: "property", startToken: keyStartToken, endToken: keyEndToken, isClassField: true,
    });
  }
  return {
    kind,
    modifierStartToken,
    modifierEndToken,
    keyStartToken,
    keyEndToken,
    keyExpressionStartToken,
    keyExpressionEndToken,
    valueStartToken: property?.valueStartToken ?? null,
    valueEndToken: property?.valueEndToken ?? null,
    bodyStartToken: body?.startToken ?? parameters?.bodyStartToken ?? null,
    bodyEndToken: body?.endToken ?? parameters?.bodyEndToken ?? null,
    isStatic,
    isPrivate: keyToken?.type === tt.hash,
    isComputed: keyToken?.type === tt.bracketL,
    isAsync,
    isGenerator,
    isAbstract: modifierTokens.some((token) => token.type === tt._abstract),
    isDeclare: modifierTokens.some((token) => token.type === tt._declare),
    isReadonly: modifierTokens.some((token) => token.type === tt._readonly),
    isAutoAccessor: kind === "accessor",
    isDefinite: property?.isDefinite ?? false,
    isOptional,
    hasInitializer: property?.hasInitializer ?? false,
    hasSemicolon: property?.hasSemicolon ?? false,
    isBareField: (kind === "field" || kind === "accessor") && !(property?.hasInitializer ?? false),
    paramsStartToken: parameters?.paramsStartToken ?? null,
    paramsEndToken: parameters?.paramsEndToken ?? null,
    parameterCount: parameters?.parameterCount ?? null,
    hasParameterDecorators: parameters?.hasParameterDecorators ?? false,
    hasParameterProperties: parameters?.hasParameterProperties ?? false,
  };
}

function parseClassMember(memberStart: number, classContextId: number): ParsedClassMember {
  const modifierStartToken = state.tokens.length;
  if (isTypeScriptEnabled) {
    tsParseModifiers(TS_CLASS_MEMBER_MODIFIER_MASK);
  }
  let isStatic = state.tokens.slice(modifierStartToken).some((token) => token.type === tt._static);
  let modifierEndToken = state.tokens.length;
  if (match(tt.name) && state.contextualKeyword === ContextualKeyword._static) {
    parseIdentifier(); // eats 'static'
    if (isClassMethod()) {
      const key = state.tokens.length - 1;
      const parameters = parseClassMethod(memberStart, /* isConstructor */ false);
      return createParsedClassMember("method", modifierStartToken, modifierEndToken, key, key + 1, {
        isStatic: false,
        parameters,
      });
    } else if (isClassProperty()) {
      const key = state.tokens.length - 1;
      const property = parseClassProperty();
      return createParsedClassMember("field", modifierStartToken, modifierEndToken, key, key + 1, {
        isStatic: false,
        property,
      });
    }
    // otherwise something static
    state.tokens[state.tokens.length - 1].type = tt._static;
    isStatic = true;
    modifierEndToken = state.tokens.length;

    if (match(tt.braceL)) {
      // This is a static block. Mark the word "static" with the class context ID for class element
      // detection and parse as a regular block.
      state.tokens[state.tokens.length - 1].contextId = classContextId;
      const bodyStartToken = state.tokens.length;
      withAwaitYieldContext(true, false, () => parseBlock(true));
      return createParsedClassMember(
        "static-block",
        modifierStartToken,
        modifierEndToken,
        null,
        null,
        {isStatic: true, body: {startToken: bodyStartToken, endToken: state.tokens.length}},
      );
    }
  }

  return parseClassMemberWithIsStatic(
    memberStart,
    isStatic,
    classContextId,
    modifierStartToken,
    modifierEndToken,
  );
}

function parseClassMemberWithIsStatic(
  memberStart: number,
  isStatic: boolean,
  classContextId: number,
  modifierStartToken: number,
  modifierEndToken: number,
): ParsedClassMember {
  if (isTypeScriptEnabled) {
    if (tsTryParseClassMemberWithIsStatic(isStatic)) {
      return createParsedClassMember(
        "invalid",
        modifierStartToken,
        state.tokens.length,
        null,
        null,
        {isStatic},
      );
    }
    modifierEndToken = state.tokens.length;
    isStatic ||= state.tokens
      .slice(modifierStartToken, modifierEndToken)
      .some((token) => token.type === tt._static);
  }
  if (eat(tt.star)) {
    // a generator
    modifierEndToken = state.tokens.length;
    const key = parseClassPropertyName(classContextId);
    const isOptional = parsePostMemberNameModifiers();
    const parameters = parseClassMethod(memberStart, /* isConstructor */ false, false, true);
    return createParsedClassMember(
      "method",
      modifierStartToken,
      modifierEndToken,
      key.startToken,
      key.endToken,
      {isStatic, isGenerator: true, parameters, isOptional},
    );
  }

  // Get the identifier name so we can tell if it's actually a keyword like "async", "get", or
  // "set".
  const key = parseClassPropertyName(classContextId);
  const isConstructor = !isStatic && isClassConstructorName(key.startToken, key.endToken);
  const token = state.tokens[key.endToken - 1];
  const isOptional = parsePostMemberNameModifiers();

  if (isClassMethod()) {
    const parameters = parseClassMethod(memberStart, isConstructor);
    return createParsedClassMember(
      isConstructor ? "constructor" : "method",
      modifierStartToken,
      modifierEndToken,
      key.startToken,
      key.endToken,
      {isStatic, parameters, isOptional},
    );
  } else if (isClassProperty()) {
    const property = parseClassProperty();
    return createParsedClassMember(
      "field",
      modifierStartToken,
      modifierEndToken,
      key.startToken,
      key.endToken,
      {isStatic, property, isOptional},
    );
  } else if (token.contextualKeyword === ContextualKeyword._async && !isLineTerminator()) {
    const asyncModifierStartToken = key.startToken;
    state.tokens[state.tokens.length - 1].type = tt._async;
    // an async method
    const isGenerator = match(tt.star);
    if (isGenerator) {
      next();
    }

    // The so-called parsed name would have been "async": get the real name.
    const asyncKey = parseClassPropertyName(classContextId);
    const asyncModifierEndToken = asyncKey.startToken;
    const isAsyncOptional = parsePostMemberNameModifiers();
    const parameters = parseClassMethod(memberStart, false /* isConstructor */, true, isGenerator);
    return createParsedClassMember(
      "method",
      Math.min(modifierStartToken, asyncModifierStartToken),
      Math.max(modifierEndToken, asyncModifierEndToken),
      asyncKey.startToken,
      asyncKey.endToken,
      {isStatic, isAsync: true, isGenerator, parameters, isOptional: isAsyncOptional},
    );
  } else if (
    (token.contextualKeyword === ContextualKeyword._get ||
      token.contextualKeyword === ContextualKeyword._set) &&
    !(isLineTerminator() && match(tt.star))
  ) {
    if (token.contextualKeyword === ContextualKeyword._get) {
      state.tokens[state.tokens.length - 1].type = tt._get;
    } else {
      state.tokens[state.tokens.length - 1].type = tt._set;
    }
    // `get\n*` is an uninitialized property named 'get' followed by a generator.
    // a getter or setter
    // The so-called parsed name would have been "get/set": get the real name.
    const accessorKey = parseClassPropertyName(classContextId);
    const accessorModifierStartToken = key.startToken;
    const accessorModifierEndToken = accessorKey.startToken;
    const parameters = parseClassMethod(memberStart, /* isConstructor */ false);
    return createParsedClassMember(
      token.contextualKeyword === ContextualKeyword._get ? "getter" : "setter",
      Math.min(modifierStartToken, accessorModifierStartToken),
      Math.max(modifierEndToken, accessorModifierEndToken),
      accessorKey.startToken,
      accessorKey.endToken,
      {isStatic, parameters},
    );
  } else if (token.contextualKeyword === ContextualKeyword._accessor && !isLineTerminator()) {
    const accessorModifierStartToken = key.startToken;
    const accessorKey = parseClassPropertyName(classContextId);
    const accessorModifierEndToken = accessorKey.startToken;
    const property = parseClassProperty();
    return createParsedClassMember(
      "accessor",
      Math.min(modifierStartToken, accessorModifierStartToken),
      Math.max(modifierEndToken, accessorModifierEndToken),
      accessorKey.startToken,
      accessorKey.endToken,
      {isStatic, property},
    );
  } else if (isLineTerminator()) {
    // an uninitialized class property (due to ASI, since we don't otherwise recognize the next token)
    const property = parseClassProperty();
    return createParsedClassMember(
      "field",
      modifierStartToken,
      modifierEndToken,
      key.startToken,
      key.endToken,
      {isStatic, property},
    );
  } else {
    unexpected();
    return createParsedClassMember(
      "invalid",
      modifierStartToken,
      modifierEndToken,
      key.startToken,
      key.endToken,
      {isStatic},
    );
  }
}

function isClassConstructorName(startToken: number, endToken: number): boolean {
  return classPropertyLiteralName(startToken, endToken) === "constructor";
}

function classPropertyLiteralName(startToken: number, endToken: number): string | null {
  if (endToken !== startToken + 1) return null;
  const token = state.tokens[startToken];
  if (token.type === tt.string) return getStringValue(input, token);
  if (token.type === tt.name) return getIdentifierName(input, token);
  return null;
}

function parseClassMethod(
  functionStart: number,
  isConstructor: boolean,
  isAsync: boolean = false,
  isGenerator: boolean = false,
): ParsedParameterMetadata {
  if (isTypeScriptEnabled) {
    tsTryParseTypeParameters();
  } else if (isFlowEnabled) {
    if (match(tt.lessThan)) {
      flowParseTypeParameterDeclaration();
    }
  }
  const method = parseMethod(functionStart, isConstructor, isAsync, isGenerator);
  return findParsedParameterMetadata(method);
}

function findParsedParameterMetadata(method: ReturnType<typeof parseMethod>): ParsedParameterMetadata {
  const {paramsStartToken, paramsEndToken, bodyStartToken, bodyEndToken} = method;
  const paramsContextId = method.contextId;
  const hasParameterContent = paramsStartToken + 1 < paramsEndToken - 1;
  let parameterSeparatorCount = 0;
  let hasParameterDecorators = false;
  let hasParameterProperties = false;
  let parameterStartToken = paramsStartToken + 1;
  for (let tokenIndex = parameterStartToken; tokenIndex < paramsEndToken - 1; tokenIndex++) {
    const token = state.tokens[tokenIndex];
    if (token.type === tt.comma && token.contextId === paramsContextId) {
      parameterSeparatorCount++;
      hasParameterDecorators ||= state.tokens[parameterStartToken]?.type === tt.at;
      hasParameterProperties ||= hasParameterPropertyModifier(parameterStartToken, tokenIndex);
      parameterStartToken = tokenIndex + 1;
    }
  }
  hasParameterDecorators ||= state.tokens[parameterStartToken]?.type === tt.at;
  hasParameterProperties ||= hasParameterPropertyModifier(parameterStartToken, paramsEndToken - 1);
  const hasTrailingComma =
    state.tokens[paramsEndToken - 2]?.type === tt.comma &&
    state.tokens[paramsEndToken - 2]?.contextId === paramsContextId;

  return {
    paramsStartToken,
    paramsEndToken,
    parameterCount: hasParameterContent
      ? parameterSeparatorCount + (hasTrailingComma ? 0 : 1)
      : 0,
    hasParameterDecorators,
    hasParameterProperties,
    bodyStartToken,
    bodyEndToken,
  };
}

function hasParameterPropertyModifier(startToken: number, endToken: number): boolean {
  for (let tokenIndex = startToken; tokenIndex < endToken; tokenIndex++) {
    const token = state.tokens[tokenIndex];
    if (token.type === tt.ellipsis) {
      continue;
    }
    if (
      token.type === tt._public ||
      token.type === tt._private ||
      token.type === tt._protected ||
      token.type === tt._readonly ||
      token.type === tt._override
    ) {
      return true;
    }
    break;
  }
  return false;
}

// Return the name of the class property, if it is a simple identifier.
export function parseClassPropertyName(classContextId: number): {startToken: number; endToken: number} {
  const startToken = state.tokens.length;
  parsePropertyName(classContextId);
  return {startToken, endToken: state.tokens.length};
}

export function parsePostMemberNameModifiers(): boolean {
  if (isTypeScriptEnabled) {
    const oldIsType = pushTypeContext(0);
    const isOptional = eat(tt.question);
    popTypeContext(oldIsType);
    return isOptional;
  }
  return false;
}

export function parseClassProperty(): ParsedPropertyMetadata {
  let isDefinite = false;
  if (isTypeScriptEnabled) {
    isDefinite = match(tt.bang);
    eatTypeToken(tt.bang);
    tsTryParseTypeAnnotation();
  } else if (isFlowEnabled) {
    if (match(tt.colon)) {
      flowParseTypeAnnotation();
    }
  }

  let valueStartToken: number | null = null;
  let valueEndToken: number | null = null;
  let hasInitializer = false;
  if (match(tt.eq)) {
    const equalsTokenIndex = state.tokens.length;
    next();
    valueStartToken = state.tokens.length;
    parseMaybeAssign();
    valueEndToken = state.tokens.length;
    hasInitializer = true;
    state.tokens[equalsTokenIndex].rhsEndIndex = state.tokens.length;
  }
  const hasSemicolon = match(tt.semi);
  semicolon();
  return {
    valueStartToken,
    valueEndToken,
    isDefinite,
    hasInitializer,
    hasSemicolon,
  };
}

function parseClassId(isStatement: boolean, optionalId: boolean = false): void {
  if (
    isTypeScriptEnabled &&
    (!isStatement || optionalId) &&
    isContextual(ContextualKeyword._implements)
  ) {
    return;
  }

  if (match(tt.name)) {
    parseBindingIdentifier(true);
  }

  if (isTypeScriptEnabled) {
    tsTryParseTypeParameters();
  } else if (isFlowEnabled) {
    if (match(tt.lessThan)) {
      flowParseTypeParameterDeclaration();
    }
  }
}

// Returns true if there was a superclass.
function parseClassSuper(): {startToken: number; endToken: number} | null {
  let hasSuper = false;
  let startToken: number | null = null;
  let endToken: number | null = null;
  if (eat(tt._extends)) {
    startToken = state.tokens.length;
    parseExprSubscripts();
    endToken = state.tokens.length;
    hasSuper = true;
  } else {
    hasSuper = false;
  }
  if (isTypeScriptEnabled) {
    const typeArgumentEndToken = tsAfterParseClassSuper(hasSuper);
    if (typeArgumentEndToken !== null) {
      endToken = typeArgumentEndToken;
    }
  } else if (isFlowEnabled) {
    const typeArgumentEndToken = flowAfterParseClassSuper(hasSuper);
    if (typeArgumentEndToken !== null) {
      endToken = typeArgumentEndToken;
    }
  }
  return startToken === null || endToken === null ? null : {startToken, endToken};
}

// Parses module export declaration.

export function parseExport(
  decorators: Array<DecoratorRecord> = [],
  exportToken: number | null = null,
  statementStartToken: number | null = null,
): void {
  const exportIndex = state.tokens.length - 1;
  const actualStatementStartToken = statementStartToken ?? exportToken ?? exportIndex;
  if (isTypeScriptEnabled) {
    if (tsTryParseExport()) {
      if (decorators.length > 0) {
        unexpected("Decorators may only decorate class declarations");
      }
      return;
    }
  }
  // export * from '...'
  if (shouldParseExportStar()) {
    if (decorators.length > 0) {
      unexpected("Decorators may only decorate class declarations");
      return;
    }
    parseExportStar();
  } else if (isExportDefaultSpecifier()) {
    if (decorators.length > 0) {
      unexpected("Decorators may only decorate class declarations");
      return;
    }
    // export default from
    parseIdentifier();
    if (match(tt.comma) && lookaheadType() === tt.star) {
      expect(tt.comma);
      expect(tt.star);
      expectContextual(ContextualKeyword._as);
      parseIdentifier();
    } else {
      parseExportSpecifiersMaybe();
    }
    parseExportFrom();
  } else if (eat(tt._default)) {
    // export default ...
    const defaultToken = state.tokens.length - 1;
    parseExportDefaultExpression(decorators, exportToken ?? exportIndex, actualStatementStartToken, defaultToken);
  } else if (shouldParseExportDeclaration()) {
    parseExportDeclaration(decorators, exportToken ?? exportIndex, actualStatementStartToken);
  } else {
    if (decorators.length > 0) {
      unexpected("Decorators may only decorate class declarations");
      return;
    }
    // export { x, y as z } [from '...']
    parseExportSpecifiers();
    parseExportFrom();
  }
  state.tokens[exportIndex].rhsEndIndex = state.tokens.length;
}

function parseExportDefaultExpression(
  decorators: Array<DecoratorRecord> = [],
  exportToken: number | null = null,
  statementStartToken: number | null = null,
  defaultToken: number | null = null,
): void {
  if (match(tt.at)) {
    if (decorators.length > 0) {
      unexpected("Decorators may not appear after export when also present before export");
      return;
    }
    decorators = decorators.concat(parseDecorators());
  }
  if (decorators.length > 0 && !match(tt._class) && !isDecoratedAbstractClassStart()) {
    unexpected("Decorators may only decorate class declarations");
    return;
  }
  if (isTypeScriptEnabled) {
    if (tsTryParseExportDefaultExpression(decorators, exportToken, statementStartToken, defaultToken)) {
      return;
    }
  }
  if (isFlowEnabled) {
    if (flowTryParseExportDefaultExpression()) {
      return;
    }
  }
  const functionStart = state.start;
  if (eat(tt._function)) {
    parseFunction(functionStart, true, true, true);
  } else if (isContextual(ContextualKeyword._async) && lookaheadType() === tt._function) {
    // async function declaration
    eatContextual(ContextualKeyword._async);
    eat(tt._function);
    parseFunction(functionStart, true, true, true);
  } else if (match(tt._class)) {
    parseClass(true, true, decorators, true, true, statementStartToken, exportToken, defaultToken);
  } else {
    const expressionStartToken = state.tokens.length;
    parseMaybeAssign();
    recordDecoratorClassName(expressionStartToken, state.tokens.length, {kind: "default"});
    semicolon();
  }
}

function parseExportDeclaration(
  decorators: Array<DecoratorRecord> = [],
  exportToken: number | null = null,
  statementStartToken: number | null = null,
): void {
  const hasDecoratorsBeforeExport = decorators.length > 0;
  if (match(tt.at)) {
    if (hasDecoratorsBeforeExport) {
      unexpected("Decorators may not appear after export when also present before export");
      return;
    }
    decorators = decorators.concat(parseDecorators());
  }
  if (decorators.length > 0 && eat(tt._default)) {
    if (!hasDecoratorsBeforeExport) {
      unexpected("Decorators are not valid between export and default");
      return;
    }
    const defaultToken = state.tokens.length - 1;
    parseExportDefaultExpression(decorators, exportToken, statementStartToken, defaultToken);
    return;
  }
  if (isTypeScriptEnabled) {
    tsParseExportDeclaration(decorators, exportToken, statementStartToken);
  } else if (isFlowEnabled) {
    flowParseExportDeclaration(decorators, exportToken, statementStartToken);
  } else {
    parseStatement(true, true, false, decorators, exportToken, statementStartToken);
  }
}

function isExportDefaultSpecifier(): boolean {
  if (isTypeScriptEnabled && tsIsDeclarationStart()) {
    return false;
  } else if (isFlowEnabled && flowShouldDisallowExportDefaultSpecifier()) {
    return false;
  }
  if (match(tt.name)) {
    return state.contextualKeyword !== ContextualKeyword._async;
  }

  if (!match(tt._default)) {
    return false;
  }

  const _next = nextTokenStart();
  const lookahead = lookaheadTypeAndKeyword();
  const hasFrom =
    lookahead.type === tt.name && lookahead.contextualKeyword === ContextualKeyword._from;
  if (lookahead.type === tt.comma) {
    return true;
  }
  // lookahead again when `export default from` is seen
  if (hasFrom) {
    const nextAfterFrom = input.charCodeAt(nextTokenStartSince(_next + 4));
    return nextAfterFrom === charCodes.quotationMark || nextAfterFrom === charCodes.apostrophe;
  }
  return false;
}

function parseExportSpecifiersMaybe(): void {
  if (eat(tt.comma)) {
    parseExportSpecifiers();
  }
}

export function parseExportFrom(): void {
  if (eatContextual(ContextualKeyword._from)) {
    parseExprAtom();
    maybeParseImportAttributes();
  }
  semicolon();
}

function shouldParseExportStar(): boolean {
  if (isFlowEnabled) {
    return flowShouldParseExportStar();
  } else {
    return match(tt.star);
  }
}

function parseExportStar(): void {
  if (isFlowEnabled) {
    flowParseExportStar();
  } else {
    baseParseExportStar();
  }
}

export function baseParseExportStar(): void {
  expect(tt.star);

  if (isContextual(ContextualKeyword._as)) {
    parseExportNamespace();
  } else {
    parseExportFrom();
  }
}

function parseExportNamespace(): void {
  next();
  state.tokens[state.tokens.length - 1].type = tt._as;
  parseIdentifier();
  parseExportSpecifiersMaybe();
  parseExportFrom();
}

function shouldParseExportDeclaration(): boolean {
  return (
    (isTypeScriptEnabled && tsIsDeclarationStart()) ||
    (isFlowEnabled && flowShouldParseExportDeclaration()) ||
    state.type === tt._var ||
    state.type === tt._const ||
    state.type === tt._let ||
    state.type === tt._function ||
    state.type === tt._class ||
    isContextual(ContextualKeyword._async) ||
    match(tt.at)
  );
}

// Parses a comma-separated list of module exports.
export function parseExportSpecifiers(): void {
  let first = true;

  // export { x, y as z } [from '...']
  expect(tt.braceL);

  while (!eat(tt.braceR) && !state.error) {
    if (first) {
      first = false;
    } else {
      expect(tt.comma);
      if (eat(tt.braceR)) {
        break;
      }
    }
    parseExportSpecifier();
  }
}

function parseExportSpecifier(): void {
  if (isTypeScriptEnabled) {
    tsParseExportSpecifier();
    return;
  }
  parseIdentifier();
  state.tokens[state.tokens.length - 1].identifierRole = IdentifierRole.ExportAccess;
  if (eatContextual(ContextualKeyword._as)) {
    parseIdentifier();
  }
}

/**
 * Starting at the `module` token in an import, determine if it was truly an
 * import reflection token or just looks like one.
 *
 * Returns true for:
 * import module foo from "foo";
 * import module from from "foo";
 *
 * Returns false for:
 * import module from "foo";
 * import module, {bar} from "foo";
 */
function isImportReflection(): boolean {
  const savedPotentialArrowAt = state.potentialArrowAt;
  const savedNoAnonFunctionType = state.noAnonFunctionType;
  const savedInDisallowConditionalTypesContext = state.inDisallowConditionalTypesContext;
  const savedTokensLength = state.tokens.length;
  const savedScopesLength = state.scopes.length;
  const savedDecoratedClassesLength = state.decoratedClasses.length;
  const savedClassesLength = state.classes.length;
  const savedExpressionOwnersLength = state.expressionOwners.length;
  const savedAwaitYieldDecoratorCandidatesLength = state.awaitYieldDecoratorCandidates.length;
  const savedModuleSyntaxTokensLength = state.moduleSyntaxTokens.length;
  const savedPos = state.pos;
  const savedType = state.type;
  const savedContextualKeyword = state.contextualKeyword;
  const savedStart = state.start;
  const savedEnd = state.end;
  const savedIsType = state.isType;
  const savedScopeDepth = state.scopeDepth;
  const savedError = state.error;
  expectContextual(ContextualKeyword._module);
  if (eatContextual(ContextualKeyword._from)) {
    if (isContextual(ContextualKeyword._from)) {
      restoreParserState(
        savedPotentialArrowAt,
        savedNoAnonFunctionType,
        savedInDisallowConditionalTypesContext,
        savedTokensLength,
        savedScopesLength,
        savedDecoratedClassesLength,
        savedClassesLength,
        savedExpressionOwnersLength,
        savedAwaitYieldDecoratorCandidatesLength,
        savedModuleSyntaxTokensLength,
        savedPos,
        savedType,
        savedContextualKeyword,
        savedStart,
        savedEnd,
        savedIsType,
        savedScopeDepth,
        savedError,
      );
      return true;
    } else {
      restoreParserState(
        savedPotentialArrowAt,
        savedNoAnonFunctionType,
        savedInDisallowConditionalTypesContext,
        savedTokensLength,
        savedScopesLength,
        savedDecoratedClassesLength,
        savedClassesLength,
        savedExpressionOwnersLength,
        savedAwaitYieldDecoratorCandidatesLength,
        savedModuleSyntaxTokensLength,
        savedPos,
        savedType,
        savedContextualKeyword,
        savedStart,
        savedEnd,
        savedIsType,
        savedScopeDepth,
        savedError,
      );
      return false;
    }
  } else if (match(tt.comma)) {
    restoreParserState(
      savedPotentialArrowAt,
      savedNoAnonFunctionType,
      savedInDisallowConditionalTypesContext,
      savedTokensLength,
      savedScopesLength,
      savedDecoratedClassesLength,
      savedClassesLength,
      savedExpressionOwnersLength,
      savedAwaitYieldDecoratorCandidatesLength,
      savedModuleSyntaxTokensLength,
      savedPos,
      savedType,
      savedContextualKeyword,
      savedStart,
      savedEnd,
      savedIsType,
      savedScopeDepth,
      savedError,
    );
    return false;
  } else {
    restoreParserState(
      savedPotentialArrowAt,
      savedNoAnonFunctionType,
      savedInDisallowConditionalTypesContext,
      savedTokensLength,
      savedScopesLength,
      savedDecoratedClassesLength,
      savedClassesLength,
      savedExpressionOwnersLength,
      savedAwaitYieldDecoratorCandidatesLength,
      savedModuleSyntaxTokensLength,
      savedPos,
      savedType,
      savedContextualKeyword,
      savedStart,
      savedEnd,
      savedIsType,
      savedScopeDepth,
      savedError,
    );
    return true;
  }
}

/**
 * Eat the "module" token from the import reflection proposal.
 * https://github.com/tc39/proposal-import-reflection
 */
function parseMaybeImportReflection(): void {
  // isImportReflection does snapshot/restore, so only run it if we see the word
  // "module".
  if (isContextual(ContextualKeyword._module) && isImportReflection()) {
    next();
  }
}

// Parses import declaration.

export function parseImport(): void {
  if (isTypeScriptEnabled && match(tt.name) && lookaheadType() === tt.eq) {
    tsParseImportEqualsDeclaration();
    return;
  }
  if (isTypeScriptEnabled && isContextual(ContextualKeyword._type)) {
    const lookahead = lookaheadTypeAndKeyword();
    if (lookahead.type === tt.name && lookahead.contextualKeyword !== ContextualKeyword._from) {
      // One of these `import type` cases:
      // import type T = require('T');
      // import type A from 'A';
      expectContextual(ContextualKeyword._type);
      if (lookaheadType() === tt.eq) {
        tsParseImportEqualsDeclaration();
        return;
      }
      // If this is an `import type...from` statement, then we already ate the
      // type token, so proceed to the regular import parser.
    } else if (lookahead.type === tt.star || lookahead.type === tt.braceL) {
      // One of these `import type` cases, in which case we can eat the type token
      // and proceed as normal:
      // import type * as A from 'A';
      // import type {a} from 'A';
      expectContextual(ContextualKeyword._type);
    }
    // Otherwise, we are importing the name "type".
  }

  // import '...'
  if (match(tt.string)) {
    parseExprAtom();
  } else {
    parseMaybeImportReflection();
    parseImportSpecifiers();
    expectContextual(ContextualKeyword._from);
    parseExprAtom();
  }
  maybeParseImportAttributes();
  semicolon();
}

// eslint-disable-next-line no-unused-vars
function shouldParseDefaultImport(): boolean {
  return match(tt.name);
}

function parseImportSpecifierLocal(): void {
  parseImportedIdentifier();
}

// Parses a comma-separated list of module imports.
function parseImportSpecifiers(): void {
  if (isFlowEnabled) {
    flowStartParseImportSpecifiers();
  }

  let first = true;
  if (shouldParseDefaultImport()) {
    // import defaultObj, { x, y as z } from '...'
    parseImportSpecifierLocal();

    if (!eat(tt.comma)) return;
  }

  if (match(tt.star)) {
    next();
    expectContextual(ContextualKeyword._as);

    parseImportSpecifierLocal();

    return;
  }

  expect(tt.braceL);
  while (!eat(tt.braceR) && !state.error) {
    if (first) {
      first = false;
    } else {
      // Detect an attempt to deep destructure
      if (eat(tt.colon)) {
        unexpected(
          "ES2015 named imports do not destructure. Use another statement for destructuring after the import.",
        );
      }

      expect(tt.comma);
      if (eat(tt.braceR)) {
        break;
      }
    }

    parseImportSpecifier();
  }
}

function parseImportSpecifier(): void {
  if (isTypeScriptEnabled) {
    tsParseImportSpecifier();
    return;
  }
  if (isFlowEnabled) {
    flowParseImportSpecifier();
    return;
  }
  parseImportedIdentifier();
  if (isContextual(ContextualKeyword._as)) {
    state.tokens[state.tokens.length - 1].identifierRole = IdentifierRole.ImportAccess;
    next();
    parseImportedIdentifier();
  }
}

/**
 * Parse import attributes like `with {type: "json"}`, or the legacy form
 * `assert {type: "json"}`.
 *
 * Import attributes technically have their own syntax, but are always parseable
 * as a plain JS object, so just do that for simplicity.
 */
function maybeParseImportAttributes(): void {
  if (match(tt._with) || (isContextual(ContextualKeyword._assert) && !hasPrecedingLineBreak())) {
    next();
    parseObj(false, false);
  }
}
