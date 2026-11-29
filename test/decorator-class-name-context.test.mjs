import assert from "node:assert/strict";
import test from "node:test";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";

const {outputFiles} = await build({
  entryPoints: [fileURLToPath(new URL("../src/parser/index.ts", import.meta.url))],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const {parse} = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);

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
