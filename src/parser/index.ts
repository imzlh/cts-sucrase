import type {DecoratedClass} from "./decorators";
import type {ExpressionOwner} from "./expressionOwners";
import type {Token} from "./tokenizer/index";
import type {Scope} from "./tokenizer/state";
import {augmentError, initParser, state} from "./traverser/base";
import {parseFile} from "./traverser/index";

export class File {
  tokens: Array<Token>;
  scopes: Array<Scope>;
  decoratedClasses: Array<DecoratedClass>;
  classes: Array<DecoratedClass>;
  expressionOwners: Array<ExpressionOwner>;

  constructor(
    tokens: Array<Token>,
    scopes: Array<Scope>,
    decoratedClasses: Array<DecoratedClass> = [],
    classes: Array<DecoratedClass> = decoratedClasses,
    expressionOwners: Array<ExpressionOwner> = [],
  ) {
    this.tokens = tokens;
    this.scopes = scopes;
    this.decoratedClasses = decoratedClasses;
    this.classes = classes;
    this.expressionOwners = expressionOwners;
  }
}

export function parse(
  input: string,
  isJSXEnabled: boolean,
  isTypeScriptEnabled: boolean,
  isFlowEnabled: boolean,
): File {
  if (isFlowEnabled && isTypeScriptEnabled) {
    throw new Error("Cannot combine flow and typescript plugins.");
  }
  initParser(input, isJSXEnabled, isTypeScriptEnabled, isFlowEnabled);
  const result = parseFile();
  if (state.error) {
    throw augmentError(state.error);
  }
  return result;
}
