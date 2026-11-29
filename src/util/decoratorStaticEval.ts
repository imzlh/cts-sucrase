import type {DecoratedClass} from "../parser/decorators";
import type {Token} from "../parser/tokenizer";
import type {Scope} from "../parser/tokenizer/state";
import {TokenType as tt} from "../parser/tokenizer/types";
import {getIdentifierName} from "./getLiteralName";

interface TokenRange {
  startToken: number;
  endToken: number;
}

export function findStaticInitializerDirectEval(
  code: string,
  tokens: Array<Token>,
  scopes: Array<Scope>,
  classes: Array<DecoratedClass>,
  decoratedClass: DecoratedClass,
): number | null {
  const excludedRanges: Array<TokenRange> = [];
  for (const scope of scopes) {
    if (scope.ownsArguments && scope.startTokenIndex > decoratedClass.openBraceToken &&
      scope.endTokenIndex < decoratedClass.classEndToken) {
      excludedRanges.push({startToken: scope.startTokenIndex, endToken: scope.endTokenIndex});
    }
  }
  for (const innerClass of classes) {
    if (innerClass.classToken <= decoratedClass.classToken ||
      innerClass.classEndToken >= decoratedClass.classEndToken) continue;
    for (const element of innerClass.elements) {
      if (element.valueStartToken !== null) {
        excludedRanges.push({startToken: element.valueStartToken, endToken: element.valueEndToken!});
      } else if (element.kind === "static-block") {
        excludedRanges.push({startToken: element.bodyStartToken!, endToken: element.bodyEndToken!});
      }
    }
  }
  excludedRanges.sort((left, right) => left.startToken - right.startToken || right.endToken - left.endToken);
  for (const element of decoratedClass.elements) {
    if (!element.isStatic || element.isDeclare || element.isAbstract) continue;
    const startToken = element.kind === "static-block" ? element.bodyStartToken : element.valueStartToken;
    const endToken = element.kind === "static-block" ? element.bodyEndToken : element.valueEndToken;
    if (startToken === null || endToken === null) continue;
    const evalToken = findDirectEvalCall(code, tokens, startToken, endToken, excludedRanges);
    if (evalToken !== null) return evalToken;
  }
  return null;
}

function findDirectEvalCall(
  code: string,
  tokens: Array<Token>,
  startToken: number,
  endToken: number,
  excludedRanges: Array<TokenRange>,
): number | null {
  const closingParens = new Int32Array(endToken - startToken);
  closingParens.fill(-1);
  const openParens: Array<number> = [];
  for (let index = startToken; index < endToken; index++) {
    if (tokens[index].type === tt.parenL) {
      openParens.push(index);
    } else if (tokens[index].type === tt.parenR) {
      const open = openParens.pop();
      if (open !== undefined) closingParens[open - startToken] = index;
    }
  }
  let excludedIndex = 0;
  let excludedEnd = -1;
  for (let index = startToken; index < endToken; index++) {
    while (excludedIndex < excludedRanges.length && excludedRanges[excludedIndex].startToken <= index) {
      const range = excludedRanges[excludedIndex++];
      if (range.startToken >= startToken && range.endToken <= endToken) {
        excludedEnd = Math.max(excludedEnd, range.endToken);
      }
    }
    if (index < excludedEnd) continue;
    const token = tokens[index];
    if (token.type !== tt.parenL || token.subscriptStartIndex === null) continue;
    const calleeStart = token.subscriptStartIndex;
    if (calleeStart < startToken || tokens[index - 1]?.type === tt.questionDot) continue;
    if (isDirectEvalCallee(code, tokens, closingParens, startToken, calleeStart, index)) {
      let evalToken = calleeStart;
      while (tokens[evalToken].type === tt.parenL) evalToken++;
      while (tokens[evalToken].isType || tokens[evalToken].type === tt.nonNullAssertion) evalToken++;
      return evalToken;
    }
  }
  return null;
}

function isDirectEvalCallee(
  code: string,
  tokens: Array<Token>,
  closingParens: Int32Array,
  rangeStart: number,
  start: number,
  end: number,
): boolean {
  while (start < end && (tokens[start].isType || tokens[start].type === tt.nonNullAssertion)) start++;
  while (end > start && (tokens[end - 1].isType || tokens[end - 1].type === tt.nonNullAssertion)) end--;
  if (start >= end) return false;

  if (tokens[start].type === tt.parenL) {
    const close = closingParens[start - rangeStart];
    return close === end - 1 && isDirectEvalCallee(code, tokens, closingParens, rangeStart, start + 1, close);
  }
  return end === start + 1 && tokens[start].type === tt.name &&
    getIdentifierName(code, tokens[start]) === "eval";
}
