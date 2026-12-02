import assert from "node:assert/strict";
import test from "node:test";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";
import ts from "typescript-5.9-oracle";

const parserPath = fileURLToPath(new URL("../src/parser/index.ts", import.meta.url));
const {outputFiles} = await build({
  entryPoints: [parserPath],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "es2022",
  write: false,
});
const {parse} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

function parseFile(source) {
  return parse(source, false, true, false);
}

function parseDecorated(source) {
  return parseFile(source).decoratedClasses;
}

function getTypeScriptDecoratorDiagnostics(source, codes = [1206, 8038]) {
  const fileName = "/virtual/decorator-oracle.ts";
  const options = {
    experimentalDecorators: false,
    module: ts.ModuleKind.ESNext,
    noEmit: true,
    noLib: true,
    noResolve: true,
    target: ts.ScriptTarget.Latest,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const readFile = host.readFile.bind(host);
  host.getSourceFile = (name, version, ...rest) => name === fileName
    ? ts.createSourceFile(name, source, version, true)
    : getSourceFile(name, version, ...rest);
  host.fileExists = name => name === fileName || fileExists(name);
  host.readFile = name => name === fileName ? source : readFile(name);
  const program = ts.createProgram([fileName], options, host);
  return ts.getPreEmitDiagnostics(program).filter(diagnostic => codes.includes(diagnostic.code));
}

test("records decorated class declarations and members from parser branches", () => {
  const [decoratedClass] = parseDecorated("@sealed class Example { @method async run() {} @field value = 1; }");

  assert.equal(decoratedClass.isExpression, false);
  assert.equal(decoratedClass.nameToken, decoratedClass.classToken + 1);
  assert.equal(decoratedClass.decorators.length, 1);
  assert.deepEqual(decoratedClass.elements.map(({kind}) => kind), ["method", "field"]);
  assert.equal(decoratedClass.elements[0].isAsync, true);
  assert.deepEqual(
    decoratedClass.elements.map(({modifierStartToken, modifierEndToken, keyStartToken}) => [
      modifierStartToken,
      modifierEndToken,
      keyStartToken,
    ]),
    [[7, 8, 8], [15, 15, 15]],
  );
});

test("preserves class expression and export identity", () => {
  const sources = [
    ["const Example = @sealed class {};", {isExpression: true, isExported: false, isDefaultExport: false}],
    ["@sealed export class Example {}", {isExpression: false, isExported: true, isDefaultExport: false}],
    ["export @sealed class Example {}", {isExpression: false, isExported: true, isDefaultExport: false}],
    ["export default @sealed class {};", {isExpression: false, isExported: true, isDefaultExport: true}],
    ["export default @sealed abstract class Example {};", {isExpression: false, isExported: true, isDefaultExport: true}],
  ];

  for (const [source, expected] of sources) {
    const [decoratedClass] = parseDecorated(source);
    assert.ok(decoratedClass, source);
    assert.deepEqual(
      {
        isExpression: decoratedClass.isExpression,
        isExported: decoratedClass.isExported,
        isDefaultExport: decoratedClass.isDefaultExport,
      },
      expected,
      source,
    );
  }
});

test("rejects decorators on non-class TypeScript export forms", () => {
  for (const source of [
    "@sealed export = Example;",
    "@sealed export * from './module';",
    "@sealed export * as module from './module';",
    "@sealed export {Example};",
    "@sealed export type {Example};",
    "@sealed export as namespace Example;",
    "@sealed export default from './module';",
  ]) {
    assert.throws(() => parseFile(source), /Decorators may only decorate class declarations/, source);
  }

  for (const source of [
    "@sealed export class Example {}",
    "export @sealed class Example {}",
    "@sealed export default class Example {}",
    "export default @sealed class Example {}",
  ]) {
    assert.equal(parseDecorated(source).length, 1, source);
  }
});

test("rejects TypeScript-invalid decorator placement around export", () => {
  const cases = [
    ["export @sealed default class Example {}", 1206],
    ["@sealed export @other class Example {}", 8038],
    ["@sealed export default @other class Example {}", 8038],
    ["@sealed export default @other abstract class Example {}", 8038],
  ];

  for (const [source, diagnosticCode] of cases) {
    assert.ok(
      getTypeScriptDecoratorDiagnostics(source).some(diagnostic => diagnostic.code === diagnosticCode),
      `TypeScript 5.9 must report decorator-placement diagnostic ${diagnosticCode}: ${source}`,
    );
    for (const [isTypeScript, isFlow] of [[true, false], [false, false], [false, true]]) {
      assert.throws(() => parse(source, false, isTypeScript, isFlow), SyntaxError, source);
    }
  }

  for (const source of [
    "@sealed export class Example {}",
    "export @sealed class Example {}",
    "@sealed export default class Example {}",
    "export default @sealed class Example {}",
  ]) {
    assert.deepEqual(getTypeScriptDecoratorDiagnostics(source), [], source);
    assert.equal(parseDecorated(source).length, 1, source);
  }
});

test("rejects decorated default-export type declarations before plugin parsing", () => {
  for (const source of [
    "@sealed export default interface Example {}",
    "export default @sealed interface Example {}",
  ]) {
    assert.ok(getTypeScriptDecoratorDiagnostics(source).some(diagnostic => diagnostic.code === 1206), source);
    assert.throws(() => parseFile(source), /Decorators may only decorate class declarations/, source);
  }

  assert.doesNotThrow(() => parseFile("export default interface Example {}"));
});

test("rejects decorated Flow export types and enums without rejecting undecorated declarations", () => {
  const declarations = [
    "type Example = number;",
    "type {Example};",
    "opaque type Example = number;",
    "interface Example {}",
    "enum Example { A }",
  ];

  for (const declaration of declarations) {
    const undecorated = `export ${declaration}`;
    assert.doesNotThrow(() => parse(undecorated, false, false, true), undecorated);
    for (const source of [`@sealed ${undecorated}`, `export @sealed ${declaration}`]) {
      assert.throws(() => parse(source, false, false, true), SyntaxError, source);
    }
  }

  assert.doesNotThrow(() => parse("export default enum Example { A }", false, false, true));
  for (const source of [
    "@sealed export default enum Example { A }",
    "export default @sealed enum Example { A }",
  ]) {
    assert.throws(() => parse(source, false, false, true), SyntaxError, source);
  }
});

test("retains decorator and export metadata in Flow and JavaScript modes", () => {
  for (const source of [
    "@sealed export class Example {}",
    "export @sealed class Example {}",
    "@sealed export default class Example {}",
    "export default @sealed class {}",
    "export class Example { @sealed method() {} }",
  ]) {
    for (const isFlow of [false, true]) {
      const file = parse(source, false, false, isFlow);
      const [decoratedClass] = file.decoratedClasses;
      assert.ok(decoratedClass, source);
      assert.equal(decoratedClass.isExported, true, source);
      assert.equal(decoratedClass.isDefaultExport, source.includes("default"), source);
      assert.equal(
        source.slice(file.tokens[decoratedClass.statementStartToken].start, file.tokens[decoratedClass.statementEndToken - 1].end),
        source,
      );
      assert.equal(decoratedClass.decorators.length, source.includes("method") ? 0 : 1, source);
    }
  }
});

test("retains export, default, and modifier boundaries", () => {
  const fixtures = [
    ["@sealed export class Example {}", {statementStart: "@", exportToken: "export", defaultToken: null, isAbstract: false, isDeclare: false}],
    ["export @sealed class Example {}", {statementStart: "export", exportToken: "export", defaultToken: null, isAbstract: false, isDeclare: false}],
    ["export default @sealed abstract class Example {}", {statementStart: "export", exportToken: "export", defaultToken: "default", isAbstract: true, isDeclare: false}],
    ["@sealed declare class Example {}", {statementStart: "@", exportToken: null, defaultToken: null, isAbstract: false, isDeclare: true}],
    ["@sealed abstract class Example {}", {statementStart: "@", exportToken: null, defaultToken: null, isAbstract: true, isDeclare: false}],
    ["@sealed declare abstract class Example {}", {statementStart: "@", exportToken: null, defaultToken: null, isAbstract: true, isDeclare: true}],
    ["declare class Example { @sealed method() {} }", {statementStart: "declare", exportToken: null, defaultToken: null, isAbstract: false, isDeclare: true}],
    ["declare abstract class Example { @sealed method() {} }", {statementStart: "declare", exportToken: null, defaultToken: null, isAbstract: true, isDeclare: true}],
    ["export declare abstract class Example { @sealed method() {} }", {statementStart: "export", exportToken: "export", defaultToken: null, isAbstract: true, isDeclare: true}],
  ];

  for (const [source, expected] of fixtures) {
    const file = parseFile(source);
    const [decoratedClass] = file.decoratedClasses;
    const tokenText = (tokenIndex) => tokenIndex === null ? null : source.slice(
      file.tokens[tokenIndex].start,
      file.tokens[tokenIndex].end,
    );
    assert.ok(decoratedClass, source);
    assert.deepEqual(
      {
        statementStart: tokenText(decoratedClass.statementStartToken),
        exportToken: tokenText(decoratedClass.exportToken),
        defaultToken: tokenText(decoratedClass.defaultToken),
        isAbstract: decoratedClass.isAbstract,
        isDeclare: decoratedClass.isDeclare,
      },
      expected,
      source,
    );
    assert.equal(tokenText(decoratedClass.modifierStartToken), expected.isAbstract || expected.isDeclare
      ? expected.isDeclare ? "declare" : "abstract"
      : "class");
    assert.equal(decoratedClass.isExported, expected.exportToken !== null, source);
  }
});

test("rejects decorators after TypeScript export class modifiers", () => {
  for (const source of [
    "export declare @sealed class Example {}",
    "export declare abstract @sealed class Example {}",
    "export abstract @sealed class Example {}",
  ]) {
    const oracle = ts.createSourceFile("test.ts", source, ts.ScriptTarget.Latest, true);
    assert.ok(oracle.parseDiagnostics.length > 0, source);
    assert.throws(() => parseFile(source), SyntaxError, source);
  }

  for (const source of [
    "@sealed export declare abstract class Example {}",
    "export @sealed declare abstract class Example {}",
    "export @sealed abstract class Example {}",
  ]) {
    const oracle = ts.createSourceFile("test.ts", source, ts.ScriptTarget.Latest, true);
    assert.equal(oracle.parseDiagnostics.length, 0, source);
    assert.equal(parseDecorated(source).length, 1, source);
  }
});

test("records full superclass type arguments without implements clauses", () => {
  const source = "@sealed class Example extends Base<T, U> implements First, Second {}";
  const file = parseFile(source);
  const [decoratedClass] = file.decoratedClasses;
  const heritage = source.slice(
    file.tokens[decoratedClass.heritageStartToken].start,
    file.tokens[decoratedClass.heritageEndToken - 1].end,
  );

  assert.equal(heritage, "Base<T, U>");
});

test("does not report undecorated classes", () => {
  assert.deepEqual(parseDecorated("class Plain { value = 1; }").length, 0);
});

test("does not treat an email-like comment after a TypeScript assertion as a decorator", () => {
  const source = "export const value = <number>1; // contact a@b\n";
  const file = parseFile(source);

  assert.deepEqual(file.decoratedClasses, []);
  assert.equal(file.tokens.some((token) => source.slice(token.start, token.end) === "@"), false);
});

test("rejects decorators without a class element", () => {
  for (const [source, isTypeScript] of [
    ["class Example { @sealed; }", true],
    ["class Example { @sealed @other; }", true],
    ["class Example { @sealed; }", false],
  ]) {
    assert.throws(
      () => parse(source, false, isTypeScript, false),
      /Decorators must precede a class element/,
      source,
    );
  }

  assert.doesNotThrow(() => parseDecorated("class Example { ; @sealed value = 1; }"));
});

test("speculative TypeScript parses discard stale decorated-class IR", () => {
  const decoratedClasses = parseDecorated("const Example = <T>@sealed class {};");
  assert.equal(decoratedClasses.length, 1);
  assert.equal(decoratedClasses[0].isExpression, true);
  assert.equal(decoratedClasses[0].decorators.length, 1);
});

test("marks decorated constructor and static-block targets as invalid", () => {
  const [decoratedClass] = parseDecorated("class Example { @sealed constructor() {} @sealed static {} }");
  assert.deepEqual(
    decoratedClass.elements.map(({kind, isInvalidTarget}) => [kind, isInvalidTarget]),
    [["constructor", true], ["static-block", true]],
  );

  for (const key of [
    "constructor",
    '"constructor"',
    "'constructor'",
    String.raw`"\u0063onstructor"`,
    String.raw`"\u{63}onstructor"`,
    String.raw`"\x63onstructor"`,
    String.raw`"\constructor"`,
    '"construc\\\ntor"',
  ]) {
    const [keyClass] = parseDecorated(`class Example { @sealed ${key}() {} }`);
    assert.equal(keyClass.elements[0].kind, "constructor", key);
    assert.equal(keyClass.elements[0].isInvalidTarget, true, key);
  }

  for (const key of ["static constructor", '["constructor"]', '"\\nconstructor"']) {
    const [keyClass] = parseDecorated(`class Example { @sealed ${key}() {} }`);
    assert.equal(keyClass.elements[0].kind, "method", key);
    assert.equal(keyClass.elements[0].isInvalidTarget, false, key);
  }

  for (const member of [
    "async constructor() {}",
    "*constructor() {}",
    "get constructor() {}",
    "set constructor(value) {}",
    "#constructor() {}",
    "static #constructor() {}",
    "constructor = 1;",
    "static constructor = 1;",
    '"constructor" = 1;',
    "accessor constructor = 1;",
    "accessor #constructor = 1;",
  ]) {
    assert.throws(() => parseDecorated(`class Example { @sealed ${member} }`), /constructor/, member);
  }
});

test("records accessor, key, and modifier metadata", () => {
  const [decoratedClass] = parseDecorated(`class Example {
    @d static async *method() {}
    @d get value() {}
    @d set value(next) {}
    @d accessor current;
    @d #private;
    @d [computed]() {}
    @d public static readonly field: number;
    @d static() {}
    @d static = 1;
  }`);

  assert.deepEqual(
    decoratedClass.elements.map(({kind, isStatic, isPrivate, isComputed, isAsync, isGenerator}) => [
      kind,
      isStatic,
      isPrivate,
      isComputed,
      isAsync,
      isGenerator,
    ]),
    [
      ["method", true, false, false, true, true],
      ["getter", false, false, false, false, false],
      ["setter", false, false, false, false, false],
      ["accessor", false, false, false, false, false],
      ["field", false, true, false, false, false],
      ["method", false, false, true, false, false],
      ["field", true, false, false, false, false],
      ["method", false, false, false, false, false],
      ["field", false, false, false, false, false],
    ],
  );

  const [method, , , , privateField, computedMethod, typedField] = decoratedClass.elements;
  for (const element of [method, privateField, computedMethod, typedField]) {
    assert.ok(element.modifierEnd >= element.modifierStart);
    assert.ok(element.end >= element.start);
    assert.ok(element.keyEndToken > element.keyStartToken);
  }
  assert.equal(typedField.isReadonly, true);
});

test("includes TypeScript member modifiers consumed before the key", () => {
  const [decoratedClass] = parseDecorated(`abstract class Example {
    @d abstract method(): number;
    @d readonly static first = 1;
    @d static readonly second = 2;
    @d declare third: number;
    @d protected override readonly fourth = 4;
  }`);

  assert.deepEqual(decoratedClass.elements.map((element) => ({
    isAbstract: element.isAbstract,
    isReadonly: element.isReadonly,
    isDeclare: element.isDeclare,
    isStatic: element.isStatic,
  })), [
    {isAbstract: true, isReadonly: false, isDeclare: false, isStatic: false},
    {isAbstract: false, isReadonly: true, isDeclare: false, isStatic: true},
    {isAbstract: false, isReadonly: true, isDeclare: false, isStatic: true},
    {isAbstract: false, isReadonly: false, isDeclare: true, isStatic: false},
    {isAbstract: false, isReadonly: true, isDeclare: false, isStatic: false},
  ]);
});

test("static blocks own independent var scopes", () => {
  const source = `@d class Example {
    static { var Subject = 1; }
    static { var Subject = 2; }
  }`;
  const file = parseFile(source);
  const staticScopes = file.scopes.filter((scope) => scope.isFunctionScope && source.slice(
    file.tokens[scope.startTokenIndex].start,
    file.tokens[scope.endTokenIndex - 1].end,
  ).startsWith("{ var Subject"));

  assert.deepEqual(staticScopes.map((scope) => source.slice(
    file.tokens[scope.startTokenIndex].start,
    file.tokens[scope.endTokenIndex - 1].end,
  )), ["{ var Subject = 1; }", "{ var Subject = 2; }"]);
  assert.ok(staticScopes.every(scope => !scope.ownsArguments));
});

test("ordinary functions and methods own arguments across parameters while arrows do not", () => {
  const source = `@d class Example {
    static field = function(value = eval("arguments")) { return () => eval("arguments"); };
    static arrow = (value = eval("arguments")) => eval("arguments");
    method(value = eval("arguments")) { return () => eval("arguments"); }
  }`;
  const file = parseFile(source);
  const argumentScopes = file.scopes.filter(scope => scope.ownsArguments);
  assert.deepEqual(argumentScopes.map(scope => source.slice(
    file.tokens[scope.startTokenIndex].start,
    file.tokens[scope.endTokenIndex - 1].end,
  )), [
    '(value = eval("arguments")) { return () => eval("arguments"); }',
    '(value = eval("arguments")) { return () => eval("arguments"); }',
  ]);
});

test("records all class members and constructor parameter metadata", () => {
  const [decoratedClass] = parseDecorated(`class Example {
    @d method(first: Map<string, number>, second?: string) {}
    constructor(public readonly id: string) {}
    field: boolean;
  }`);
  const [method, constructor, field] = decoratedClass.elements;

  assert.deepEqual(decoratedClass.elements.map(({kind, decorators}) => [kind, decorators.length]), [
    ["method", 1],
    ["constructor", 0],
    ["field", 0],
  ]);
  assert.equal(method.parameterCount, 2);
  assert.equal(method.hasParameterProperties, false);
  assert.equal(constructor.parameterCount, 1);
  assert.equal(constructor.hasParameterProperties, true);
  assert.equal(field.paramsStartToken, null);
  assert.equal(field.paramsEndToken, null);
  assert.equal(field.parameterCount, null);
});

test("separates parameter boundaries from nested types and initializers", () => {
  const source = `class Example {
    @d method<T>(
      {first, second}: Pair<T>,
      [left, right] = pair(),
      nested = () => class Inner { @inner run() {} },
      callback: (left: T, right: T) => T,
      ...rest: T[]
    ) {}
    @d trailing(first: Map<string, number>, second?: string,) {}
  }`;
  const file = parseFile(source);
  const [outerClass, innerClass] = file.decoratedClasses;
  const [method, trailing] = outerClass.elements;

  assert.equal(method.parameterCount, 5);
  assert.equal(method.hasParameterDecorators, false);
  assert.equal(method.hasParameterProperties, false);
  assert.equal(trailing.parameterCount, 2);
  assert.equal(innerClass.elements[0].decorators.length, 1);
  assert.equal(innerClass.elements[0].hasParameterDecorators, false);
  assert.equal(source.slice(file.tokens[method.bodyStartToken].start, file.tokens[method.bodyEndToken - 1].end), "{}");
});

test("records optional async and generator methods with complete modifier ranges", () => {
  const source = `class Example {
    @d public static *generator?(): Iterable<number> {}
    @d async method?(): Promise<number> {}
    @d async *stream?(): AsyncIterable<number> {}
  }`;
  const file = parseFile(source);
  const [decoratedClass] = file.decoratedClasses;

  assert.deepEqual(decoratedClass.elements.map((element) => ({
    isOptional: element.isOptional,
    isAsync: element.isAsync,
    isGenerator: element.isGenerator,
    modifier: source.slice(
      file.tokens[element.modifierStartToken].start,
      file.tokens[element.modifierEndToken - 1].end,
    ),
  })), [
    {isOptional: true, isAsync: false, isGenerator: true, modifier: "public static *"},
    {isOptional: true, isAsync: true, isGenerator: false, modifier: "async"},
    {isOptional: true, isAsync: true, isGenerator: true, modifier: "async *"},
  ]);
});

test("records initializer, method body, overload, and parameter ranges", () => {
  const source = `class Example {
    @d method(first = call(1, 2), ...rest: string[]): Result { return {first}; }
    @d overload(value: string): Result;
    @d field!: number = initialize();
    @d bare
  }`;
  const file = parseFile(source);
  const [decoratedClass] = file.decoratedClasses;
  const [method, overload, initializedField, bareField] = decoratedClass.elements;
  const sourceRange = (startToken, endToken) => source.slice(
    file.tokens[startToken].start,
    file.tokens[endToken - 1].end,
  );

  assert.equal(method.parameterCount, 2);
  assert.equal(sourceRange(method.paramsStartToken, method.paramsEndToken), "(first = call(1, 2), ...rest: string[])");
  assert.equal(sourceRange(method.bodyStartToken, method.bodyEndToken), "{ return {first}; }");
  assert.equal(overload.bodyStartToken, null);
  assert.equal(overload.bodyEndToken, null);
  assert.equal(sourceRange(initializedField.valueStartToken, initializedField.valueEndToken), "initialize()");
  assert.equal(initializedField.isDefinite, true);
  assert.equal(initializedField.hasInitializer, true);
  assert.equal(initializedField.hasSemicolon, true);
  assert.equal(bareField.valueStartToken, null);
  assert.equal(bareField.valueEndToken, null);
  assert.equal(bareField.hasInitializer, false);
  assert.equal(bareField.isBareField, true);
  assert.equal(bareField.hasSemicolon, false);
});

test("records static block body ranges independently of parameters", () => {
  const source = "@d class Example { static { const value = {}; } }";
  const file = parseFile(source);
  const [block] = file.decoratedClasses[0].elements;

  assert.equal(source.slice(file.tokens[block.bodyStartToken].start, file.tokens[block.bodyEndToken - 1].end),
    "{ const value = {}; }");
  assert.equal(block.paramsStartToken, null);
  assert.equal(block.paramsEndToken, null);
});

test("records decorator call and property subscript roots for receiver preservation", () => {
  for (const expression of ["owner.dec", "factory().dec", "factory<string>().dec", "factory()(arg).dec"]) {
    const source = `@${expression} class Example {}`;
    const file = parseFile(source);
    const [decorator] = file.decoratedClasses[0].decorators;
    const root = decorator.expressionStartToken;
    const property = file.tokens[decorator.expressionEndToken - 2];

    assert.equal(source.slice(property.start, property.end), ".");
    assert.equal(property.subscriptStartIndex, root, expression);
  }
  for (const expression of ["owner?.dec", "factory()?.dec", "owner?.[key]", "factory?.(arg)"]) {
    const source = `@${expression} class Example {}`;
    const file = parseFile(source);
    const [decorator] = file.decoratedClasses[0].decorators;

    assert.equal(file.tokens[decorator.expressionStartToken].isOptionalChainStart, true, expression);
    assert.equal(file.tokens[decorator.expressionEndToken - 1].isOptionalChainEnd, true, expression);
  }
});

test("preserves TypeScript 5.9 decorator expression boundaries", () => {
  const expressions = [
    "obj.method",
    "factory().member",
    "factory!()",
    "factory!<Bar>()",
    "obj!",
    "obj!.method",
    "obj?.dec",
    "factory()?.member",
    "factory()(arg).member",
    "(factory()).member",
    "new Foo().method",
    "tag`x`",
    "(foo + bar)",
    "(foo = bar)",
    "obj?.[bar]",
  ];

  for (const expression of expressions) {
    const source = `class Example { @${expression} method() {} }`;
    const [decoratedClass] = parseDecorated(source);
    const [decorator] = decoratedClass.elements[0].decorators;
    assert.equal(source.slice(decorator.expressionStart, decorator.expressionEnd), expression, source);
  }
});

test("matches TypeScript optional super decorator suffix parsing", () => {
  const validSources = [
    "@super.foo?.bar class Example {}",
    "class Example { @super.foo?.bar method() {} }",
  ];
  for (const source of validSources) {
    assert.deepEqual(getTypeScriptDecoratorDiagnostics(source), [], source);
    assert.doesNotThrow(() => parseFile(source), source);
  }

  const invalidSources = [
    "@super?.foo class Example {}",
    "class Example { @super?.foo method() {} }",
  ];
  for (const source of invalidSources) {
    assert.ok(ts.createSourceFile("decorator-super.ts", source, ts.ScriptTarget.Latest, true)
      .parseDiagnostics.length > 0, source);
    assert.throws(() => parseFile(source), SyntaxError, source);
  }
});

test("supports non-null assertions in class and member decorators", () => {
  for (const [source, expression] of [
    ["@factory! class Example {}", "factory!"],
    ["@factory!.member class Example {}", "factory!.member"],
    ["@factory!() class Example {}", "factory!()"],
    ["@factory!<Bar>() class Example {}", "factory!<Bar>()"],
    ["class Example { @factory! method() {} }", "factory!"],
    ["class Example { @factory!.member method() {} }", "factory!.member"],
    ["class Example { @factory!() method() {} }", "factory!()"],
    ["class Example { @factory!<Bar>() method() {} }", "factory!<Bar>()"],
  ]) {
    const file = parseFile(source);
    const decoratedClass = file.decoratedClasses[0];
    const decorator = decoratedClass.elements.length === 0
      ? decoratedClass.decorators[0]
      : decoratedClass.elements[0].decorators[0];
    assert.ok(decorator, source);
    assert.equal(source.slice(decorator.expressionStart, decorator.expressionEnd), expression, source);
  }
});

test("matches TypeScript generic optional-chain decorator boundaries", () => {
  const expressions = [
    "factory<T>?.()",
    "factory<T>?.<U>()",
    "factory<T>?.[key]",
    "factory<T>?.[key]()",
    "factory<T>?.[key]!.member",
    "factory<T> /* comment */\r\n?.[key]!()",
    "factory<T> /* comment */\n?.()",
  ];

  for (const expression of expressions) {
    for (const source of [
      `@${expression} class Subject {}`,
      `class Subject { @${expression} method() {} }`,
    ]) {
      const oracle = ts.createSourceFile("decorator-oracle.ts", source, ts.ScriptTarget.Latest, true);
      assert.deepEqual(oracle.parseDiagnostics, [], source);
      assert.deepEqual(getTypeScriptDecoratorDiagnostics(source), [], source);
      const oracleClass = oracle.statements[0];
      const oracleTarget = oracleClass.members.length === 0 ? oracleClass : oracleClass.members[0];
      const [oracleDecorator] = ts.getDecorators(oracleTarget) ?? [];
      assert.ok(oracleDecorator, source);

      const [decoratedClass] = parseDecorated(source);
      const decorator = decoratedClass.elements.length === 0
        ? decoratedClass.decorators[0]
        : decoratedClass.elements[0].decorators[0];
      assert.ok(decorator, source);
      assert.deepEqual(
        [decorator.expressionStart, decorator.expressionEnd],
        [oracleDecorator.expression.getStart(oracle), oracleDecorator.expression.end],
        source,
      );
      assert.equal(source.slice(decorator.expressionStart, decorator.expressionEnd), expression, source);
    }
  }
});

test("rejects tagged templates directly attached to optional-chain decorators", () => {
  for (const expression of [
    "owner?.tag`x`",
    "owner?.[key]`x`",
    "factory?.()`x`",
    "factory<T>?.[key]`x`",
    "factory?.<T>()`x`",
  ]) {
    for (const source of [
      `@${expression} class Subject {}`,
      `class Subject { @${expression} method() {} }`,
    ]) {
      assert.ok(
        getTypeScriptDecoratorDiagnostics(source, [1358]).some(diagnostic => diagnostic.code === 1358),
        source,
      );
      assert.throws(() => parseDecorated(source), SyntaxError, source);
    }
  }
});

test("accepts tagged decorator expressions grouped after optional chains", () => {
  for (const expression of [
    "((owner?.tag)`x`)",
    "((owner?.[key])`x`)",
    "((factory?.())`x`)",
    "((factory?.<T>())`x`)",
  ]) {
    for (const source of [
      `@${expression} class Subject {}`,
      `class Subject { @${expression} method() {} }`,
    ]) {
      assert.deepEqual(getTypeScriptDecoratorDiagnostics(source, [1358]), [], source);
      assert.doesNotThrow(() => parseDecorated(source), source);
    }
  }
});

test("supports generic tagged-template decorators", () => {
  for (const [source, expected] of [
    ["@tag<T>`class` class Example {}", "tag<T>`class`"],
    ["class Example { @tag<T>`member` method() {} }", "tag<T>`member`"],
  ]) {
    const file = parseFile(source);
    const decoratedClass = file.decoratedClasses[0];
    const decorator = decoratedClass.elements.length === 0
      ? decoratedClass.decorators[0]
      : decoratedClass.elements[0].decorators[0];

    assert.ok(decorator, source);
    assert.equal(source.slice(decorator.expressionStart, decorator.expressionEnd), expected);
  }
});

test("rejects invalid decorator atoms and bare TypeScript type arguments", () => {
  for (const expression of ["factory<T>", "factory<T>?.member", "await foo", "super"]) {
    for (const source of [
      `@${expression} class Subject {}`,
      `class Subject { @${expression} method() {} }`,
    ]) {
      const oracle = ts.createSourceFile("decorator-oracle.ts", source, ts.ScriptTarget.Latest, true);
      assert.ok(oracle.parseDiagnostics.length > 0, source);
      assert.throws(() => parseDecorated(source), SyntaxError, source);
    }
  }

  for (const source of [
    "@foo<Bar>() class Example {}",
    "class Example { @foo<Bar>() method() {} }",
    "@await class Example {}",
    "class Example { @await method() {} }",
    "@yield class Example {}",
    "class Example { @yield method() {} }",
    "@super.foo class Example {}",
    "class Example { @super.foo method() {} }",
  ]) {
    assert.doesNotThrow(() => parseDecorated(source), source);
  }
});

test("tracks await and yield decorator contexts through function bodies", () => {
  const validSources = [
    "@await class Example {}",
    "@yield class Example {}",
    "async function run() { @yield class Example {} }",
    "function* run() { @await class Example {} }",
    "async function outer() { function inner() { @await class A {} @yield class B {} } }",
    "function* outer() { function inner() { @await class A {} @yield class B {} } }",
    "class Example { @await async method() {} @yield method() {} }",
    "class Example { async method() { @yield class Inner {} } *generator() { @await class Inner {} } }",
    "const object = { async method() { @yield class Example {} }, *generator() { @await class Example {} } };",
    "const arrow = async () => { @yield class Example {} };",
    "const arrow = async value => { @yield class Example {} };",
    "const arrow = async <T>() => { @yield class Example {} };",
    "class Example { static { @yield class Inner {} } }",
  ];
  const invalidSources = [
    "async function run() { @await class Example {} }",
    "function* run() { @yield class Example {} }",
    "async function* run() { @await class A {} @yield class B {} }",
    "class Example { async method() { @await class Inner {} } *generator() { @yield class Inner {} } }",
    "const object = { async method() { @await class Example {} }, *generator() { @yield class Example {} } };",
    "const arrow = async () => { @await class Example {} };",
    "const arrow = async value => { @await class Example {} };",
    "const arrow = async <T>() => { @await class Example {} };",
    "async function outer() { class Example { @await method() {} } }",
    "function* outer() { class Example { @yield method() {} } }",
    "class Example { static { @await class Inner {} } }",
  ];

  for (const source of validSources) {
    assert.doesNotThrow(() => parseFile(source), source);
  }
  for (const source of invalidSources) {
    assert.throws(() => parseFile(source), /Expression expected/, source);
  }

  assert.throws(
    () => parse("const arrow = async <T>() => { @await class Example {} };", false, false, true),
    /Expression expected/,
  );
  assert.doesNotThrow(() => parse("const arrow = async <T>() => { @yield class Example {} };", false, false, true));
});

test("tracks await and yield contexts independently in function parameters", () => {
  const validSources = [
    "async function outer() { function inner(value = @await class Inner {}) {} }",
    "async function outer() { const inner = (value = @await class Inner {}) => {}; }",
    "function* outer() { function inner(value = @yield class Inner {}) {} }",
    "function* outer() { const inner = (value = @yield class Inner {}) => {}; }",
    "function* outer() { const inner = async (value = @yield class Inner {}) => {}; }",
    "async function outer() { const inner = (value = @yield class Inner {}) => {}; }",
    "function* outer() { function inner(value = @await class Inner {}) {} }",
    "function inner(value = @await class Inner {}) {}",
    "function* inner(value = @await class Inner {}) {}",
  ];
  const invalidSources = [
    "async function inner(value = @await class Inner {}) {}",
    "function* inner(value = @yield class Inner {}) {}",
    "async function* inner(value = @await class Inner {}, other = @yield class Other {}) {}",
    "async function outer() { const inner = async (value = @await class Inner {}) => {}; }",
    "function* outer() { const inner = (value = @yield class Inner {}) => {}; const generator = function* (item = @yield class Item {}) {}; }",
  ];

  for (const source of validSources) {
    assert.doesNotThrow(() => parseFile(source), source);
  }
  for (const source of invalidSources) {
    assert.throws(() => parseFile(source), /Expression expected/, source);
  }
});

test("Flow generic async arrow parameters match TypeScript await and yield contexts", () => {
  const sources = [
    "async function outer() { const arrow = async <T>(value = @await class Inner {}) => value; }",
    "async function outer() { const arrow = async <T>(value = @yield class Inner {}) => value; }",
    "function* outer() { const arrow = async <T>(value = @await class Inner {}) => value; }",
    "function* outer() { const arrow = async <T>(value = @yield class Inner {}) => value; }",
    "function outer() { const arrow = async <T>(value = @await class Inner {}) => value; }",
    "function outer() { const arrow = async <T>(value = @yield class Inner {}) => value; }",
  ];

  for (const source of sources) {
    const oracleHasErrors = ts.createSourceFile("test.ts", source, ts.ScriptTarget.Latest, true).parseDiagnostics.length > 0;
    assert.equal(
      (() => {
        try {
          parse(source, false, false, true);
          return false;
        } catch {
          return true;
        }
      })(),
      oracleHasErrors,
      source,
    );
  }
});

test("rejects unsupported ordinary computed and parameter decorators", () => {
  for (const source of [
    "class Example { @obj[key] method() {} }",
    "class Example { @factory().member[key] method() {} }",
  ]) {
    assert.throws(() => parseDecorated(source), undefined, source);
  }
  for (const source of [
    "class Example { @decorator method(@parameter value: string) {} }",
    "class Example { constructor(@parameter value: string) {} }",
    "class Example { method(@parameter ...rest: string[]) {} }",
  ]) {
    assert.throws(() => parseDecorated(source), /parameter decorators/, source);
  }
});

test("keeps computed class members distinct from decorator expressions", () => {
  const [decoratedClass] = parseDecorated("class Example { @obj[key]() {} }");
  assert.equal(decoratedClass.elements.length, 1);
  assert.equal(decoratedClass.elements[0].decorators.length, 1);
  assert.equal(decoratedClass.elements[0].isComputed, true);
});

test("records private brand-check right operands using binary precedence", () => {
  const source = "@d class C { static #x; m(v) { return #x in v.base + 1 && (#x in (v ?? other)); } }";
  const file = parseFile(source);
  const checks = file.tokens.flatMap((token, tokenIndex) => source.slice(token.start, token.end) === "in"
    ? [source.slice(file.tokens[tokenIndex + 1].start, file.tokens[token.rhsEndIndex - 1].end)]
    : []);

  assert.deepEqual(checks, ["v.base + 1", "(v ?? other)"]);
});
