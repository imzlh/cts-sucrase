import type {DecoratedClass} from "../decorators";
import type {ExpressionOwner} from "../expressionOwners";
import type {Token} from "./index";
import {ContextualKeyword} from "./keywords";
import {type TokenType, TokenType as tt} from "./types";

export interface Scope {
  startTokenIndex: number;
  endTokenIndex: number;
  isFunctionScope: boolean;
  ownsArguments: boolean;
}

export function appendScope(
  scopes: Array<Scope>,
  startTokenIndex: number,
  endTokenIndex: number,
  isFunctionScope: boolean,
  ownsArguments: boolean = false,
): void {
  scopes[scopes.length] = {startTokenIndex, endTokenIndex, isFunctionScope, ownsArguments};
}

export interface StateSnapshot {
  potentialArrowAt: number;
  noAnonFunctionType: boolean;
  inDisallowConditionalTypesContext: boolean;
  tokensLength: number;
  scopesLength: number;
  decoratedClassesLength: number;
  classesLength: number;
  expressionOwnersLength: number;
  awaitYieldDecoratorCandidatesLength: number;
  moduleSyntaxTokensLength: number;
  pos: number;
  type: TokenType;
  contextualKeyword: ContextualKeyword;
  start: number;
  end: number;
  isType: boolean;
  scopeDepth: number;
  classDepth: number;
  awaitContext: boolean;
  yieldContext: boolean;
  functionDepth: number;
  error: Error | null;
}

export default class State {
  // Used to signify the start of a potential arrow function
  potentialArrowAt: number = -1;

  // Used by Flow to handle an edge case involving function type parsing.
  noAnonFunctionType: boolean = false;

  // Used by TypeScript to handle ambiguities when parsing conditional types.
  inDisallowConditionalTypesContext: boolean = false;

  // Token store.
  tokens: Array<Token> = [];

  // Array of all observed scopes, ordered by their ending position.
  scopes: Array<Scope> = [];

  decoratedClasses: Array<DecoratedClass> = [];

  classes: Array<DecoratedClass> = [];

  expressionOwners: Array<ExpressionOwner> = [];

  awaitYieldDecoratorCandidates: Array<{
    tokenIndex: number;
    isAwait: boolean;
    awaitContext: boolean;
    yieldContext: boolean;
    functionDepth: number;
  }> = [];

  moduleSyntaxTokens: Array<number> = [];

  // The current position of the tokenizer in the input.
  pos: number = 0;

  // Information about the current token.
  type: TokenType = tt.eof;
  contextualKeyword: ContextualKeyword = ContextualKeyword.NONE;
  start: number = 0;
  end: number = 0;

  isType: boolean = false;
  scopeDepth: number = 0;

  classDepth: number = 0;

  awaitContext: boolean = false;

  yieldContext: boolean = false;

  functionDepth: number = 0;

  /**
   * If the parser is in an error state, then the token is always tt.eof and all functions can
   * keep executing but should be written so they don't get into an infinite loop in this situation.
   *
   * This approach, combined with the ability to snapshot and restore state, allows us to implement
   * backtracking without exceptions and without needing to explicitly propagate error states
   * everywhere.
   */
  error: Error | null = null;

  snapshot(): StateSnapshot {
    return {
      potentialArrowAt: this.potentialArrowAt,
      noAnonFunctionType: this.noAnonFunctionType,
      inDisallowConditionalTypesContext: this.inDisallowConditionalTypesContext,
      tokensLength: this.tokens.length,
      scopesLength: this.scopes.length,
      decoratedClassesLength: this.decoratedClasses.length,
      classesLength: this.classes.length,
      expressionOwnersLength: this.expressionOwners.length,
      awaitYieldDecoratorCandidatesLength: this.awaitYieldDecoratorCandidates.length,
      moduleSyntaxTokensLength: this.moduleSyntaxTokens.length,
      pos: this.pos,
      type: this.type,
      contextualKeyword: this.contextualKeyword,
      start: this.start,
      end: this.end,
      isType: this.isType,
      scopeDepth: this.scopeDepth,
      classDepth: this.classDepth,
      awaitContext: this.awaitContext,
      yieldContext: this.yieldContext,
      functionDepth: this.functionDepth,
      error: this.error,
    };
  }

  restoreFromSnapshot(snapshot: StateSnapshot): void {
    this.potentialArrowAt = snapshot.potentialArrowAt;
    this.noAnonFunctionType = snapshot.noAnonFunctionType;
    this.inDisallowConditionalTypesContext = snapshot.inDisallowConditionalTypesContext;
    this.tokens.length = snapshot.tokensLength;
    this.scopes.length = snapshot.scopesLength;
    this.decoratedClasses.length = snapshot.decoratedClassesLength;
    this.classes.length = snapshot.classesLength;
    this.expressionOwners.length = snapshot.expressionOwnersLength;
    this.awaitYieldDecoratorCandidates.length = snapshot.awaitYieldDecoratorCandidatesLength;
    this.moduleSyntaxTokens.length = snapshot.moduleSyntaxTokensLength;
    this.pos = snapshot.pos;
    this.type = snapshot.type;
    this.contextualKeyword = snapshot.contextualKeyword;
    this.start = snapshot.start;
    this.end = snapshot.end;
    this.isType = snapshot.isType;
    this.scopeDepth = snapshot.scopeDepth;
    this.classDepth = snapshot.classDepth;
    this.awaitContext = snapshot.awaitContext;
    this.yieldContext = snapshot.yieldContext;
    this.functionDepth = snapshot.functionDepth;
    this.error = snapshot.error;
  }

  truncateDecoratedClasses(tokensLength: number): void {
    while (
      this.decoratedClasses.length > 0 &&
      this.decoratedClasses[this.decoratedClasses.length - 1].endToken > tokensLength
    ) {
      this.decoratedClasses.pop();
    }
    while (this.classes.length > 0 && this.classes[this.classes.length - 1].endToken > tokensLength) {
      this.classes.pop();
    }
    this.expressionOwners = this.expressionOwners.filter((owner) => owner.statementEndToken <= tokensLength);
    while (
      this.awaitYieldDecoratorCandidates.length > 0 &&
      this.awaitYieldDecoratorCandidates[this.awaitYieldDecoratorCandidates.length - 1].tokenIndex >= tokensLength
    ) {
      this.awaitYieldDecoratorCandidates.pop();
    }
    while (this.moduleSyntaxTokens.length > 0 && this.moduleSyntaxTokens[this.moduleSyntaxTokens.length - 1] >= tokensLength) {
      this.moduleSyntaxTokens.pop();
    }
  }
}
