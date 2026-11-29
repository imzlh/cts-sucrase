import type {HelperManager} from "../HelperManager";
import type {Options, SucraseContext, TransformFeatureFlags} from "../index";
import type NameManager from "../NameManager";
import type {Token} from "../parser/tokenizer";
import type {Scope} from "../parser/tokenizer/state";
import {ContextualKeyword} from "../parser/tokenizer/keywords";
import {TokenType as tt} from "../parser/tokenizer/types";
import type TokenProcessor from "../TokenProcessor";
import type {MappedCode} from "../TokenProcessor";
import type {DecoratedClass, DecoratedElement} from "../parser/decorators";
import {transformDecoratorClass} from "../util/decoratorClassTransformer";
import {getDecoratorClassNamePlan} from "../util/decoratorClassName";
import {
  createDecoratorExpressionLiftingAnchors,
  emitDecoratorExpressionAnchor,
  type DecoratorExpressionAnchor,
  type DecoratorExpressionLiftingEmitter,
} from "../util/decoratorExpressionLifting";
import {emitDecoratorHelperCode, type DecoratorHelperName} from "../util/decoratorHelpers";
import {findStaticInitializerDirectEval} from "../util/decoratorStaticEval";
import getClassInfo, {type ClassInfo} from "../util/getClassInfo";
import ESMImportTransformer from "./ESMImportTransformer";
import FlowTransformer from "./FlowTransformer";
import JSXTransformer from "./JSXTransformer";
import ReactDisplayNameTransformer from "./ReactDisplayNameTransformer";
import TypeScriptTransformer from "./TypeScriptTransformer";
import {
  createDecoratorLoweringPlans,
  unsupportedDecoratorLoweringError,
  type DecoratorLoweringPlan,
} from "../util/decoratorLowering";
import type {DecoratorLoweringPlans} from "../util/decoratorLowering";

export interface RootTransformerResult {
  code: string;
  mappings: Int32Array | null;
}

interface DecoratorFieldNameCapture {
  element: DecoratedElement;
  index: number;
  site: string;
}

interface DecoratorFieldNameClass {
  classInfo: DecoratedClass;
  fields: Map<number, DecoratorFieldNameCapture>;
}

export default class RootTransformer {
  private jsxTransformer: JSXTransformer | null = null;
  private reactDisplayNameTransformer: ReactDisplayNameTransformer | null = null;
  private typeScriptTransformer: TypeScriptTransformer | null = null;
  private esmImportTransformer: ESMImportTransformer | null = null;
  private flowTransformer: FlowTransformer | null = null;
  private nameManager: NameManager;
  private tokens: TokenProcessor;
  private generatedVariables: Array<string> | null = null;
  private helperManager: HelperManager;
  private decoratorLoweringPlans: DecoratorLoweringPlans;
  private preserveDecorators: boolean;
  private decoratorHelpers: Partial<Record<DecoratorHelperName, string>> = {};
  private decoratorExpressionAnchors = new Map<number, DecoratorExpressionAnchor>();
  private activeDecoratorAnchors = new Set<number>();
  private decoratorSuffixBoundary: number | null = null;
  private decoratorFieldNameCodes = new Map<number, string>();
  private decoratorNameCodes = new Map<number, string>();
  private decoratorNameCaptures = new Map<number, {endToken: number; site: string}>();
  private decoratorNameCaptureEnds = new Map<number, string>();
  private classes: Array<DecoratedClass>;
  private scopes: Array<Scope>;
  private ordinaryDecoratorFieldNames = new Map<number, DecoratorFieldNameClass>();

  constructor(
    sucraseContext: SucraseContext,
    flags: TransformFeatureFlags,
    options: Options,
    preserveDecorators = false,
  ) {
    this.nameManager = sucraseContext.nameManager;
    this.helperManager = sucraseContext.helperManager;
    this.tokens = sucraseContext.tokenProcessor;
    this.classes = sucraseContext.classes;
    this.scopes = sucraseContext.scopes;
    this.decoratorLoweringPlans = createDecoratorLoweringPlans(sucraseContext.decoratedClasses);
    this.preserveDecorators = preserveDecorators;
    if (!preserveDecorators) {
      this.decoratorExpressionAnchors = createDecoratorExpressionLiftingAnchors(
        this.tokens.tokens,
        sucraseContext.expressionOwners,
        sucraseContext.decoratedClasses.filter((info) => info.isExpression).map((info) => ({
          startToken: info.statementStartToken,
          endToken: info.classEndToken,
        })),
        this.tokens.code,
      );
      const namedClasses = new Set(sucraseContext.decoratedClasses);
      for (const info of namedClasses) {
        const name = info.nameContext;
        if (info.nameToken !== null || name?.kind !== "property" || !name.isClassField ||
          this.tokens.tokens[name.startToken].type !== tt.bracketL) continue;
        for (const outer of this.classes) {
          const element = outer.elements.find((member) =>
            member.keyStartToken === name.startToken && member.keyEndToken === name.endToken);
          if (element === undefined || this.decoratorLoweringPlans.byClassToken.has(outer.classToken)) continue;
          let fieldNames = this.ordinaryDecoratorFieldNames.get(outer.classToken);
          if (fieldNames === undefined) {
            fieldNames = {classInfo: outer, fields: new Map()};
            this.ordinaryDecoratorFieldNames.set(outer.classToken, fieldNames);
          }
          if (!fieldNames.fields.has(element.startToken)) {
            fieldNames.fields.set(element.startToken, {
              element, index: fieldNames.fields.size, site: this.nameManager.claimFreeName("_decoratorFieldName"),
            });
          }
          if (outer.nameToken === null) namedClasses.add(outer);
          break;
        }
      }
      for (const info of namedClasses) {
        const namePlan = getDecoratorClassNamePlan(this.tokens.code, this.tokens.tokens, info);
        if (namePlan.kind !== "computed" || namePlan.isClassField) continue;
        const site = this.nameManager.claimFreeName("_decoratorName");
        this.decoratorNameCaptures.set(namePlan.startToken, {endToken: namePlan.endToken, site});
        this.decoratorNameCaptureEnds.set(namePlan.endToken, site);
        this.decoratorNameCodes.set(info.classToken,
          `${this.decoratorHelper("_takeDecoratorName")}(${JSON.stringify(site)})`);
      }
    }
    const isJSXTransformEnabled = flags.isJSXEnabled;
    const isTypeScriptTransformEnabled = flags.isTypeScriptEnabled;
    const isFlowTransformEnabled = flags.isFlowEnabled;

    if (isJSXTransformEnabled) {
      if (options.jsxRuntime !== "preserve") {
        const jsxTransformer = new JSXTransformer(this, this.tokens, null, this.nameManager, options);
        this.jsxTransformer = jsxTransformer;
      }
      const reactDisplayNameTransformer = new ReactDisplayNameTransformer(
        this,
        this.tokens,
        null,
        options,
      );
      this.reactDisplayNameTransformer = reactDisplayNameTransformer;
    }

    if (isTypeScriptTransformEnabled) {
      const typeScriptTransformer = new TypeScriptTransformer(this, this.tokens, false, options);
      this.typeScriptTransformer = typeScriptTransformer;
    }

    if (isTypeScriptTransformEnabled || isFlowTransformEnabled) {
      const esmImportTransformer = new ESMImportTransformer(
        this.tokens,
        this.nameManager,
        this.helperManager,
        null,
        isTypeScriptTransformEnabled,
        isFlowTransformEnabled,
        Boolean(options.keepUnusedImports),
        options,
      );
      this.esmImportTransformer = esmImportTransformer;
    }

    if (isFlowTransformEnabled) {
      const flowTransformer = new FlowTransformer(this, this.tokens, false);
      this.flowTransformer = flowTransformer;
    }
  }

  transform(): RootTransformerResult {
    this.tokens.reset();
    this.processBalancedCode();
    let prefix = "";
    if (this.jsxTransformer !== null) {
      prefix += this.jsxTransformer.getPrefixCode();
    }
    prefix += this.helperManager.emitHelpers();
    if (Object.keys(this.decoratorHelpers).length > 0) {
      prefix += emitDecoratorHelperCode(this.decoratorHelpers);
    }
    const generatedVariables = this.generatedVariables;
    if (generatedVariables !== null) {
      for (let i = 0; i < generatedVariables.length; i++) {
        prefix += ` var ${generatedVariables[i]};`;
      }
    }
    const result = this.tokens.finish();
    let {code} = result;
    if (code.length >= 2 && code.charCodeAt(0) === 35 && code.charCodeAt(1) === 33) {
      let newlineIndex = code.indexOf("\n");
      if (newlineIndex === -1) {
        newlineIndex = code.length;
        code += "\n";
      }
      return {
        code: code.slice(0, newlineIndex + 1) + prefix + code.slice(newlineIndex + 1),
        mappings: result.mappings === null ? null : this.shiftMappings(result.mappings, prefix.length),
      };
    } else {
      return {
        code: prefix + code,
        mappings: prefix.length === 0 || result.mappings === null
          ? result.mappings
          : this.shiftMappings(result.mappings, prefix.length),
      };
    }
  }

  processBalancedCode(): void {
    let braceDepth = 0;
    let parenDepth = 0;
    const tokenList = this.tokens.tokens;
    while (!this.tokens.isAtEnd()) {
      const tokenType = tokenList[this.tokens.currentIndex()].type;
      if (tokenType === tt.braceL || tokenType === tt.dollarBraceL) {
        braceDepth++;
      } else if (tokenType === tt.braceR) {
        if (braceDepth === 0) {
          return;
        }
        braceDepth--;
      }
      if (tokenType === tt.parenL) {
        parenDepth++;
      } else if (tokenType === tt.parenR) {
        if (parenDepth === 0) {
          return;
        }
        parenDepth--;
      }
      this.processToken();
    }
  }

  processToken(): void {
    const tokenList = this.tokens.tokens;
    const tokenIndex = this.tokens.currentIndex();
    this.flushDecoratorSuffixes(tokenIndex);
    const token = tokenList[tokenIndex];
    const tokenType = token.type;
    const nameCapture = this.decoratorNameCaptures.get(tokenIndex);
    if (nameCapture !== undefined) {
      this.tokens.appendCode(`${this.decoratorHelper("_captureDecoratorName")}((`);
    }
    const anchor = this.decoratorExpressionAnchors.get(tokenIndex);
    if (anchor !== undefined && !this.activeDecoratorAnchors.has(tokenIndex)) {
      this.processDecoratorExpressionAnchor(anchor);
      return;
    }
    if (!this.preserveDecorators) {
      const decoratorPlan = this.decoratorLoweringPlans.byStartToken.get(this.tokens.currentIndex());
      if (decoratorPlan !== undefined) {
        this.processDecoratedClass(decoratorPlan);
        return;
      }
    }
    if (tokenType === tt._class) {
      this.processClass();
      return;
    }
    const jsxTransformer = this.jsxTransformer;
    if (jsxTransformer !== null && tokenType === tt.jsxTagStart) {
      jsxTransformer.processJSXTag();
      return;
    }
    const reactDisplayNameTransformer = this.reactDisplayNameTransformer;
    if (reactDisplayNameTransformer !== null &&
        tokenType === tt.name &&
        reactDisplayNameTransformer.process()) return;
    const typeScriptTransformer = this.typeScriptTransformer;
    if (typeScriptTransformer !== null &&
        shouldTryTypeScriptTransform(token, tokenType) &&
        typeScriptTransformer.process()) return;
    const esmImportTransformer = this.esmImportTransformer;
    if (esmImportTransformer !== null &&
        (tokenType === tt._import || tokenType === tt._export) &&
        esmImportTransformer.process()) return;
    const flowTransformer = this.flowTransformer;
    if (flowTransformer !== null &&
        shouldTryFlowTransform(token, tokenType) &&
        flowTransformer.process()) return;
    this.tokens.copyToken();
  }

  processNamedClass(): string {
    const tokenList = this.tokens.tokens;
    const tokenIndex = this.tokens.currentIndex();
    const nameToken = tokenList[tokenIndex + 1];
    if (tokenList[tokenIndex].type !== tt._class || nameToken.type !== tt.name) {
      throw new Error("Expected identifier for exported class name.");
    }
    const name = this.tokens.identifierNameForToken(nameToken);
    this.processClass();
    return name;
  }

  processClass(): void {
    const decoratorPlan = this.decoratorLoweringPlans.byClassToken.get(this.tokens.currentIndex());
    if (decoratorPlan !== undefined) {
      if (!this.preserveDecorators) {
        this.processDecoratedClass(decoratorPlan);
        return;
      }
      this.processPreservedDecoratedClass();
      return;
    }
    const classInfo = getClassInfo(this, this.tokens, this.nameManager, true);
    const fieldNames = this.ordinaryDecoratorFieldNames.get(this.tokens.currentIndex());
    const needsCommaExpression =
      (classInfo.headerInfo.isExpression || !classInfo.headerInfo.className) &&
      classInfo.staticInitializerNames.length + classInfo.instanceInitializerNames.length > 0;

    let className = classInfo.headerInfo.className;
    const needsInternalName = fieldNames !== undefined && className === null;
    if (needsInternalName) className = this.nameManager.claimFreeName("_class");
    if (needsCommaExpression) {
      className = this.nameManager.claimFreeName("_class");
      const generatedVariables = this.generatedVariables ??= [];
      generatedVariables[generatedVariables.length] = className;
      this.tokens.appendCode(` (${className} =`);
    }

    const tokenList = this.tokens.tokens;
    const classToken = tokenList[this.tokens.currentIndex()];
    const contextId = classToken.contextId;
    if (contextId == null) {
      throw new Error("Expected class to have a context ID.");
    }
    this.tokens.copyExpectedToken(tt._class);
    if (needsInternalName) this.tokens.appendCode(` ${className}`);
    while (tokenList[this.tokens.currentIndex()].type !== tt.braceL ||
           tokenList[this.tokens.currentIndex()].contextId !== contextId) {
      this.processToken();
    }

    let classPrefix = "";
    if (fieldNames !== undefined) {
      classPrefix = `static{${this.decoratorHelper("_registerDecoratorClass")}(this);`;
      if (needsInternalName) {
        const classRecord = fieldNames.classInfo;
        const namePlan = getDecoratorClassNamePlan(this.tokens.code, this.tokens.tokens, classRecord);
        const nameCode = this.decoratorFieldNameCodes.get(classRecord.classToken) ??
          this.decoratorNameCodes.get(classRecord.classToken) ??
          (namePlan.kind === "static" ? namePlan.nameCode : '""');
        const forceComputedName = namePlan.kind === "computed";
        classPrefix += `${this.decoratorHelper("_setAnonymousDecoratorClassName")}(this,${nameCode},${forceComputedName});`;
      }
      classPrefix += "}";
    }
    this.processClassBody(classInfo, className, classPrefix, fieldNames?.fields);

    if (needsCommaExpression) {
      let staticInitializerCode = "";
      for (let i = 0; i < classInfo.staticInitializerNames.length; i++) {
        staticInitializerCode += `${className!}.${classInfo.staticInitializerNames[i]}(), `;
      }
      this.tokens.appendCode(
        `, ${staticInitializerCode}${className!})`,
      );
    } else if (classInfo.staticInitializerNames.length > 0) {
      let staticInitializerCode = " ";
      for (let i = 0; i < classInfo.staticInitializerNames.length; i++) {
        staticInitializerCode += `${className!}.${classInfo.staticInitializerNames[i]}(); `;
      }
      this.tokens.appendCode(staticInitializerCode);
    }

  }

  private decoratorHelper(name: DecoratorHelperName): string {
    return this.decoratorHelpers[name] ??=
      this.nameManager.claimFreeName(name);
  }

  private captureTransformedCode(startToken: number, endToken: number): MappedCode {
    const boundary = this.decoratorSuffixBoundary;
    this.decoratorSuffixBoundary = null;
    try {
      return this.tokens.captureCode(startToken, endToken, () => {
        while (this.tokens.currentIndex() < endToken) this.processToken();
        this.flushDecoratorSuffixes(endToken);
      });
    } finally {
      this.decoratorSuffixBoundary = boundary;
    }
  }

  private flushDecoratorSuffixes(boundary: number): void {
    if (this.decoratorSuffixBoundary === boundary) return;
    const nameSite = this.decoratorNameCaptureEnds.get(boundary);
    if (nameSite !== undefined) this.tokens.appendCode(`),${JSON.stringify(nameSite)})`);
    this.decoratorSuffixBoundary = boundary;
  }

  private withDecoratorFieldNameScope<Value>(
    element: DecoratedElement,
    keyCode: string,
    process: () => Value,
  ): Value {
    const savedNames = this.decoratorFieldNameCodes;
    this.decoratorFieldNameCodes = new Map(savedNames);
    for (const classInfo of this.classes) {
      const name = classInfo.nameContext;
      if (name?.kind === "property" && name.isClassField &&
        name.startToken === element.keyStartToken && name.endToken === element.keyEndToken) {
        this.decoratorFieldNameCodes.set(classInfo.classToken, keyCode);
      }
    }
    try {
      return process();
    } finally {
      this.decoratorFieldNameCodes = savedNames;
    }
  }

  private processDecoratorExpressionAnchor(anchor: DecoratorExpressionAnchor): void {
    this.activeDecoratorAnchors.add(anchor.startToken);
    let fragments: Array<string | MappedCode>;
    try {
      const emitter: DecoratorExpressionLiftingEmitter<MappedCode> = {
        capture: (start, end) => this.captureTransformedCode(start, end),
        tokenText: (index) => this.tokens.rawCodeForToken(this.tokens.tokens[index]),
        claimName: (hint) => this.nameManager.claimFreeName(hint),
        emitTarget: (target, resultName) => {
          const plan = this.decoratorLoweringPlans.byStartToken.get(target.startToken);
          if (plan === undefined) throw new Error("Missing decorated class expression target.");
          return this.decoratedClassCode(plan, resultName);
        },
        invoke: (callee, receiver, args) => {
          const output: Array<string | MappedCode> = [
            `${this.decoratorHelper("_applyDecorator")}(`, ...callee, ",", ...receiver, ",[",
          ];
          for (let index = 0; index < args.length; index++) {
            if (index > 0) output.push(",");
            output.push(...args[index]);
          }
          output.push("])");
          return output;
        },
        invokeArray: (callee, receiver, args) => [
          `${this.decoratorHelper("_applyDecorator")}(`, ...callee, ",", ...receiver, ",", ...args, ")",
        ],
        constructArray: (callee, args) => [
          `${this.decoratorHelper("_constructDecorator")}(`, ...callee, ",", ...args, ")",
        ],
        appendArguments: (target, values) => [
          `${this.decoratorHelper("_appendDecoratorArguments")}(`, ...target, ",", ...values, ")",
        ],
        toPropertyKey: (value) => [
          `${this.decoratorHelper("_toDecoratorPropertyKey")}(`, ...value, ")",
        ],
        directEval: (args) => ["eval(", ...args.flatMap((argument, index) =>
          index === 0 ? argument : [",", ...argument],
        ), ")"],
      };
      fragments = emitDecoratorExpressionAnchor(anchor, emitter);
    } finally {
      this.activeDecoratorAnchors.delete(anchor.startToken);
    }
    this.tokens.removeInitialToken();
    while (this.tokens.currentIndex() < anchor.endToken) this.tokens.removeToken();
    for (const fragment of fragments) {
      if (typeof fragment === "string") this.tokens.appendCode(fragment);
      else this.tokens.appendMappedCode(fragment);
    }
  }

  private decoratedClassCode(
    plan: DecoratorLoweringPlan,
    resultName?: string,
  ): Array<string | MappedCode> {
    const info = plan.decoratedClass;
    if (info.isDeclare) {
      return [];
    }
    const staticEval = findStaticInitializerDirectEval(
      this.tokens.code, this.tokens.tokens, this.scopes, this.classes, info,
    );
    if (staticEval !== null) {
      throw unsupportedDecoratorLoweringError(plan,
        `direct eval in a static initializer at offset ${this.tokens.tokens[staticEval].start} is unsupported`);
    }
    for (const member of plan.decoratedElements) {
      if (member.element.kind === "constructor" || member.element.kind === "static-block" ||
        member.element.kind === "invalid") {
        const record = member.decorators[0];
        const target = member.element.kind === "static-block" ? "a static block" : "a constructor";
        const error = new SyntaxError(`Standard decorators cannot decorate ${target}.`) as
          SyntaxError & {pos: number; loc: {line: number; column: number}};
        const before = this.tokens.code.slice(0, record.start);
        const lines = before.split(/\r\n|\r|\n/);
        error.pos = record.start;
        error.loc = {line: lines.length, column: lines[lines.length - 1].length};
        error.message += ` (${error.loc.line}:${error.loc.column + 1})`;
        throw error;
      }
    }
    let constructorInfo: ClassInfo | null = null;
    if (plan.elements.some(({element}) => element.kind === "constructor" && element.hasParameterProperties)) {
      this.tokens.captureCode(info.classToken, info.classEndToken, () => {
        constructorInfo = getClassInfo(this, this.tokens, this.nameManager, true);
        while (this.tokens.currentIndex() < info.classEndToken) this.tokens.nextToken();
      });
    }
    const namePlan = getDecoratorClassNamePlan(this.tokens.code, this.tokens.tokens, info);
    return transformDecoratorClass(plan, {
      tokens: this.tokens,
      nameManager: this.nameManager,
      helper: (name) => this.decoratorHelper(name),
      capture: (start, end) => this.captureTransformedCode(start, end),
      fieldNameScope: (element, keyCode, process) =>
        this.withDecoratorFieldNameScope(element, keyCode, process),
      classNameCode: () => this.decoratorFieldNameCodes.get(info.classToken) ??
        this.decoratorNameCodes.get(info.classToken) ??
        (namePlan.kind === "static" ? namePlan.nameCode : '""'),
    }, constructorInfo, resultName);
  }

  private processDecoratedClass(plan: DecoratorLoweringPlan): void {
    const info = plan.decoratedClass;
    const startToken = this.tokens.currentIndex();
    const fragments = this.decoratedClassCode(plan);
    this.tokens.removeInitialToken();
    while (this.tokens.currentIndex() < info.statementEndToken) this.tokens.removeToken();
    for (const fragment of fragments) {
      if (typeof fragment === "string") this.tokens.appendCode(fragment);
      else this.tokens.appendMappedCode(fragment);
    }
    if (startToken >= info.statementEndToken) {
      throw unsupportedDecoratorLoweringError(plan, "invalid decorated class token range");
    }
  }

  private processPreservedDecoratedClass(): void {
    const tokenList = this.tokens.tokens;
    const classToken = tokenList[this.tokens.currentIndex()];
    const classInfo = getClassInfo(this, this.tokens, this.nameManager, true);
    const classContextId = classToken.contextId;
    if (classContextId == null) {
      throw new Error("Expected class to have a context ID.");
    }
    this.tokens.copyExpectedToken(tt._class);
    while (
      tokenList[this.tokens.currentIndex()].type !== tt.braceL ||
      tokenList[this.tokens.currentIndex()].contextId !== classContextId
    ) {
      this.processToken();
    }
    this.processClassBody(classInfo, classInfo.headerInfo.className);
  }

  processClassBody(
    classInfo: ClassInfo,
    className: string | null,
    classPrefix = "",
    fieldNames?: Map<number, DecoratorFieldNameCapture>,
  ): void {
    const {
      headerInfo,
      constructorInsertPos,
      constructorInitializerStatements,
      fields,
      instanceInitializerNames,
      rangesToRemove,
      typeOnlyFieldEnds,
    } = classInfo;
    let fieldIndex = 0;
    let rangeToRemoveIndex = 0;
    let typeOnlyFieldEndIndex = 0;
    const tokenList = this.tokens.tokens;
    const classContextId = tokenList[this.tokens.currentIndex()].contextId;
    if (classContextId == null) {
      throw new Error("Expected non-null context ID on class.");
    }
    this.tokens.copyExpectedToken(tt.braceL);
    this.tokens.appendCode(classPrefix);

    const needsConstructorInit =
      constructorInitializerStatements.length + instanceInitializerNames.length > 0;

    if (constructorInsertPos === null && needsConstructorInit) {
      const constructorInitializersCode = this.makeConstructorInitCode(
        constructorInitializerStatements,
        instanceInitializerNames,
        className!,
      );
      if (headerInfo.hasSuperclass) {
        const argsName = this.nameManager.claimFreeName("args");
        this.tokens.appendCode(
          `constructor(...${argsName}) { super(...${argsName}); ${constructorInitializersCode}; }`,
        );
      } else {
        this.tokens.appendCode(`constructor() { ${constructorInitializersCode}; }`);
      }
    }

    while (tokenList[this.tokens.currentIndex()].type !== tt.braceR ||
           tokenList[this.tokens.currentIndex()].contextId !== classContextId) {
      const fieldName = fieldNames?.get(this.tokens.currentIndex());
      if (fieldName !== undefined) {
        const {element, index, site} = fieldName;
        const keyStart = element.keyExpressionStartToken!;
        const keyEnd = element.keyExpressionEndToken!;
        const key = this.captureTransformedCode(keyStart, keyEnd);
        this.tokens.appendCode(`static [${this.decoratorHelper("_captureDecoratorFieldName")}(${this.decoratorHelper("_captureDecoratorName")}((`);
        this.tokens.appendMappedCode(key);
        this.tokens.appendCode(`),${JSON.stringify(site)},${element.isStatic}),${index})](){} `);
        const keyCode = `${this.decoratorHelper("_getDecoratorFieldName")}(${className},${index})`;
        this.withDecoratorFieldNameScope(element, keyCode, () => {
          while (this.tokens.currentIndex() < keyStart) this.processToken();
          while (this.tokens.currentIndex() < keyEnd) this.tokens.removeToken();
          this.tokens.appendCode(`${this.decoratorHelper("_takeDecoratorName")}(${JSON.stringify(site)})`);
          while (this.tokens.currentIndex() < element.endToken) this.processToken();
        });
        continue;
      }
      // A stripped `!`/type annotation left this position as the boundary of a bare
      // no-initializer field (see getClassInfo's typeOnlyFieldEnds). Insert the real
      // terminator here, before whatever token comes next gets processed, so the field
      // can't be parsed together with the next class element.
      if (
        typeOnlyFieldEndIndex < typeOnlyFieldEnds.length &&
        this.tokens.currentIndex() === typeOnlyFieldEnds[typeOnlyFieldEndIndex]
      ) {
        this.tokens.appendCode(";");
        typeOnlyFieldEndIndex++;
      }
      if (fieldIndex < fields.length && this.tokens.currentIndex() === fields[fieldIndex].start) {
        let needsCloseBrace = false;
        const tokenType = tokenList[this.tokens.currentIndex()].type;
        if (tokenType === tt.bracketL) {
          this.tokens.copyTokenWithPrefix(`${fields[fieldIndex].initializerName}() {this`);
        } else if (tokenType === tt.string || tokenType === tt.num) {
          this.tokens.copyTokenWithPrefix(`${fields[fieldIndex].initializerName}() {this[`);
          needsCloseBrace = true;
        } else {
          this.tokens.copyTokenWithPrefix(`${fields[fieldIndex].initializerName}() {this.`);
        }
        while (this.tokens.currentIndex() < fields[fieldIndex].end) {
          if (needsCloseBrace && this.tokens.currentIndex() === fields[fieldIndex].equalsIndex) {
            this.tokens.appendCode("]");
          }
          this.processToken();
        }
        this.tokens.appendCode("}");
        fieldIndex++;
      } else if (
        rangeToRemoveIndex < rangesToRemove.length &&
        this.tokens.currentIndex() >= rangesToRemove[rangeToRemoveIndex].start
      ) {
        if (this.tokens.currentIndex() < rangesToRemove[rangeToRemoveIndex].end) {
          this.tokens.removeInitialToken();
        }
        while (this.tokens.currentIndex() < rangesToRemove[rangeToRemoveIndex].end) {
          this.tokens.removeToken();
        }
        rangeToRemoveIndex++;
      } else if (this.tokens.currentIndex() === constructorInsertPos) {
        this.tokens.copyToken();
        if (needsConstructorInit) {
          this.tokens.appendCode(
            `;${this.makeConstructorInitCode(
              constructorInitializerStatements,
              instanceInitializerNames,
              className!,
            )};`,
          );
        }
        this.processToken();
      } else {
        this.processToken();
      }
    }
    this.tokens.copyExpectedToken(tt.braceR);
  }

  makeConstructorInitCode(
    constructorInitializerStatements: Array<string>,
    instanceInitializerNames: Array<string>,
    className: string,
  ): string {
    let result = "";
    for (let i = 0; i < constructorInitializerStatements.length; i++) {
      if (result) {
        result += ";";
      }
      result += constructorInitializerStatements[i];
    }
    for (let i = 0; i < instanceInitializerNames.length; i++) {
      if (result) {
        result += ";";
      }
      result += `${className}.prototype.${instanceInitializerNames[i]}.call(this)`;
    }
    return result;
  }

  processPossibleArrowParamEnd(): boolean {
    const tokenList = this.tokens.tokens;
    const tokenIndex = this.tokens.currentIndex();
    if (tokenList[tokenIndex].type === tt.parenR &&
        tokenList[tokenIndex + 1].type === tt.colon &&
        tokenList[tokenIndex + 1].isType) {
      let nextNonTypeIndex = tokenIndex + 1;
      while (tokenList[nextNonTypeIndex].isType) {
        nextNonTypeIndex++;
      }
      if (tokenList[nextNonTypeIndex].type === tt.arrow) {
        this.tokens.removeInitialToken();
        while (this.tokens.currentIndex() < nextNonTypeIndex) {
          this.tokens.removeToken();
        }
        this.tokens.replaceTokenTrimmingLeftWhitespace(") =>");
        return true;
      }
    }
    return false;
  }

  processPossibleAsyncArrowWithTypeParams(): boolean {
    const tokenList = this.tokens.tokens;
    const tokenIndex = this.tokens.currentIndex();
    const token = tokenList[tokenIndex];
    if (token.type !== tt._async &&
        !(token.type === tt.name && token.contextualKeyword === ContextualKeyword._async)) {
      return false;
    }
    const nextToken = tokenList[tokenIndex + 1];
    if (nextToken.type !== tt.lessThan || !nextToken.isType) {
      return false;
    }

    let nextNonTypeIndex = tokenIndex + 1;
    while (tokenList[nextNonTypeIndex].isType) {
      nextNonTypeIndex++;
    }
    if (tokenList[nextNonTypeIndex].type === tt.parenL) {
      this.tokens.replaceToken("async (");
      this.tokens.removeInitialToken();
      while (this.tokens.currentIndex() < nextNonTypeIndex) {
        this.tokens.removeToken();
      }
      this.tokens.removeToken();
      this.processBalancedCode();
      this.processToken();
      return true;
    }
    return false;
  }

  processPossibleTypeRange(): boolean {
    const tokenList = this.tokens.tokens;
    if (tokenList[this.tokens.currentIndex()].isType) {
      this.tokens.removeInitialToken();
      while (tokenList[this.tokens.currentIndex()].isType) {
        this.tokens.removeToken();
      }
      return true;
    }
    return false;
  }

  shiftMappings(
    mappings: Int32Array,
    prefixLength: number,
  ): Int32Array {
    for (let i = 0; i < mappings.length; i++) {
      const mapping = mappings[i];
      if (mapping !== 0) {
        mappings[i] = mapping + prefixLength;
      }
    }
    return mappings;
  }
}

function shouldTryTypeScriptTransform(token: Token, tokenType: tt): boolean {
  if (token.isType) {
    return true;
  }
  switch (tokenType) {
    case tt._export:
    case tt.parenR:
    case tt._async:
    case tt._public:
    case tt._protected:
    case tt._private:
    case tt._abstract:
    case tt._readonly:
    case tt._override:
    case tt.nonNullAssertion:
    case tt._enum:
    case tt._const:
      return true;

    case tt.name:
      return token.contextualKeyword === ContextualKeyword._interface ||
        token.contextualKeyword === ContextualKeyword._async;

    default:
      return false;
  }
}

function shouldTryFlowTransform(token: Token, tokenType: tt): boolean {
  if (token.isType) {
    return true;
  }
  switch (tokenType) {
    case tt.parenR:
    case tt._async:
    case tt._enum:
    case tt._export:
      return true;

    case tt.name:
      return token.contextualKeyword === ContextualKeyword._async;

    default:
      return false;
  }
}
