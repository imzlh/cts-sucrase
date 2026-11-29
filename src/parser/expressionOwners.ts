export type ExpressionOwnerKind =
  | "expression-statement"
  | "return"
  | "throw"
  | "variable-initializer"
  | "arrow-body"
  | "if-test"
  | "while-test"
  | "do-test"
  | "for-init"
  | "for-test"
  | "for-update"
  | "for-right"
  | "switch-discriminant"
  | "switch-case"
  | "class-heritage"
  | "class-field"
  | "class-key"
  | "parameter-default";

export interface ExpressionOwner {
  kind: ExpressionOwnerKind;
  startToken: number;
  endToken: number;
  statementStartToken: number;
  statementEndToken: number;
  bindingStartToken?: number;
  bindingEndToken?: number;
  declarationToken?: number;
  isSingleStatementBody?: boolean;
  bodyStartToken?: number;
  bodyEndToken?: number;
  awaitContext?: boolean;
  yieldContext?: boolean;
}
