import type {Token} from "../parser/tokenizer";
import {TokenType as tt} from "../parser/tokenizer/types";
import type {DecoratorStaticPrivateReference} from "./decoratorPrivateBindings";

export interface DecoratorPrivateReferenceHelpers {
  privateField: string;
  privateFieldIn: string;
  privateChain: string;
}

export interface DecoratorPrivateReferenceReplacement {
  endToken: number;
  code: string;
}

export interface DecoratorPrivateReferencePlan {
  prefixes: Map<number, Array<string>>;
  replacements: Map<number, DecoratorPrivateReferenceReplacement>;
  suffixes: Map<number, Array<string>>;
}

interface Insertion {
  startToken: number;
  endToken: number;
  code: string;
}

interface MemberReference {
  nameToken: number;
  operatorToken: number;
  rootToken: number;
  cell: string;
}

interface ChainOperation {
  startToken: number;
  endToken: number;
  kind: "property" | "computed" | "private" | "call" | "tag";
  optional: boolean;
  argumentStartToken: number;
}

export function createDecoratorPrivateReferencePlan(
  code: string,
  tokens: Array<Token>,
  references: Map<number, DecoratorStaticPrivateReference>,
  cells: Map<string, string>,
  helpers: DecoratorPrivateReferenceHelpers,
): DecoratorPrivateReferencePlan {
  const plan: DecoratorPrivateReferencePlan = {
    prefixes: new Map(),
    replacements: new Map(),
    suffixes: new Map(),
  };
  const prefixes: Array<Insertion> = [];
  const suffixes: Array<Insertion> = [];
  const matchingTokens = findMatchingTokens(tokens);
  const membersByRoot = new Map<number, Array<MemberReference>>();
  const membersByOperator = new Map<number, MemberReference>();
  for (const [nameToken, reference] of references) {
    if (reference.isDeclaration) {
      continue;
    }
    const cell = cells.get(reference.name);
    if (cell === undefined) {
      continue;
    }
    const operatorToken = nameToken - 2;
    const operator = tokens[operatorToken];
    if (operator?.type === tt.dot || operator?.type === tt.questionDot) {
      if (operator.subscriptStartIndex === null) {
        throw new Error("Expected private member subscript root.");
      }
      const member = {nameToken, operatorToken, rootToken: operator.subscriptStartIndex, cell};
      membersByOperator.set(operatorToken, member);
      const members = membersByRoot.get(member.rootToken);
      if (members) {
        members.push(member);
      } else {
        membersByRoot.set(member.rootToken, [member]);
      }
    } else if (tokens[nameToken + 1]?.type === tt._in) {
      const operator = tokens[nameToken + 1];
      if (operator.rhsEndIndex === null) {
        throw new Error("Expected private brand-check right operand range.");
      }
      plan.replacements.set(nameToken - 1, {
        endToken: nameToken + 2,
        code: `(${helpers.privateFieldIn}(`,
      });
      suffixes.push({
        startToken: nameToken - 1,
        endToken: operator.rhsEndIndex,
        code: `,${cell}))`,
      });
    }
  }

  const handledMembers = new Set<number>();
  const orderedRoots = [...membersByRoot].sort(([left], [right]) => left - right);
  for (const [rootToken, members] of orderedRoots) {
    members.sort((left, right) => left.operatorToken - right.operatorToken);
    const lastMember = members[members.length - 1];
    let hasOptionalPrefix = false;
    for (let tokenIndex = rootToken; tokenIndex <= lastMember.operatorToken; tokenIndex++) {
      const token = tokens[tokenIndex];
      if (token.type === tt.questionDot && token.subscriptStartIndex === rootToken) {
        hasOptionalPrefix = true;
        break;
      }
    }
    if (hasOptionalPrefix && !handledMembers.has(lastMember.operatorToken)) {
      planOptionalChain(
        code, tokens, matchingTokens, rootToken, lastMember.nameToken + 1,
        membersByOperator, helpers, plan, prefixes, suffixes, handledMembers, lastMember,
      );
    }
  }
  for (const [rootToken, members] of orderedRoots) {
    for (const member of members) {
      if (handledMembers.has(member.operatorToken)) continue;
      prefixes.push({
        startToken: rootToken,
        endToken: member.nameToken + 1,
        code: `(${helpers.privateField}(`,
      });
      plan.replacements.set(member.operatorToken, {
        endToken: member.nameToken + 1,
        code: `,${member.cell})).${referenceValueKind(tokens, matchingTokens, member)}`,
      });
    }
  }

  prefixes.sort((left, right) => left.startToken - right.startToken || right.endToken - left.endToken);
  for (const insertion of prefixes) {
    appendInsertion(plan.prefixes, insertion.startToken, insertion.code);
  }
  suffixes.sort((left, right) => left.endToken - right.endToken || right.startToken - left.startToken);
  for (const insertion of suffixes) {
    appendInsertion(plan.suffixes, insertion.endToken, insertion.code);
  }
  return plan;
}

function planOptionalChain(
  code: string,
  tokens: Array<Token>,
  matchingTokens: Map<number, number>,
  rootToken: number,
  endToken: number,
  membersByOperator: Map<number, MemberReference>,
  helpers: DecoratorPrivateReferenceHelpers,
  plan: DecoratorPrivateReferencePlan,
  prefixes: Array<Insertion>,
  suffixes: Array<Insertion>,
  handledMembers: Set<number>,
  terminalMember: MemberReference | null,
): void {
  const operations = getChainOperations(tokens, matchingTokens, rootToken, endToken);
  let firstOperationIndex = operations.findIndex((operation) =>
    operation.optional || membersByOperator.has(operation.startToken));
  if (firstOperationIndex < 0) {
    firstOperationIndex = operations.length - 1;
  }
  const firstOperation = operations[firstOperationIndex];
  if (!firstOperation) throw new Error("Expected private reference chain operation.");
  if (firstOperation.kind === "call" || firstOperation.kind === "tag") {
    planReferenceExpression(
      code, tokens, matchingTokens, rootToken, firstOperation.startToken, membersByOperator,
      helpers, plan, prefixes, suffixes, handledMembers,
    );
  } else {
    insertValueWrapper(tokens, rootToken, firstOperation.startToken, helpers, prefixes, suffixes);
  }
  for (const operation of operations.slice(firstOperationIndex)) {
    const start = `${operation.optional ? ".optional()?" : ""}.`;
    if (operation.kind === "property") {
      const nameToken = tokens[operation.argumentStartToken];
      const name = code.slice(nameToken.start, nameToken.end).replace(
        /\\u(?:\{([\da-f]+)\}|([\da-f]{4}))/gi,
        (_escape, braced, fixed) => String.fromCodePoint(Number.parseInt(braced ?? fixed, 16)),
      );
      plan.replacements.set(operation.startToken, {
        endToken: operation.endToken,
        code: `${start}get(${JSON.stringify(name)})`,
      });
    } else if (operation.kind === "private") {
      const member = membersByOperator.get(operation.startToken);
      const nameToken = tokens[operation.argumentStartToken];
      const name = code.slice(nameToken.start, nameToken.end);
      const access = member
        ? `private(${member.cell})`
        : `access(_value=>_value.#${name},(_value,_next)=>_value.#${name}=_next)`;
      if (member) handledMembers.add(member.operatorToken);
      plan.replacements.set(operation.startToken, {
        endToken: operation.endToken,
        code: `${start}${access}${member && member === terminalMember
          ? `.${referenceValueKind(tokens, matchingTokens, member)}` : ""}`,
      });
    } else if (operation.kind === "computed" || operation.kind === "call") {
      plan.replacements.set(operation.startToken, {
        endToken: operation.argumentStartToken + 1,
        code: `${start}${operation.kind === "computed" ? "get((" : "call("}`,
      });
      if (operation.kind === "computed") {
        plan.replacements.set(operation.endToken - 1, {endToken: operation.endToken, code: "))"});
      }
    } else {
      prefixes.push({startToken: operation.startToken, endToken: operation.endToken, code: `${start}call`});
    }
  }
}

function planReferenceExpression(
  code: string,
  tokens: Array<Token>,
  matchingTokens: Map<number, number>,
  startToken: number,
  endToken: number,
  membersByOperator: Map<number, MemberReference>,
  helpers: DecoratorPrivateReferenceHelpers,
  plan: DecoratorPrivateReferencePlan,
  prefixes: Array<Insertion>,
  suffixes: Array<Insertion>,
  handledMembers: Set<number>,
): void {
  while (isTypeOnlyToken(tokens[startToken])) startToken++;
  while (isTypeOnlyToken(tokens[endToken - 1])) endToken--;
  if (tokens[startToken].type === tt.parenL && matchingTokens.get(startToken) === endToken - 1) {
    prefixes.push({startToken, endToken, code: `(${helpers.privateChain}.group(`});
    planReferenceExpression(
      code, tokens, matchingTokens, startToken + 1, endToken - 1, membersByOperator,
      helpers, plan, prefixes, suffixes, handledMembers,
    );
    suffixes.push({startToken, endToken, code: "))"});
    return;
  }
  const operations = getChainOperations(tokens, matchingTokens, startToken, endToken);
  const lastOperation = operations[operations.length - 1];
  if (lastOperation && lastOperation.endToken === endToken &&
    (lastOperation.kind === "property" || lastOperation.kind === "computed" ||
      lastOperation.kind === "private") &&
    !(tokens[startToken].type === tt._super && operations.length === 1)) {
    planOptionalChain(
      code, tokens, matchingTokens, startToken, endToken, membersByOperator,
      helpers, plan, prefixes, suffixes, handledMembers, null,
    );
  } else {
    insertValueWrapper(tokens, startToken, endToken, helpers, prefixes, suffixes);
  }
}

function insertValueWrapper(
  tokens: Array<Token>,
  startToken: number,
  endToken: number,
  helpers: DecoratorPrivateReferenceHelpers,
  prefixes: Array<Insertion>,
  suffixes: Array<Insertion>,
): void {
  prefixes.push({startToken, endToken, code: `(${helpers.privateChain}((`});
  suffixes.push({
    startToken, endToken, code: tokens[startToken].type === tt._super ? "),this))" : ")))",
  });
}

function getChainOperations(
  tokens: Array<Token>,
  matchingTokens: Map<number, number>,
  rootToken: number,
  endToken: number,
): Array<ChainOperation> {
  const operations: Array<ChainOperation> = [];
  let operationToken = rootToken + 1;
  while (operationToken < endToken && tokens[operationToken].subscriptStartIndex !== rootToken) {
    operationToken++;
  }
  while (operationToken < endToken) {
    if (isTypeOnlyToken(tokens[operationToken])) {
      operationToken++;
      continue;
    }
    if (tokens[operationToken].subscriptStartIndex !== rootToken &&
      tokens[operationToken].type !== tt.backQuote) {
      break;
    }
    const operation = getChainOperation(tokens, matchingTokens, operationToken, rootToken);
    operations.push(operation);
    operationToken = operation.endToken;
  }
  return operations;
}

function getChainOperation(
  tokens: Array<Token>,
  matchingTokens: Map<number, number>,
  startToken: number,
  rootToken: number,
): ChainOperation {
  const token = tokens[startToken];
  if (token.type === tt.backQuote) {
    return {
      startToken,
      endToken: matchingEnd(matchingTokens, startToken),
      kind: "tag",
      optional: false,
      argumentStartToken: startToken,
    };
  }
  if (token.subscriptStartIndex !== rootToken) {
    throw new Error("Expected continuous private optional-chain subscript.");
  }
  const optional = token.type === tt.questionDot;
  let argumentStartToken = optional ? startToken + 1 : startToken;
  while (isTypeOnlyToken(tokens[argumentStartToken])) {
    argumentStartToken++;
  }
  if (tokens[argumentStartToken].type === tt.bracketL ||
    tokens[argumentStartToken].type === tt.parenL) {
    return {
      startToken,
      endToken: matchingEnd(matchingTokens, argumentStartToken),
      kind: tokens[argumentStartToken].type === tt.bracketL ? "computed" : "call",
      optional,
      argumentStartToken,
    };
  }
  if (token.type === tt.dot || optional) {
    argumentStartToken = startToken + 1;
    const isPrivate = tokens[argumentStartToken].type === tt.hash;
    if (isPrivate) {
      argumentStartToken++;
    }
    return {
      startToken,
      endToken: argumentStartToken + 1,
      kind: isPrivate ? "private" : "property",
      optional,
      argumentStartToken,
    };
  }
  throw new Error("Unsupported private optional-chain subscript.");
}

function referenceValueKind(
  tokens: Array<Token>,
  matchingTokens: Map<number, number>,
  member: MemberReference,
): "value" | "invoke" | "optionalInvoke" {
  let startToken = member.rootToken;
  let nextToken = member.nameToken + 1;
  while (tokens[nextToken] && isTypeOnlyToken(tokens[nextToken])) {
    nextToken++;
  }
  while (tokens[nextToken]?.type === tt.parenR && matchingTokens.get(nextToken) === startToken - 1) {
    startToken--;
    nextToken++;
    while (tokens[nextToken] && isTypeOnlyToken(tokens[nextToken])) {
      nextToken++;
    }
  }
  if (tokens[startToken - 1]?.type === tt._new) {
    return "value";
  }
  if (tokens[nextToken]?.type === tt.parenL || tokens[nextToken]?.type === tt.backQuote) {
    return "invoke";
  }
  if (tokens[nextToken]?.type === tt.questionDot) {
    nextToken++;
    while (tokens[nextToken] && isTypeOnlyToken(tokens[nextToken])) {
      nextToken++;
    }
    if (tokens[nextToken]?.type === tt.parenL) {
      return "optionalInvoke";
    }
  }
  return "value";
}

function isTypeOnlyToken(token: Token): boolean {
  return token.isType || token.type === tt.nonNullAssertion;
}

function findMatchingTokens(tokens: Array<Token>): Map<number, number> {
  const matchingTokens = new Map<number, number>();
  const stack: Array<number> = [];
  for (let tokenIndex = 0; tokenIndex < tokens.length; tokenIndex++) {
    const type = tokens[tokenIndex].type;
    if (type === tt.parenL || type === tt.bracketL || type === tt.braceL || type === tt.dollarBraceL) {
      stack.push(tokenIndex);
    } else if (type === tt.parenR || type === tt.bracketR || type === tt.braceR ||
      (type === tt.backQuote && tokens[stack[stack.length - 1]]?.type === tt.backQuote)) {
      const startToken = stack.pop();
      if (startToken !== undefined) {
        matchingTokens.set(startToken, tokenIndex);
        matchingTokens.set(tokenIndex, startToken);
      }
    } else if (type === tt.backQuote) {
      stack.push(tokenIndex);
    }
  }
  return matchingTokens;
}

function matchingEnd(matchingTokens: Map<number, number>, startToken: number): number {
  const endToken = matchingTokens.get(startToken);
  if (endToken === undefined) {
    throw new Error("Expected matching private expression delimiter.");
  }
  return endToken + 1;
}

function appendInsertion(insertions: Map<number, Array<string>>, tokenIndex: number, code: string): void {
  const codes = insertions.get(tokenIndex);
  if (codes) {
    codes.push(code);
  } else {
    insertions.set(tokenIndex, [code]);
  }
}
