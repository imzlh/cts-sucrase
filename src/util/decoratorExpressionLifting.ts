import type {Token} from "../parser/tokenizer";
import {ContextualKeyword} from "../parser/tokenizer/keywords";
import {TokenType as tt} from "../parser/tokenizer/types";

export interface DecoratorExpressionRange {
  startToken: number;
  endToken: number;
}

interface Expression extends DecoratorExpressionRange {
  kind: "opaque" | "target" | "sequence" | "binary" | "conditional" | "unary" |
    "assignment" | "member" | "call" | "construct" | "array" | "object" | "chain";
  children: Array<Expression>;
  operatorToken?: number;
  property?: DecoratorExpressionRange;
  computed?: boolean;
  holes?: Array<boolean>;
  objectProperties?: Array<{
    key: Expression;
    value: Expression;
    computed: boolean;
  }>;
  spread?: boolean;
  chainOperations?: Array<ChainOperation>;
}

interface ChainOperation extends DecoratorExpressionRange {
  kind: "member" | "call";
  optional: boolean;
  computed?: boolean;
  property?: DecoratorExpressionRange;
  children: Array<Expression>;
}

export interface DecoratorExpressionLiftingPlan {
  expression: Expression;
  tokens: ReadonlyArray<Token>;
}

export interface DecoratorExpressionOwner extends DecoratorExpressionRange {
  kind: string;
  statementStartToken: number;
  statementEndToken: number;
  declarationToken?: number;
  bodyStartToken?: number;
  bodyEndToken?: number;
  isSingleStatementBody?: boolean;
  awaitContext?: boolean;
  yieldContext?: boolean;
}

interface DecoratorVariablePart extends DecoratorExpressionRange {
  initializer?: DecoratorExpressionOwner;
  plan?: DecoratorExpressionLiftingPlan;
}

export interface DecoratorExpressionAnchor extends DecoratorExpressionRange {
  kind: string;
  tokens: ReadonlyArray<Token>;
  owners: Array<DecoratorExpressionOwner>;
  targets: Array<DecoratorExpressionRange>;
  plans: Array<DecoratorExpressionLiftingPlan>;
  declarations?: Array<DecoratorVariablePart>;
}

export type DecoratorExpressionCode<Fragment> = Array<string | Fragment>;

export interface DecoratorExpressionLiftingEmitter<Fragment> {
  capture(startToken: number, endToken: number): Fragment;
  tokenText(tokenIndex: number): string;
  claimName(hint: string): string;
  emitTarget(
    target: DecoratorExpressionRange,
    resultName: string,
  ): DecoratorExpressionCode<Fragment>;
  invoke(
    callee: DecoratorExpressionCode<Fragment>,
    receiver: DecoratorExpressionCode<Fragment>,
    args: Array<DecoratorExpressionCode<Fragment>>,
  ): DecoratorExpressionCode<Fragment>;
  invokeArray?(
    callee: DecoratorExpressionCode<Fragment>,
    receiver: DecoratorExpressionCode<Fragment>,
    args: DecoratorExpressionCode<Fragment>,
  ): DecoratorExpressionCode<Fragment>;
  constructArray?(
    callee: DecoratorExpressionCode<Fragment>,
    args: DecoratorExpressionCode<Fragment>,
  ): DecoratorExpressionCode<Fragment>;
  appendArguments?(
    target: DecoratorExpressionCode<Fragment>,
    values: DecoratorExpressionCode<Fragment>,
  ): DecoratorExpressionCode<Fragment>;
  toPropertyKey?(
    value: DecoratorExpressionCode<Fragment>,
  ): DecoratorExpressionCode<Fragment>;
  directEval?(
    args: Array<DecoratorExpressionCode<Fragment>>,
  ): DecoratorExpressionCode<Fragment>;
}

export interface LiftedDecoratorExpression<Fragment> {
  statements: DecoratorExpressionCode<Fragment>;
  expression: DecoratorExpressionCode<Fragment>;
}

export class DecoratorExpressionLiftingError extends Error {
  constructor(readonly tokenIndex: number, reason: string) {
    super(`Cannot lift decorated class expression at token ${tokenIndex}: ${reason}.`);
    this.name = "DecoratorExpressionLiftingError";
  }
}

export function createDecoratorExpressionLiftingAnchors(
  tokens: ReadonlyArray<Token>,
  owners: ReadonlyArray<DecoratorExpressionOwner>,
  targets: ReadonlyArray<DecoratorExpressionRange>,
  source: string,
): Map<number, DecoratorExpressionAnchor> {
  const supported = new Set([
    "expression-statement", "return", "throw", "variable-initializer", "arrow-body",
    "if-test", "while-test", "class-field", "class-key", "class-heritage",
  ]);
  const anchors = new Map<number, DecoratorExpressionAnchor>();
  for (const target of targets) {
    const candidates = owners.filter((owner) => supported.has(owner.kind) &&
      owner.startToken <= target.startToken && owner.endToken >= target.endToken);
    candidates.sort((left, right) =>
      left.endToken - left.startToken - (right.endToken - right.startToken));
    const owner = candidates[0];
    if (owner === undefined) continue;
    const usesExpressionRange = owner.kind === "arrow-body" || owner.kind === "class-field" ||
      owner.kind === "class-key" || owner.kind === "class-heritage";
    const startToken = usesExpressionRange ? owner.startToken : owner.statementStartToken;
    const endToken = usesExpressionRange ? owner.endToken : owner.statementEndToken;
    let anchor = anchors.get(startToken);
    if (anchor === undefined) {
      anchor = {kind: owner.kind, tokens, startToken, endToken, owners: [], targets: [], plans: []};
      anchors.set(startToken, anchor);
    }
    if (anchor.kind !== owner.kind || anchor.endToken !== endToken) {
      throw new DecoratorExpressionLiftingError(startToken, "overlapping expression owners");
    }
    if (!anchor.owners.includes(owner)) anchor.owners.push(owner);
    anchor.targets.push(target);
  }
  for (const anchor of anchors.values()) {
    if (anchor.kind === "variable-initializer") {
      const declarationToken = anchor.owners[0].declarationToken;
      if (declarationToken === undefined) {
        throw new DecoratorExpressionLiftingError(anchor.startToken, "missing variable declaration owner");
      }
      const declarationEnd = tokens[anchor.endToken - 1].type === tt.semi ?
        anchor.endToken - 1 : anchor.endToken;
      anchor.declarations = splitVariableParts(tokens, declarationToken + 1, declarationEnd);
      for (const declaration of anchor.declarations) {
        const initializer = owners.find((owner) => owner.kind === "variable-initializer" &&
          owner.statementStartToken === anchor.startToken &&
          owner.startToken >= declaration.startToken && owner.endToken <= declaration.endToken);
        declaration.initializer = initializer;
        if (initializer === undefined) continue;
        const inside = anchor.targets.filter((target) => target.startToken >= initializer.startToken &&
          target.endToken <= initializer.endToken);
        if (inside.length === 0) continue;
        declaration.plan = createDecoratorExpressionLiftingPlan(tokens, initializer, inside);
        anchor.plans.push(declaration.plan);
      }
    } else {
      if (anchor.kind === "class-key" || anchor.kind === "class-heritage") {
        validateSynchronousClassHeader(tokens, anchor, source);
      }
      anchor.plans.push(createDecoratorExpressionLiftingPlan(tokens, anchor.owners[0], anchor.targets));
    }
  }
  return anchors;
}

function validateSynchronousClassHeader(
  tokens: ReadonlyArray<Token>,
  anchor: DecoratorExpressionAnchor,
  source: string,
): void {
  const pairs = new Map<number, number>();
  const stack: Array<number> = [];
  for (let index = anchor.startToken; index < anchor.endToken; index++) {
    const type = tokens[index].type;
    if (type === tt.parenL || type === tt.bracketL || type === tt.braceL || type === tt.dollarBraceL) {
      stack.push(index);
    } else if (type === tt.parenR || type === tt.bracketR || type === tt.braceR) {
      const open = stack.pop();
      if (open !== undefined) {
        pairs.set(open, index);
        pairs.set(index, open);
      }
    }
  }
  for (let index = anchor.startToken; index < anchor.endToken; index++) {
    const token = tokens[index];
    if (token.scopeDepth !== tokens[anchor.startToken].scopeDepth) continue;
    if (token.type === tt._yield && anchor.owners[0].yieldContext &&
      token.scopeDepth === tokens[anchor.startToken].scopeDepth &&
      tokens[index - 1]?.type !== tt.dot && tokens[index - 1]?.type !== tt.questionDot) {
      throw new DecoratorExpressionLiftingError(index, "yield cannot move into a class-header arrow");
    }
    if (anchor.owners[0].awaitContext && token.contextualKeyword === ContextualKeyword._await &&
      token.identifierRole === null &&
      tokens[index - 1]?.type !== tt.dot && tokens[index - 1]?.type !== tt.questionDot) {
      throw new DecoratorExpressionLiftingError(index, "await cannot move into a class-header arrow");
    }
    if (token.type !== tt.parenL || token.subscriptStartIndex === null) continue;
    let calleeStart = token.subscriptStartIndex;
    let calleeEnd = index;
    while (tokens[calleeStart]?.type === tt.parenL && pairs.get(calleeStart) === calleeEnd - 1) {
      calleeStart++;
      calleeEnd--;
    }
    if (calleeEnd !== calleeStart + 1 || tokens[calleeStart]?.type !== tt.name) continue;
    const callee = tokens[calleeStart];
    const name = source.slice(callee.start, callee.end).replace(/\\u(?:\{([\da-f]+)\}|([\da-f]{4}))/gi,
      (_escape, braced, fixed) => String.fromCodePoint(Number.parseInt(braced ?? fixed, 16)));
    if (name === "eval") {
      throw new DecoratorExpressionLiftingError(index, "direct eval cannot move into a class-header arrow");
    }
  }
}

function splitVariableParts(
  tokens: ReadonlyArray<Token>,
  startToken: number,
  endToken: number,
): Array<DecoratorVariablePart> {
  const parts: Array<DecoratorVariablePart> = [];
  let depth = 0;
  let start = startToken;
  for (let index = startToken; index < endToken; index++) {
    const token = tokens[index];
    if (token.isType) continue;
    if (token.type === tt.parenL || token.type === tt.bracketL || token.type === tt.braceL ||
      token.type === tt.dollarBraceL) depth++;
    else if (token.type === tt.parenR || token.type === tt.bracketR || token.type === tt.braceR) depth--;
    else if (token.type === tt.comma && depth === 0) {
      parts.push({startToken: start, endToken: index});
      start = index + 1;
    }
  }
  parts.push({startToken: start, endToken});
  return parts;
}

export function emitDecoratorExpressionAnchor<Fragment>(
  anchor: DecoratorExpressionAnchor,
  emitter: DecoratorExpressionLiftingEmitter<Fragment>,
): DecoratorExpressionCode<Fragment> {
  const capture = (start: number, end: number): DecoratorExpressionCode<Fragment> =>
    start === end ? [] : [emitter.capture(start, end)];
  if (anchor.kind === "variable-initializer") {
    const declarationToken = anchor.owners[0].declarationToken!;
    const prefix = capture(anchor.startToken, declarationToken + 1);
    const output: DecoratorExpressionCode<Fragment> = [];
    for (const declaration of anchor.declarations!) {
      if (declaration.plan === undefined) {
        output.push(...prefix, " ", ...capture(declaration.startToken, declaration.endToken), ";");
        continue;
      }
      const value = emitDecoratorExpressionLifting(declaration.plan, emitter);
      output.push(...value.statements, ...prefix, " ",
        ...capture(declaration.startToken, declaration.initializer!.startToken),
        "(", ...value.expression, ");");
    }
    return anchor.owners.some((owner) => owner.isSingleStatementBody) ? ["{", ...output, "}"] : output;
  }
  const owner = anchor.owners[0];
  const value = emitDecoratorExpressionLifting(anchor.plans[0], emitter);
  if (anchor.kind === "arrow-body") {
    return ["{", ...value.statements, "return (", ...value.expression, ");}"];
  }
  if (anchor.kind === "class-field") {
    return ["(()=>{", ...value.statements, "return (", ...value.expression, ");})()"];
  }
  if (anchor.kind === "class-key" || anchor.kind === "class-heritage") {
    return ["(()=>{", ...value.statements, "return (", ...value.expression, ");})()"];
  }
  if (anchor.kind === "while-test") {
    if (owner.bodyStartToken === undefined || owner.bodyEndToken === undefined) {
      throw new DecoratorExpressionLiftingError(anchor.startToken, "missing loop body owner");
    }
    return ["while(true){", ...value.statements, "if(!(", ...value.expression,
      "))break;", ...capture(owner.bodyStartToken, owner.bodyEndToken), "}"];
  }
  return ["{", ...value.statements,
    ...capture(anchor.startToken, owner.startToken), "(", ...value.expression, ")",
    ...capture(owner.endToken, anchor.endToken), anchor.kind === "if-test" ? "}" : ";}"];
}

export function createDecoratorExpressionLiftingPlan(
  tokens: ReadonlyArray<Token>,
  range: DecoratorExpressionRange,
  targets: ReadonlyArray<DecoratorExpressionRange>,
): DecoratorExpressionLiftingPlan {
  const parser = new ExpressionParser(tokens, targets);
  return {expression: parser.parse(range), tokens};
}

class ExpressionParser {
  private pairs = new Map<number, number>();
  private targets = new Map<number, DecoratorExpressionRange>();

  constructor(
    private tokens: ReadonlyArray<Token>,
    targets: ReadonlyArray<DecoratorExpressionRange>,
  ) {
    const stack: Array<number> = [];
    for (let index = 0; index < tokens.length; index++) {
      const type = tokens[index].type;
      if (type === tt.parenL || type === tt.bracketL || type === tt.braceL || type === tt.dollarBraceL) {
        stack.push(index);
      } else if (type === tt.parenR || type === tt.bracketR || type === tt.braceR) {
        const start = stack.pop();
        if (start !== undefined) {
          this.pairs.set(start, index);
          this.pairs.set(index, start);
        }
      }
    }
    for (const target of targets) {
      if (target.startToken < 0 || target.endToken <= target.startToken ||
        target.endToken > tokens.length) {
        throw new DecoratorExpressionLiftingError(target.startToken, "invalid target range");
      }
      this.targets.set(target.startToken, target);
    }
  }

  parse(input: DecoratorExpressionRange): Expression {
    const range = this.trim(input);
    const {startToken: start, endToken: end} = range;
    const inside = [...this.targets.values()].filter((target) =>
      target.startToken < end && target.endToken > start,
    );
    if (inside.length === 0) return this.node("opaque", range);
    if (inside.some((target) => target.startToken < start || target.endToken > end)) {
      return this.fail(start, "expression range cuts through a decorated class");
    }
    const target = this.targets.get(start);
    if (target?.endToken === end) return this.node("target", range);
    if (this.tokens[start]?.type === tt.parenL && this.pairs.get(start) === end - 1) {
      return this.parse({startToken: start + 1, endToken: end - 1});
    }
    const top = this.topLevel(range);
    if (top.some((index) => this.tokens[index].type === tt.arrow)) {
      return this.fail(start, "an arrow body needs its own statement anchor");
    }
    const commas = top.filter((index) => this.tokens[index].type === tt.comma);
    if (commas.length > 0) {
      return this.node("sequence", range, this.parts(range, commas).map((part) => this.parse(part)));
    }
    const assignment = top.find((index) => (this.tokens[index].type & tt.IS_ASSIGN) !== 0);
    if (assignment !== undefined) {
      return {
        ...this.node("assignment", range, [
          this.reference({startToken: start, endToken: assignment}),
          this.parse({startToken: assignment + 1, endToken: end}),
        ]),
        operatorToken: assignment,
      };
    }
    if (this.tokens[start].type === tt._yield) {
      const argument = this.tokens[start + 1]?.type === tt.star ? start + 2 : start + 1;
      return {
        ...this.node("unary", range, [this.parse({startToken: argument, endToken: end})]),
        property: {startToken: start, endToken: argument},
      };
    }
    const question = top.find((index) => this.tokens[index].type === tt.question);
    if (question !== undefined) {
      let nested = 0;
      let colon: number | undefined;
      for (const index of top) {
        if (index <= question) continue;
        if (this.tokens[index].type === tt.question) nested++;
        if (this.tokens[index].type === tt.colon && nested-- === 0) {
          colon = index;
          break;
        }
      }
      if (colon === undefined) return this.fail(question, "missing conditional branch");
      return this.node("conditional", range, [
        this.parse({startToken: start, endToken: question}),
        this.parse({startToken: question + 1, endToken: colon}),
        this.parse({startToken: colon + 1, endToken: end}),
      ]);
    }
    let binary: number | undefined;
    let precedence = Number.POSITIVE_INFINITY;
    for (const index of top) {
      const token = this.tokens[index];
      const currentPrecedence = token.type & tt.PRECEDENCE_MASK;
      if (currentPrecedence === 0 || !this.endsOperand(index - 1)) continue;
      if (currentPrecedence < precedence ||
        (currentPrecedence === precedence && !(token.type & tt.IS_RIGHT_ASSOCIATIVE))) {
        binary = index;
        precedence = currentPrecedence;
      }
    }
    if (binary !== undefined) {
      if (this.tokens[binary].type === tt.pipeline) {
        return this.fail(binary, "pipeline expressions need a dedicated emitter");
      }
      return {
        ...this.node("binary", range, [
          this.parse({startToken: start, endToken: binary}),
          this.parse({startToken: binary + 1, endToken: end}),
        ]),
        operatorToken: binary,
      };
    }
    const first = this.tokens[start];
    if (first.type & tt.IS_PREFIX ||
      (first.type === tt.name && first.contextualKeyword === ContextualKeyword._await)) {
      return {
        ...this.node("unary", range, [this.parse({startToken: start + 1, endToken: end})]),
        property: {startToken: start, endToken: start + 1},
      };
    }
    const optional = top.find((index) => this.tokens[index].type === tt.questionDot);
    if (optional !== undefined) {
      return this.chain(range) ?? this.fail(optional, "missing optional chain operations");
    }
    const member = this.member(range);
    if (member !== null) return member;
    const last = this.tokens[end - 1];
    if (last.type === tt.parenR) {
      const open = this.pairs.get(end - 1);
      if (open !== undefined && open > start && this.tokens[open].subscriptStartIndex !== null) {
        return this.call("call", range, start, open);
      }
    }
    if (first.type === tt._new) {
      const open = top.find((index) => index > start + 1 &&
        this.tokens[index].type === tt.parenL && this.pairs.get(index) === end - 1);
      if (open !== undefined && this.pairs.get(open) === end - 1) {
        return this.call("construct", range, start + 1, open);
      }
      return this.node("construct", range, [this.parse({startToken: start + 1, endToken: end})]);
    }
    if (first.type === tt.bracketL && this.pairs.get(start) === end - 1) {
      const inner = {startToken: start + 1, endToken: end - 1};
      const separators = this.topLevel(inner).filter((index) => this.tokens[index].type === tt.comma);
      const parts = this.parts(inner, separators);
      if (parts.at(-1)?.startToken === end - 1) parts.pop();
      return {
        ...this.node("array", range, parts.filter((part) => part.startToken !== part.endToken)
          .map((part) => part.startToken < part.endToken && this.tokens[part.startToken].type === tt.ellipsis
            ? {...this.parse({startToken: part.startToken + 1, endToken: part.endToken}), spread: true}
            : this.parse(part))),
        holes: parts.map((part) => part.startToken === part.endToken),
      };
    }
    if (first.type === tt.braceL && this.pairs.get(start) === end - 1) {
      return this.object(range);
    }
    return this.fail(start, "this expression needs its own scope or evaluation emitter");
  }

  private object(range: DecoratorExpressionRange): Expression {
    const inner = {startToken: range.startToken + 1, endToken: range.endToken - 1};
    const separators = this.topLevel(inner).filter((index) => this.tokens[index].type === tt.comma);
    const parts = this.parts(inner, separators).filter((part) => part.startToken !== part.endToken);
    const properties: Array<{key: Expression; value: Expression; computed: boolean}> = [];
    for (const part of parts) {
      const top = this.topLevel(part);
      if (top.some((index) => this.tokens[index].type === tt.ellipsis)) {
        return this.fail(part.startToken, "object spread needs a property-preserving emitter");
      }
      const colon = top.find((index) => this.tokens[index].type === tt.colon);
      if (colon === undefined) {
        return this.fail(part.startToken, "object methods and shorthand need a property-preserving emitter");
      }
      const keyRange = {startToken: part.startToken, endToken: colon};
      const valueRange = {startToken: colon + 1, endToken: part.endToken};
      const computed = this.tokens[keyRange.startToken].type === tt.bracketL;
      const key = computed
        ? this.parse({startToken: keyRange.startToken + 1, endToken: keyRange.endToken - 1})
        : this.node("opaque", keyRange);
      properties.push({key, value: this.parse(valueRange), computed});
    }
    return {...this.node("object", range), objectProperties: properties};
  }

  reference(input: DecoratorExpressionRange): Expression {
    const range = this.trim(input);
    if (this.tokens[range.startToken].type === tt.parenL &&
      this.pairs.get(range.startToken) === range.endToken - 1) {
      return this.reference({startToken: range.startToken + 1, endToken: range.endToken - 1});
    }
    const first = this.tokens[range.startToken];
    if ((first.type & tt.IS_PREFIX) || first.type === tt._yield ||
      (first.type === tt.name && first.contextualKeyword === ContextualKeyword._await) ||
      this.topLevel(range).some((index) =>
        this.tokens[index].type === tt.comma || this.tokens[index].type === tt.question ||
        (this.tokens[index].type & (tt.IS_ASSIGN | tt.PRECEDENCE_MASK)) !== 0,
      )) {
      return this.parse(range);
    }
    return this.chain(range) ?? this.member(range) ?? this.parse(range);
  }

  private chain(range: DecoratorExpressionRange): Expression | null {
    const {startToken: start, endToken: end} = range;
    const operations = this.topLevel(range).filter((index) =>
      this.tokens[index].subscriptStartIndex === start,
    );
    if (!operations.some((index) => this.tokens[index].type === tt.questionDot)) return null;
    let first = operations[0];
    if (this.tokens[start].type === tt._import && this.tokens[first].type === tt.parenL) {
      first = operations[1];
    }
    const chainOperations: Array<ChainOperation> = [];
    let cursor = first;
    while (cursor < end) {
      if (this.tokens[cursor].isType || this.tokens[cursor].type === tt.nonNullAssertion) {
        cursor++;
        continue;
      }
      const token = this.tokens[cursor];
      if (token.subscriptStartIndex !== start) {
        return this.fail(cursor, "missing continuous optional chain operation");
      }
      const optional = token.type === tt.questionDot;
      let operand = optional ? cursor + 1 : cursor;
      while (this.tokens[operand]?.isType) operand++;
      const operandType = this.tokens[operand]?.type;
      if (operandType === tt.parenL || operandType === tt.bracketL) {
        const close = this.pairs.get(operand);
        if (close === undefined || close >= end) return this.fail(operand, "missing chain delimiter");
        chainOperations.push({
          startToken: cursor, endToken: close + 1,
          kind: operandType === tt.parenL ? "call" : "member",
          optional,
          computed: operandType === tt.bracketL,
          children: operandType === tt.parenL
            ? this.callArguments(operand + 1, close)
            : [this.parse({startToken: operand + 1, endToken: close})],
        });
        cursor = close + 1;
      } else if (token.type === tt.dot || optional) {
        const operationStart = cursor;
        const propertyStart = cursor + 1;
        cursor = propertyStart + (this.tokens[propertyStart].type === tt.hash ? 2 : 1);
        chainOperations.push({
          startToken: operationStart,
          endToken: cursor, kind: "member", optional, computed: false,
          property: {startToken: propertyStart, endToken: cursor}, children: [],
        });
      } else {
        return this.fail(cursor, "unsupported optional chain operation");
      }
    }
    return {
      ...this.node("chain", range, [this.reference({startToken: start, endToken: first})]),
      chainOperations,
    };
  }

  private member(range: DecoratorExpressionRange): Expression | null {
    const {startToken: start, endToken: end} = range;
    if (this.tokens[end - 1].type === tt.bracketR) {
      const open = this.pairs.get(end - 1);
      if (open !== undefined && open > start) {
        return {
          ...this.node("member", range, [
            this.parse({startToken: start, endToken: open}),
            this.parse({startToken: open + 1, endToken: end - 1}),
          ]),
          computed: true,
        };
      }
    }
    const dot = this.tokens[end - 2]?.type === tt.dot ? end - 2 :
      this.tokens[end - 3]?.type === tt.dot && this.tokens[end - 2]?.type === tt.hash ? end - 3 : -1;
    if (dot > start) {
      return {
        ...this.node("member", range, [this.parse({startToken: start, endToken: dot})]),
        property: {startToken: dot + 1, endToken: end},
        computed: false,
      };
    }
    return null;
  }

  private call(
    kind: "call" | "construct",
    range: DecoratorExpressionRange,
    calleeStart: number,
    open: number,
  ): Expression {
    if (kind === "call" && open === calleeStart + 1 && this.tokens[calleeStart].type === tt._import) {
      return this.fail(open, "decorated dynamic import arguments need a native import emitter");
    }
    const callee = {startToken: calleeStart, endToken: open};
    return this.node(kind, range, [
      kind === "call" ? this.reference(callee) : this.parse(callee),
      ...this.callArguments(open + 1, range.endToken - 1),
    ]);
  }

  private callArguments(startToken: number, endToken: number): Array<Expression> {
    const args = {startToken, endToken};
    const separators = this.topLevel(args).filter((index) => this.tokens[index].type === tt.comma);
    const parts = this.parts(args, separators);
    if (parts.at(-1)?.startToken === args.endToken) parts.pop();
    return parts.map((part) => part.startToken < part.endToken &&
      this.tokens[part.startToken].type === tt.ellipsis
      ? {...this.parse({startToken: part.startToken + 1, endToken: part.endToken}), spread: true}
      : this.parse(part));
  }

  private topLevel(range: DecoratorExpressionRange): Array<number> {
    const result: Array<number> = [];
    for (let index = range.startToken; index < range.endToken; index++) {
      if (this.tokens[index].isType) continue;
      result.push(index);
      const target = this.targets.get(index);
      if (target !== undefined) {
        index = target.endToken - 1;
      } else {
        const close = this.pairs.get(index);
        if (close !== undefined && close > index) index = close;
      }
    }
    return result;
  }

  private parts(
    range: DecoratorExpressionRange,
    separators: Array<number>,
  ): Array<DecoratorExpressionRange> {
    const result: Array<DecoratorExpressionRange> = [];
    let start = range.startToken;
    for (const separator of separators) {
      result.push({startToken: start, endToken: separator});
      start = separator + 1;
    }
    result.push({startToken: start, endToken: range.endToken});
    return result;
  }

  private endsOperand(index: number): boolean {
    while (index >= 0 && this.tokens[index].isType) index--;
    const token = this.tokens[index];
    if (token === undefined) return false;
    if (token.type === tt.name && token.contextualKeyword === ContextualKeyword._await) return false;
    return token.type === tt.name || token.type === tt.num || token.type === tt.bigint ||
      token.type === tt.decimal || token.type === tt.string || token.type === tt.regexp ||
      token.type === tt.parenR || token.type === tt.bracketR || token.type === tt.braceR ||
      token.type === tt.postIncDec || token.type === tt._this || token.type === tt._super ||
      token.type === tt._null || token.type === tt._true || token.type === tt._false ||
      token.type === tt.backQuote;
  }

  private trim(range: DecoratorExpressionRange): DecoratorExpressionRange {
    let {startToken, endToken} = range;
    while (startToken < endToken && this.tokens[startToken].isType) startToken++;
    while (endToken > startToken && (this.tokens[endToken - 1].isType ||
      this.tokens[endToken - 1].type === tt.nonNullAssertion)) endToken--;
    if (startToken === endToken) this.fail(startToken, "empty expression range");
    return {startToken, endToken};
  }

  private node(
    kind: Expression["kind"],
    range: DecoratorExpressionRange,
    children: Array<Expression> = [],
  ): Expression {
    return {...range, kind, children};
  }

  private fail(tokenIndex: number, reason: string): never {
    throw new DecoratorExpressionLiftingError(tokenIndex, reason);
  }
}

export function emitDecoratorExpressionLifting<Fragment>(
  plan: DecoratorExpressionLiftingPlan,
  emitter: DecoratorExpressionLiftingEmitter<Fragment>,
): LiftedDecoratorExpression<Fragment> {
  return new ExpressionEmitter(plan.tokens, emitter).emit(plan.expression);
}

interface LiftedReference<Fragment> extends LiftedDecoratorExpression<Fragment> {
  receiver: DecoratorExpressionCode<Fragment>;
}

class ExpressionEmitter<Fragment> {
  constructor(
    private tokens: ReadonlyArray<Token>,
    private emitter: DecoratorExpressionLiftingEmitter<Fragment>,
  ) {}

  emit(node: Expression): LiftedDecoratorExpression<Fragment> {
    switch (node.kind) {
      case "opaque": return {statements: [], expression: this.capture(node)};
      case "target": {
        const result = this.emitter.claimName("_classResult");
        return {
          statements: [`let ${result};`, ...this.emitter.emitTarget(node, result)],
          expression: [result],
        };
      }
      case "sequence": {
        const statements: DecoratorExpressionCode<Fragment> = [];
        for (const child of node.children.slice(0, -1)) {
          const value = this.emit(child);
          statements.push(...value.statements, "(", ...value.expression, ");");
        }
        const value = this.emit(node.children[node.children.length - 1]);
        return {statements: [...statements, ...value.statements], expression: ["(0,", ...value.expression, ")"]};
      }
      case "binary": return this.binary(node);
      case "conditional": {
        const condition = this.emit(node.children[0]);
        const consequent = this.emit(node.children[1]);
        const alternate = this.emit(node.children[2]);
        const result = this.emitter.claimName("_conditional");
        return {
          statements: [
            ...condition.statements, `let ${result};if(`, ...condition.expression, ") {",
            ...consequent.statements, ...this.assign(result, consequent.expression),
            "}else{", ...alternate.statements, ...this.assign(result, alternate.expression), "}",
          ],
          expression: [result],
        };
      }
      case "unary": {
        if (this.tokens[node.property!.startToken].type === tt._delete &&
          node.children[0].kind === "chain") {
          return this.chain(node.children[0], "delete");
        }
        const child = node.children[0];
        const value = this.tokens[node.property!.startToken].type === tt._delete && child.kind === "member"
          ? this.reference(child, true) : this.emit(child);
        return {
          statements: value.statements,
          expression: ["(", ...this.capture(node.property!), " (", ...value.expression, "))"],
        };
      }
      case "assignment": return this.assignment(node);
      case "member": return this.reference(node);
      case "call": return this.call(node);
      case "chain": return this.chain(node, "value");
      case "construct": {
        const callee = this.snapshot(this.emit(node.children[0]), "_constructor");
        const argumentsHaveSpread = node.children.slice(1).some((child) => child.spread);
        if (argumentsHaveSpread && this.emitter.constructArray !== undefined) {
          const array = this.argumentsArray(node.children.slice(1));
          return {
            statements: [...callee.statements, ...array.statements],
            expression: this.emitter.constructArray(callee.expression, array.expression),
          };
        }
        if (argumentsHaveSpread) throw new DecoratorExpressionLiftingError(node.startToken, "construct spread requires a construct-array emitter");
        const args = this.arguments(node.children.slice(1));
        return {
          statements: [...callee.statements, ...args.statements],
          expression: ["new (", ...callee.expression, ")(", ...this.join(args.values), ")"],
        };
      }
      case "array": {
        const result = this.emitter.claimName("_array");
        const statements: DecoratorExpressionCode<Fragment> = [`let ${result}=[];`];
        let childIndex = 0;
        for (const hole of node.holes!) {
          if (hole) {
            statements.push(`${result}.length++;`);
            continue;
          }
          const child = node.children[childIndex++];
          const value = this.snapshot(this.emit(child), "_element");
          statements.push(...value.statements);
          if (child.spread) {
            if (this.emitter.appendArguments === undefined) {
              throw new DecoratorExpressionLiftingError(child.startToken, "array spread requires an append-arguments emitter");
            }
            const spreadValues = this.emitter.claimName("_spreadValues");
            statements.push(`const ${spreadValues}=[...`, ...value.expression, "];",
              ...this.emitter.appendArguments([result], [spreadValues]), ";");
          } else {
            statements.push(...this.emitter.appendArguments?.([result], ["[", ...value.expression, "]"]) ??
              [`${result}.push(`, ...value.expression, ")"]);
            statements.push(";");
          }
        }
        return {statements, expression: [result]};
      }
      case "object": return this.object(node);
    }
  }

  private binary(node: Expression): LiftedDecoratorExpression<Fragment> {
    const left = this.snapshot(this.emit(node.children[0]), "_left");
    const right = this.emit(node.children[1]);
    const operator = this.tokens[node.operatorToken!].type;
    if (operator === tt.logicalAND || operator === tt.logicalOR || operator === tt.nullishCoalescing) {
      const result = this.emitter.claimName("_logical");
      const condition = operator === tt.logicalAND ? [result] :
        operator === tt.logicalOR ? [`!${result}`] : [`${result}===null||${result}===void 0`];
      return {
        statements: [
          ...left.statements, `let ${result}=`, ...left.expression, ";if(", ...condition, ") {",
          ...right.statements, ...this.assign(result, right.expression), "}",
        ],
        expression: [result],
      };
    }
    return {
      statements: [...left.statements, ...right.statements],
      expression: ["(", ...left.expression, " ", ...this.captureToken(node.operatorToken!), " (", ...right.expression, "))"],
    };
  }

  private object(node: Expression): LiftedDecoratorExpression<Fragment> {
    const statements: DecoratorExpressionCode<Fragment> = [];
    const properties: DecoratorExpressionCode<Fragment> = ["({"];
    for (const property of node.objectProperties!) {
      let key: LiftedDecoratorExpression<Fragment> = property.computed
        ? this.snapshot(this.emit(property.key), "_objectKey")
        : {statements: [] as DecoratorExpressionCode<Fragment>, expression: this.capture(property.key)};
      if (property.computed) {
        if (this.emitter.toPropertyKey === undefined) {
          throw new DecoratorExpressionLiftingError(property.key.startToken,
            "computed object keys require a property-key emitter");
        }
        const keyName = this.emitter.claimName("_propertyKey");
        key = {
          statements: [...key.statements, `const ${keyName}=`, ...this.emitter.toPropertyKey(key.expression), ";"],
          expression: [keyName],
        };
      }
      const value = this.snapshot(this.emit(property.value), "_objectValue");
      statements.push(...key.statements, ...value.statements);
      if (properties.length > 1) properties.push(",");
      properties.push(property.computed ? "[" : "", ...key.expression,
        property.computed ? "]:" : ":", ...value.expression);
    }
    properties.push("})");
    return {statements, expression: properties};
  }

  private assignment(node: Expression): LiftedDecoratorExpression<Fragment> {
    const reference = this.reference(node.children[0]);
    const right = this.emit(node.children[1]);
    const operator = this.emitter.tokenText(node.operatorToken!);
    if (this.tokens[node.operatorToken!].type === tt.eq) {
      return {
        statements: [...reference.statements, ...right.statements],
        expression: ["(", ...reference.expression, "=(", ...right.expression, "))"],
      };
    }
    const previous = this.snapshot({statements: reference.statements, expression: reference.expression}, "_previous");
    const result = this.emitter.claimName("_assigned");
    if (operator === "&&=" || operator === "||=" || operator === "??=") {
      const condition = operator === "&&=" ? previous.expression :
        operator === "||=" ? ["!", ...previous.expression] :
          [...previous.expression, "===null||", ...previous.expression, "===void 0"];
      return {
        statements: [
          ...previous.statements, `let ${result}=`, ...previous.expression, ";if(", ...condition, ") {",
          ...right.statements, ...this.assign(result, [
            ...reference.expression, "=(", ...right.expression, ")",
          ]), "}",
        ],
        expression: [result],
      };
    }
    const value = this.emitter.claimName("_updated");
    const update: DecoratorExpressionCode<Fragment> = [
      ...previous.expression, " ", operator.slice(0, -1), " (", ...right.expression, ")",
    ];
    return {
      statements: [
        ...previous.statements, ...right.statements, `const ${value}=`, ...update, ";",
        ...reference.expression, `=${value};`,
      ],
      expression: [value],
    };
  }

  private reference(node: Expression, isDeleteTarget = false): LiftedReference<Fragment> {
    if (node.kind === "chain") return this.chain(node, "reference");
    if (node.kind === "member") {
      const baseNode = node.children[0];
      const isSuper = baseNode.endToken === baseNode.startToken + 1 &&
        this.tokens[baseNode.startToken].type === tt._super;
      const receiver = isSuper && !isDeleteTarget
        ? this.snapshot({statements: [], expression: ["this"]}, "_receiver") : undefined;
      const base = isSuper ? {statements: receiver?.statements ?? [], expression: ["super"]} :
        this.snapshot(this.emit(baseNode), "_receiver");
      if (node.computed) {
        const key = this.snapshot(this.emit(node.children[1]), "_key");
        return {
          statements: [...base.statements, ...key.statements],
          expression: [...base.expression, "[", ...key.expression, "]"],
          receiver: isSuper ? receiver?.expression ?? ["this"] : base.expression,
        };
      }
      return {
        statements: base.statements,
        expression: [...base.expression, ".", ...this.capture(node.property!)],
        receiver: isSuper ? receiver?.expression ?? ["this"] : base.expression,
      };
    }
    return {...this.emit(node), receiver: ["void 0"]};
  }

  private chain(node: Expression, mode: "value" | "reference" | "delete"): LiftedReference<Fragment> {
    const result = this.emitter.claimName("_chain");
    const receiver = mode === "reference" ? this.emitter.claimName("_chainReceiver") : undefined;
    const statements: DecoratorExpressionCode<Fragment> = [
      `let ${result}=${mode === "delete" ? "true" : "void 0"};`,
      ...(receiver === undefined ? [] : [`let ${receiver};`]),
    ];
    let current = this.reference(node.children[0]);
    let source: Expression | undefined = node.children[0];
    let branches = 0;
    for (const operation of node.chainOperations!) {
      const isSuper = source !== undefined && source.endToken === source.startToken + 1 &&
        this.tokens[source.startToken].type === tt._super;
      const directEval = operation.kind === "call" && !operation.optional &&
        source !== undefined && this.isDirectEval(source);
      const value = isSuper || (directEval && !operation.children.some((child) => child.spread))
        ? current : this.snapshot(current, "_chainValue");
      statements.push(...value.statements);
      const superReceiver = isSuper && operation.kind === "member"
        ? this.snapshot({statements: [], expression: ["this"]}, "_receiver") : undefined;
      if (superReceiver !== undefined) statements.push(...superReceiver.statements);
      if (operation.optional) {
        statements.push("if(", ...value.expression, "!==null&&", ...value.expression, "!==void 0){");
        branches++;
      }
      if (operation.kind === "member") {
        const base = value.expression;
        if (operation.computed) {
          const key = this.emit(operation.children[0]);
          statements.push(...key.statements);
          current = {
            statements: [], expression: [...base, "[", ...key.expression, "]"],
            receiver: isSuper ? superReceiver!.expression : base,
          };
        } else {
          current = {
            statements: [], expression: [...base, ".", ...this.capture(operation.property!)],
            receiver: isSuper ? superReceiver!.expression : base,
          };
        }
      } else {
        const invocation = this.invoke(
          operation.children, operation.startToken, value.expression, current.receiver, directEval, isSuper,
        );
        statements.push(...invocation.statements);
        current = {...invocation, statements: [], receiver: ["void 0"]};
      }
      source = undefined;
    }
    statements.push(...current.statements,
      ...this.assign(result, mode === "delete" ? ["delete (", ...current.expression, ")"] : current.expression));
    if (receiver !== undefined) statements.push(...this.assign(receiver, current.receiver));
    while (branches-- > 0) statements.push("}");
    return {statements, expression: [result], receiver: receiver === undefined ? ["void 0"] : [receiver]};
  }

  private call(node: Expression): LiftedDecoratorExpression<Fragment> {
    const calleeNode = node.children[0];
    const reference = this.reference(calleeNode);
    const isSuper = calleeNode.endToken === calleeNode.startToken + 1 &&
      this.tokens[calleeNode.startToken].type === tt._super;
    const callee = isSuper ? reference : this.snapshot(reference, "_callee");
    const directEval = this.isDirectEval(calleeNode);
    const argumentsList = node.children.slice(1);
    const invocation = this.invoke(
      argumentsList, node.startToken, callee.expression, reference.receiver, directEval, isSuper,
    );
    return {
      statements: [
        ...(directEval && !argumentsList.some((argument) => argument.spread) ? [] : callee.statements),
        ...invocation.statements,
      ],
      expression: invocation.expression,
    };
  }

  private isDirectEval(node: Expression): boolean {
    if (node.endToken !== node.startToken + 1 || this.tokens[node.startToken].type !== tt.name) return false;
    return this.emitter.tokenText(node.startToken)
      .replace(/\\u(?:\{([\da-f]+)\}|([\da-f]{4}))/gi, (_escape, braced, fixed) =>
        String.fromCodePoint(Number.parseInt(braced ?? fixed, 16)),
      ) === "eval";
  }

  private invoke(
    argumentsList: Array<Expression>,
    tokenIndex: number,
    callee: DecoratorExpressionCode<Fragment>,
    receiver: DecoratorExpressionCode<Fragment>,
    directEval: boolean,
    isSuper: boolean,
  ): LiftedDecoratorExpression<Fragment> {
    const argsHaveSpread = argumentsList.some((child) => child.spread);
    if (argsHaveSpread) {
      if (this.emitter.invokeArray === undefined) {
        throw new DecoratorExpressionLiftingError(tokenIndex, "call spread requires an invoke-array emitter");
      }
      const array = this.argumentsArray(argumentsList);
      return {
        statements: array.statements,
        expression: isSuper ? ["super(...", ...array.expression, ")"] :
          this.emitter.invokeArray(callee, receiver, array.expression),
      };
    }
    const args = this.arguments(argumentsList);
    if (directEval) {
      if (args.spread || this.emitter.directEval === undefined) {
        throw new DecoratorExpressionLiftingError(tokenIndex,
          "direct eval requires a direct-eval emitter and non-spread arguments");
      }
      return {
        statements: args.statements,
        expression: this.emitter.directEval(args.values),
      };
    }
    return {
      statements: args.statements,
      expression: isSuper ? ["super(", ...this.join(args.values), ")"] :
        this.emitter.invoke(callee, receiver, args.values),
    };
  }

  private arguments(nodes: Array<Expression>): {
    statements: DecoratorExpressionCode<Fragment>;
    values: Array<DecoratorExpressionCode<Fragment>>;
    spread: boolean;
  } {
    const statements: DecoratorExpressionCode<Fragment> = [];
    const values: Array<DecoratorExpressionCode<Fragment>> = [];
    let spread = false;
    for (const node of nodes) {
      const value = this.snapshot(this.emit(node), "_argument");
      statements.push(...value.statements);
      values.push(value.expression);
      spread ||= node.spread === true;
    }
    return {statements, values, spread};
  }

  private argumentsArray(
    nodes: Array<Expression>,
  ): {statements: DecoratorExpressionCode<Fragment>; expression: DecoratorExpressionCode<Fragment>} {
    if (this.emitter.appendArguments === undefined) {
      throw new DecoratorExpressionLiftingError(nodes[0]?.startToken ?? 0, "spread requires an append-arguments emitter");
    }
    const name = this.emitter.claimName("_arguments");
    const statements: DecoratorExpressionCode<Fragment> = [`let ${name}=[];`];
    for (const node of nodes) {
      const value = this.snapshot(this.emit(node), "_argument");
      statements.push(...value.statements);
      if (node.spread) {
        const spreadValues = this.emitter.claimName("_spreadValues");
        statements.push(`const ${spreadValues}=[...`, ...value.expression, "];",
          ...this.emitter.appendArguments([name], [spreadValues]), ";");
      } else {
        statements.push(...this.emitter.appendArguments([name], ["[", ...value.expression, "]"]), ";");
      }
    }
    return {statements, expression: [name]};
  }

  private snapshot(
    value: LiftedDecoratorExpression<Fragment>,
    hint: string,
  ): LiftedDecoratorExpression<Fragment> {
    const name = this.emitter.claimName(hint);
    return {
      statements: [...value.statements, `const ${name}=(0,(`, ...value.expression, "));"],
      expression: [name],
    };
  }

  private assign(name: string, expression: DecoratorExpressionCode<Fragment>): DecoratorExpressionCode<Fragment> {
    return [`${name}=(0,(`, ...expression, "));" ];
  }

  private capture(range: DecoratorExpressionRange): DecoratorExpressionCode<Fragment> {
    return [this.emitter.capture(range.startToken, range.endToken)];
  }

  private captureToken(index: number): DecoratorExpressionCode<Fragment> {
    return this.capture({startToken: index, endToken: index + 1});
  }

  private join(expressions: Array<DecoratorExpressionCode<Fragment>>): DecoratorExpressionCode<Fragment> {
    const result: DecoratorExpressionCode<Fragment> = [];
    for (const expression of expressions) {
      if (result.length > 0) result.push(",");
      result.push(...expression);
    }
    return result;
  }
}
