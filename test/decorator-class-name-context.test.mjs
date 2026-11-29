import assert from "node:assert/strict";
import test from "node:test";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";

const {outputFiles} = await build({
  stdin: {
    contents: `export {parse} from "./parser/index";
      export {initParser, state} from "./parser/traverser/base";
      export {parseFile} from "./parser/traverser/index";`,
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)),
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const parser = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);
const {parse, initParser, parseFile} = parser;

function nameContexts(source) {
  const file = parse(source, false, true, false);
  return file.decoratedClasses.map(({nameContext}) => {
    if (nameContext === null) return null;
    if (nameContext.kind === "default") return {kind: "default"};
    if (nameContext.kind === "identifier") {
      const token = file.tokens[nameContext.token];
      return {kind: "identifier", name: source.slice(token.start, token.end)};
    }
    return {
      kind: "property",
      key: source.slice(
        file.tokens[nameContext.startToken].start,
        file.tokens[nameContext.endToken - 1].end,
      ),
      isClassField: nameContext.isClassField,
    };
  });
}

test("retains binding names through transparent TypeScript expressions", () => {
  for (const value of [
    "@d class {}", "(@d class {})", "((@d class {}))",
    "(@d class {} as unknown)", "(@d class {} satisfies unknown)",
    "(@d class {}!)", "<unknown>@d class {}", "(<unknown>@d class {})",
  ]) {
    for (const binding of ["const Subject =", "let Subject: unknown =", "Subject =", "Subject ??="]) {
      const source = `${binding} ${value};`;
      assert.deepEqual(nameContexts(source), [{kind: "identifier", name: "Subject"}], source);
    }
  }
});

test("records parameter, variable, and assignment destructuring default names", () => {
  const sources = [
    "function read(Subject: unknown = @d class {}) {}",
    "function read({Subject = @d class {}} = {}) {}",
    "function read([Subject = @d class {}] = []) {}",
    "function read({key: Subject = @d class {}} = {}) {}",
    "const {Subject = @d class {}} = {};",
    "const [Subject = @d class {}] = [];",
    "const {key: Subject = @d class {}} = {};",
    "({Subject = @d class {}} = {});",
    "([Subject = @d class {}] = []);",
    "({key: Subject = @d class {}} = {});",
    "({[computed]: Subject = @d class {}} = {});",
  ];
  for (const source of sources) {
    assert.deepEqual(nameContexts(source), [{kind: "identifier", name: "Subject"}], source);
  }
});

test("records nested object, class, private, accessor, and computed property contexts", () => {
  const source = `const Subject = @d class {
    static child = @d class { static grandchild = @d class {}; };
    #private = @d class {};
    accessor item = @d class {};
    static [(key = [nested[0]])] = @d class {};
    object = {"escaped\\u006bey": @d class {}, 1e2: @d class {}, [nested[0]]: @d class {}};
  };`;
  assert.deepEqual(nameContexts(source), [
    {kind: "identifier", name: "Subject"},
    {kind: "property", key: "child", isClassField: true},
    {kind: "property", key: "grandchild", isClassField: true},
    {kind: "property", key: "#private", isClassField: true},
    {kind: "property", key: "item", isClassField: true},
    {kind: "property", key: "[(key = [nested[0]])]", isClassField: true},
    {kind: "property", key: '"escaped\\u006bey"', isClassField: false},
    {kind: "property", key: "1e2", isClassField: false},
    {kind: "property", key: "[nested[0]]", isClassField: false},
  ]);
});

test("does not infer names through value operators or nonidentifier assignment targets", () => {
  const sources = [
    "const Subject = true ? @d class {} : null;",
    "const Subject = (@d class {} || null);",
    "const Subject = (true && @d class {});",
    "const Subject = (0, @d class {});",
    "const Subject = [@d class {}];",
    "const Subject = new (@d class {})();",
    "const Subject = (() => (@d class {}))();",
    "holder.Subject = @d class {};",
    'holder["Subject"] = @d class {};',
    "(Subject) = @d class {};",
    "(Subject as unknown) = @d class {};",
    "Subject! = @d class {};",
    "Subject += @d class {};",
    "export default (0, @d class {});",
  ];
  for (const source of sources) {
    assert.deepEqual(nameContexts(source), [null], source);
  }
  assert.deepEqual(nameContexts("export default ((@d class {} as unknown)!);"), [{kind: "default"}]);
});

test("retains anonymous names around nested and trailing type-only classes", () => {
  for (const value of [
    "(@d class {child = class {};})",
    "(@d class {} as {[class {}]: unknown})",
    "(<{[class {}]: unknown}>@d class {})",
    "((@d class {} satisfies {[class {}]: unknown})!)",
  ]) {
    assert.deepEqual(nameContexts(`const Subject = ${value};`),
      [{kind: "identifier", name: "Subject"}], value);
  }
  for (const value of [
    "[class {}, @d class {}]",
    "(class {}, @d class {})",
    "class Named {child = @d class {};}",
  ]) {
    const contexts = nameContexts(`const Subject = ${value};`);
    assert.deepEqual(contexts, value.startsWith("class Named")
      ? [{kind: "property", key: "child", isClassField: true}]
      : [null], value);
  }
});

test("class-name inference does not rescan completed classes or expression prefixes", () => {
  const count = 2000;
  for (const source of [
    Array.from({length: count}, (_, index) => `class C${index} {} const value${index} = ${index};`).join("\n"),
    `const values = [${Array.from({length: count}, () => "class {}").join(",")}];`,
  ]) {
    initParser(source, false, true, false);
    const state = parser.state;
    let classReads = 0;
    let tokenReads = 0;
    state.classes = new Proxy(state.classes, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^(0|[1-9][0-9]*)$/.test(key)) classReads++;
        return Reflect.get(target, key, receiver);
      },
    });
    state.tokens = new Proxy(state.tokens, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^(0|[1-9][0-9]*)$/.test(key)) tokenReads++;
        return Reflect.get(target, key, receiver);
      },
    });
    const file = parseFile();
    assert.equal(state.error, null);
    assert.equal(file.classes.length, count);
    assert.ok(classReads <= count * 12, `class record reads: ${classReads}`);
    assert.ok(tokenReads <= count * 200, `token reads: ${tokenReads}`);
  }
});
