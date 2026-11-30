import type NameManager from "../NameManager";
import type {DecoratedClass, DecoratedElement, DecoratorRecord} from "../parser/decorators";
import {TokenType as tt} from "../parser/tokenizer/types";
import type TokenProcessor from "../TokenProcessor";
import type {MappedCode} from "../TokenProcessor";
import {createElementAccessCode} from "./decoratorElements";
import type {DecoratorHelperName} from "./decoratorHelpers";
import type {DecoratorLoweringPlan} from "./decoratorLowering";
import type {ClassInfo} from "./getClassInfo";
import {getIdentifierName} from "./getLiteralName";

export type DecoratorCode = string | MappedCode;

export interface DecoratorClassTransformContext {
  tokens: TokenProcessor;
  nameManager: NameManager;
  helper(name: DecoratorHelperName): string;
  capture(startToken: number, endToken: number): MappedCode;
  fieldNameScope<Value>(element: DecoratedElement, keyCode: string, process: () => Value): Value;
  classNameCode(info: DecoratedClass): string;
}

export function transformDecoratorClass(
  plan: DecoratorLoweringPlan,
  context: DecoratorClassTransformContext,
  constructorInfo: ClassInfo | null,
  resultName?: string,
): Array<DecoratorCode> {
  const {tokens, nameManager, helper, capture} = context;
  const info = plan.decoratedClass;
  const className = nameManager.claimFreeName("_originalClass");
  const sourceName = info.nameToken === null ? null : tokens.identifierNameAtIndex(info.nameToken);
  const hostName = nameManager.claimFreeName("_staticHost");
  const stateName = nameManager.claimFreeName("_classState");
  const definitionName = nameManager.claimFreeName("_classDefinition");
  const decoratorsName = nameManager.claimFreeName("_classDecorators");
  const inferredName = nameManager.claimFreeName("_inferredName");
  const nameParameter = nameManager.claimFreeName("_className");
  const state = `${helper("_decoratorClassState")}(${className})`;
  const run = helper("_runInitializers");
  const esDecorate = helper("_esDecorate");
  const setName = helper("_setDecoratorFunctionName");
  const captureElement = helper("_captureDecoratorElement");
  const apply = helper("_applyDecorator");
  const fragments: Array<DecoratorCode> = [];
  const classDecorators = decoratorArray(plan.classDecorators, context);
  const members: Array<DecoratorCode> = [];
  const setup: Array<string> = [];
  const applications: Array<{order: number; index: number; code: string}> = [];
  const staticFields: Array<string> = [];
  const hostState = `${helper("_decoratorClassState")}(${hostName})`;
  const appendStaticStep = (expression: string, privateName?: string): void => {
    staticFields.push(`#${privateName ?? nameManager.claimFreeName("_staticStep")}=${expression};`);
  };
  {
    for (let index = 0; index < plan.elements.length; index++) {
      const {element, decorators} = plan.elements[index];
      if (element.isDeclare || element.isAbstract) continue;
      if (element.kind === "constructor") {
        if (constructorInfo?.constructorInsertPos !== null && constructorInfo !== null) {
          const insertion = constructorInfo.constructorInsertPos;
          members.push(capture(element.memberStartToken, insertion + 1));
          members.push(`;${constructorInfo.constructorInitializerStatements.join(";")};`);
          members.push(capture(insertion + 1, element.endToken));
        } else {
          members.push(capture(element.memberStartToken, element.endToken));
        }
        continue;
      }
      const record = `${state}.elements[${index}]`;
      const localRecord = `${stateName}.elements[${index}]`;
      const privateName = element.isPrivate
        ? identifierName(tokens, element.keyEndToken! - 1) : null;
      const modifier = element.isStatic ? "static " : "";
      const emitMarker = (kind: "method" | "getter" | "setter" = "method"): void => {
        members.push(element.kind === "field" || element.kind === "static-block" ? "static " : modifier);
        if (kind === "getter") members.push("get ");
        if (kind === "setter") members.push("set ");
        if (element.isAsync) members.push("async ");
        if (element.isGenerator) members.push("*");
        members.push(`[${captureElement}(`, ...decoratorArray(decorators, context), ",");
        if (element.kind === "static-block") {
          members.push("void 0");
        } else if (privateName !== null) {
          members.push(JSON.stringify(`#${privateName}`));
        } else if (element.isComputed) {
          members.push("(", capture(element.keyExpressionStartToken!, element.keyExpressionEndToken!), ")");
        } else {
          const keyToken = tokens.tokens[element.keyStartToken!];
          members.push(keyToken.type === tt.string || keyToken.type === tt.num
            ? tokens.rawCodeForToken(keyToken) : JSON.stringify(identifierName(tokens, element.keyStartToken!)));
        }
        members.push(`,${index},${element.isStatic && !element.isPrivate && element.kind !== "static-block"})]`);
      };
      if (element.kind === "static-block") {
        emitMarker();
        members.push("()", capture(element.bodyStartToken!, element.bodyEndToken!));
        appendStaticStep(`${apply}(${hostState}.elements[${index}].descriptor.value,this,[])`);
        continue;
      }
      if (element.kind === "field" || element.kind === "accessor") {
        const initializers = `${localRecord}.initializers`;
        const extras = `${localRecord}.extraInitializers`;
        setup.push(`${initializers}=[];${extras}=[];`);
        const isAccessor = element.kind === "accessor";
        const storageName = isAccessor ? nameManager.claimFreeName("_accessorStorage") : null;
        const storage = `this.#${storageName}`;
        if (isAccessor) {
          emitMarker();
          members.push(`(){return ${storage};}`);
          setup.push(
            `${localRecord}.descriptor={get:${localRecord}.descriptor.value,set:function(value){${storage}=value;},enumerable:false,configurable:true};`,
            `${setName}(${localRecord}.descriptor.get,${localRecord}.key,"get");`,
            `${setName}(${localRecord}.descriptor.set,${localRecord}.key,"set");`,
          );
          if (element.isPrivate) {
            members.push(
              `${modifier}get #${privateName}(){return ${apply}(${record}.descriptor.get,this,[]);}`,
              `${modifier}set #${privateName}(value){${apply}(${record}.descriptor.set,this,[value]);}`,
            );
          }
        } else {
          emitMarker();
          members.push("(){}");
        }
        const value: Array<DecoratorCode> = [];
        if (decorators.length > 0) value.push(`${run}(this,${record}.initializers,`);
        const named = element.valueStartToken !== null && isAnonymousInitializer(tokens, element);
        if (named) value.push(`({[${record}.key]:`);
        if (element.valueStartToken === null) value.push("void 0");
        else value.push("(", context.fieldNameScope(element, `${record}.key`, () =>
          capture(element.valueStartToken!, element.valueEndToken!)), ")");
        if (named) value.push(`})[${record}.key]`);
        if (decorators.length > 0) value.push(")");
        if (element.isStatic) {
          members.push(`static [${captureElement}([],void 0,${plan.elements.length + index})](){`);
          if (element.isPrivate || isAccessor) {
            members.push("return ", ...value, ";");
          } else {
            members.push(`${helper("_defineDecoratorProperty")}(this,${record}.key,{enumerable:true,configurable:true,writable:true,value:`,
              ...value, "});");
          }
          members.push("}");
          appendStaticStep(
            `${apply}(${hostState}.elements[${plan.elements.length + index}].descriptor.value,this,[])`,
            isAccessor ? storageName! : element.isPrivate ? privateName! : undefined,
          );
          if (decorators.length > 0) {
            appendStaticStep(`${run}(this,${hostState}.elements[${index}].extraInitializers)`);
          }
        } else {
          if (isAccessor) members.push(`#${storageName}=`);
          else if (element.isPrivate) members.push(`#${privateName}=`);
          else members.push(`#${nameManager.claimFreeName("_field")}=${helper("_defineDecoratorProperty")}(this,${record}.key,{enumerable:true,configurable:true,writable:true,value:`);
          members.push(...value);
          members.push(!isAccessor && !element.isPrivate ? "});" : ";");
          if (decorators.length > 0) {
            members.push(`#${nameManager.claimFreeName("_fieldExtra")}=${run}(this,${record}.extraInitializers);`);
          }
        }
      } else if (element.isPrivate && decorators.length === 0) {
        members.push(capture(element.memberStartToken, element.endToken));
        continue;
      } else {
        const kind = element.kind === "getter" || element.kind === "setter" ? element.kind : "method";
        emitMarker(kind);
        members.push(capture(element.keyEndToken!, element.endToken));
        const descriptorKey = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
        setup.push(`${setName}(${localRecord}.descriptor.${descriptorKey},${localRecord}.key${kind === "method" ? "" : `,${JSON.stringify(kind === "getter" ? "get" : "set")}`});`);
        if (element.isPrivate) {
          if (kind === "method") {
            members.push(`${modifier}get #${privateName}(){return ${record}.descriptor.value;}`);
          } else if (kind === "getter") {
            members.push(`${modifier}get #${privateName}(){return ${apply}(${record}.descriptor.get,this,[]);}`);
          } else {
            members.push(`${modifier}set #${privateName}(value){${apply}(${record}.descriptor.set,this,[value]);}`);
          }
        }
      }
      let application = "";
      if (decorators.length > 0) {
        const access = createElementAccessCode(element, `${localRecord}.key`, privateName);
        const extras = element.kind === "field" || element.kind === "accessor"
          ? `${localRecord}.extraInitializers`
          : `${stateName}.${element.isStatic ? "staticInitializers" : "instanceInitializers"}`;
        application += `${esDecorate}(null,${element.kind === "field" ? "null" : `${localRecord}.descriptor`},${localRecord}.decorators,{kind:${JSON.stringify(element.kind)},name:${localRecord}.key,static:${element.isStatic},private:${element.isPrivate},access:${access},metadata:${stateName}.metadata},${element.kind === "field" || element.kind === "accessor" ? `${localRecord}.initializers` : "null"},${extras});`;
      }
      if (!element.isPrivate && element.kind !== "field") {
        const descriptor = `${localRecord}.descriptor`;
        const definedDescriptor = element.kind === "getter"
          ? `{get:${descriptor}.get,enumerable:false,configurable:true}`
          : element.kind === "setter" ? `{set:${descriptor}.set,enumerable:false,configurable:true}`
            : descriptor;
        application += `${helper("_defineDecoratorProperty")}(${element.isStatic ? `${stateName}.original` : `${stateName}.original.prototype`},${localRecord}.key,${definedDescriptor});`;
      }
      applications.push({
        order: (element.kind === "field" ? 2 : 0) + (element.isStatic ? 0 : 1),
        index,
        code: application,
      });
    }
    const outputName = resultName ?? nameManager.claimFreeName("_classResult");
    if (resultName === undefined) {
      if (info.isExpression) fragments.push("(()=>{");
      fragments.push(`let ${outputName};`);
    }
    fragments.push(`{const ${inferredName}=${context.classNameCode(info)};const ${decoratorsName}=`, ...classDecorators,
      `;{const ${definitionName}=${helper("_decorateClassDefinition")}(${inferredName},${decoratorsName},`,
      `${helper("_registerDecoratorStaticHost")}(class ${hostName} extends ${helper("_decoratorStaticBase")}{`,
      `[${helper("_captureDecoratorOriginal")}(class ${className}`);
    if (info.heritageStartToken !== null) {
      fragments.push(" extends (", capture(info.heritageStartToken, info.heritageEndToken!), ")");
    }
    fragments.push(`{static{const ${stateName}=${helper("_registerDecoratorClass")}(this);`,
      `${stateName}.instanceInitializers=[];${stateName}.staticInitializers=[];${stateName}.classInitializers=[];`,
      ...setup,
      `${stateName}.decorate=(${decoratorsName},${nameParameter})=>{`,
      `${stateName}.metadata=${helper("_createMetadata")}(${info.heritageStartToken === null ? "null" : `${helper("_getDecoratorSuperclass")}(this)`});`);
    applications.sort((left, right) => left.order - right.order || left.index - right.index);
    for (const application of applications) fragments.push(application.code);
    fragments.push(`${stateName}.final=${helper("_decorateClass")}(this,${decoratorsName},{kind:"class",name:${nameParameter},metadata:${stateName}.metadata},${stateName}.classInitializers);`,
      `${stateName}.ready=true;${helper("_defineMetadata")}(${stateName}.final,${stateName}.metadata);};`,
      `${stateName}.initialize=()=>{`,
      `${run}(${stateName}.final,${stateName}.staticInitializers);new ${stateName}.staticHost(${stateName}.final);`,
      `${run}(${stateName}.final,${stateName}.classInitializers);};}`,
      `#${nameManager.claimFreeName("_instanceInit")}=${run}(this,${state}.instanceInitializers);`,
      ...members, "})](){}", ...staticFields, "}));");
    if (sourceName !== null) fragments.push(`const ${sourceName}=${definitionName}.final;`);
    fragments.push(`${helper("_initializeClassDefinition")}(${definitionName});`,
      `${outputName}=${definitionName}.final;}}`);
    if (resultName === undefined) {
      if (info.isExpression) fragments.push(`return ${outputName};})()`);
      else {
        if (info.isExported && !info.isDefaultExport) fragments.push("export ");
        if (sourceName !== null) fragments.push(`let ${sourceName}=${outputName};`);
        if (info.isDefaultExport) fragments.push(`export default ${sourceName ?? outputName};`);
      }
    }
  }
  return fragments;
}

function decoratorArray(
  decorators: ReadonlyArray<DecoratorRecord>,
  context: DecoratorClassTransformContext,
): Array<DecoratorCode> {
  const result: Array<DecoratorCode> = ["["];
  for (let index = 0; index < decorators.length; index++) {
    if (index !== 0) result.push(",");
    result.push(...decoratorExpression(decorators[index], context));
  }
  result.push("]");
  return result;
}

function decoratorExpression(
  record: DecoratorRecord,
  {tokens, nameManager, capture}: DecoratorClassTransformContext,
): Array<DecoratorCode> {
  const tokenList = tokens.tokens;
  let start = record.expressionStartToken;
  let end = record.expressionEndToken;
  while (tokenList[start].type === tt.parenL && tokenList[end - 1].type === tt.parenR &&
    tokenList[start].contextId === tokenList[end - 1].contextId) {
    start++;
    end--;
  }
  let propertyStart = end - 2;
  let isComputed = false;
  if (tokenList[end - 1].type === tt.bracketR) {
    const contextId = tokenList[end - 1].contextId;
    while (propertyStart >= start &&
      (tokenList[propertyStart].type !== tt.bracketL || tokenList[propertyStart].contextId !== contextId)) {
      propertyStart--;
    }
    isComputed = true;
  } else if (tokenList[propertyStart]?.type === tt.hash) propertyStart--;
  let accessStart = propertyStart;
  if (isComputed && tokenList[propertyStart - 1]?.type === tt.questionDot) accessStart--;
  const accessType = tokenList[accessStart]?.type;
  if (propertyStart > start &&
    (accessType === tt.dot || accessType === tt.questionDot || isComputed) &&
    tokenList[accessStart].subscriptStartIndex === start) {
    if (tokenList[start].type === tt._super) {
      return ["{decorator:", capture(start, end), ",receiver:this}"];
    }
    const receiver = nameManager.claimFreeName("_receiver");
    const isOptional = accessType === tt.questionDot;
    if (isComputed) {
      return [
        `(${receiver}=>({decorator:${receiver}${isOptional ? "?." : ""}[`,
        capture(propertyStart + 1, end - 1),
        `],receiver:${receiver}}))(`,
        capture(start, accessStart), ")",
      ];
    }
    return [
      `(${receiver}=>({decorator:${receiver}${isOptional ? "?." : ""}`,
      capture(propertyStart + (accessType === tt.questionDot ? 1 : 0), end),
      `,receiver:${receiver}}))(`,
      capture(start, accessStart), ")",
    ];
  }
  return [capture(record.expressionStartToken, record.expressionEndToken)];
}

function identifierName(tokens: TokenProcessor, index: number): string {
  return getIdentifierName(tokens.code, tokens.tokens[index]);
}

function isAnonymousInitializer(tokens: TokenProcessor, element: DecoratedElement): boolean {
  let start = element.valueStartToken!;
  let end = element.valueEndToken!;
  while (tokens.tokens[start].type === tt.parenL && tokens.tokens[end - 1].type === tt.parenR &&
    tokens.tokens[start].contextId === tokens.tokens[end - 1].contextId) {
    start++;
    end--;
  }
  if (tokens.tokens[start].type === tt._async) start++;
  if (tokens.tokens[start].type === tt._function) {
    start++;
    if (tokens.tokens[start].type === tt.star) start++;
    return tokens.tokens[start].type !== tt.name;
  }
  if (tokens.tokens[start].type === tt._class) {
    return tokens.tokens[start + 1].type !== tt.name;
  }
  for (let index = start; index < end; index++) {
    const token = tokens.tokens[index];
    if (token.type === tt.arrow) return true;
    if (token.type === tt.braceL || token.type === tt.comma) return false;
  }
  return false;
}
