import {eachMapping, TraceMap, type SourceMapInput} from "@jridgewell/trace-mapping";
import * as assert from "assert";
import {transform} from "../src";

function getSourceMap(code: string, options: any = {}): any {
  const result = transform(code, {
    transforms: ["typescript"],
    sourceMapOptions: {compiledFilename: "test.js"},
    filePath: "test.ts",
    ...options,
  });
  return {
    code: result.code,
    sourceMap: result.sourceMap,
    mappings: getMappings(result.sourceMap),
  };
}

function getMappings(sourceMap: any): Array<any> {
  const traceMap = new TraceMap(sourceMap as SourceMapInput);
  const mappings: Array<any> = [];
  eachMapping(traceMap, ({generatedLine, generatedColumn, originalLine, originalColumn}) => {
    mappings.push({generatedLine, generatedColumn, originalLine, originalColumn});
  });
  return mappings;
}

function assertMapping(source: string, code: string, mappings: Array<any>, marker: string): void {
  assert.ok(source.includes(marker));
  assert.ok(code.includes(marker));
  const originalLines = source.slice(0, source.indexOf(marker)).split("\n");
  const generatedLines = code.slice(0, code.indexOf(marker)).split("\n");
  assert.ok(mappings.some((mapping) =>
    mapping.originalLine === originalLines.length &&
    mapping.originalColumn === originalLines[originalLines.length - 1].length &&
    mapping.generatedLine === generatedLines.length &&
    mapping.generatedColumn === generatedLines[generatedLines.length - 1].length,
  ));
}

describe("source maps", () => {
  describe("basic functionality", () => {
    it("generates source map for simple code", () => {
      const source = `const x: number = 1;`;
      const {sourceMap} = getSourceMap(source);
      
      assert.equal(sourceMap.version, 3);
      assert.deepEqual(sourceMap.sources, ["test.ts"]);
      assert.equal(sourceMap.file, "test.js");
    });

    it("generates source map with correct line mapping", () => {
      const source = `const x = 1;
const y = 2;`;
      const {mappings} = getSourceMap(source);
      
      assert.ok(mappings.length > 0);
      assert.equal(mappings[0].originalLine, 1);
      assert.equal(mappings[0].generatedLine, 1);
    });
  });

  describe("using declarations", () => {
    it("generates source map while preserving using", () => {
      const source = `using resource = getResource();`;
      const {code, mappings} = getSourceMap(source);
      
      assert.ok(code.includes("using resource"));
      assert.ok(mappings.length > 0);
    });

    it("generates source map while preserving await using", () => {
      const source = `await using resource = getResource();`;
      const {code, mappings} = getSourceMap(source);
      
      assert.ok(code.includes("await using resource"));
      assert.ok(mappings.length > 0);
    });
  });

  describe("type export transform", () => {
    it("maps values after erasing exported interfaces", () => {
      const source = `export interface IAction { type: string; }
export const value: number = 1;`;
      const {code, sourceMap, mappings} = getSourceMap(source);
      
      assert.equal(code.trim(), "export const value = 1;");
      assert.equal(sourceMap.version, 3);
      assertMapping(source, code, mappings, "= 1");
    });

    it("maps values after erasing exported type aliases", () => {
      const source = `export type ID = string | number;
export const value: number = 2;`;
      const {code, sourceMap, mappings} = getSourceMap(source);
      
      assert.equal(code.trim(), "export const value = 2;");
      assert.equal(sourceMap.version, 3);
      assertMapping(source, code, mappings, "= 2");
    });

    it("maps values after erasing type export groups", () => {
      const source = `export type { User, Admin };
export const value: number = 3;`;
      const {code, sourceMap, mappings} = getSourceMap(source);
      
      assert.equal(code.trim(), "export const value = 3;");
      assert.equal(sourceMap.version, 3);
      assertMapping(source, code, mappings, "= 3");
    });

    it("removes export type from without error", () => {
      const source = `export type { User } from './types';`;
      const {code, sourceMap, mappings} = getSourceMap(source);
      
      assert.equal(code.trim(), "");
      assert.equal(sourceMap.version, 3);
      assert.deepEqual(mappings, []);
    });
  });

  describe("complex scenarios", () => {
    it("handles mixed code with using and type exports", () => {
      const source = `
using resource: Resource = getResource();
export interface IResult { value: number; }
const x: number = 1;
`;
      const {code, sourceMap, mappings} = getSourceMap(source);
      
      assert.ok(code.includes("using resource = getResource()"));
      assert.ok(!code.includes("IResult"));
      assert.ok(code.includes("const x = 1"));
      assert.equal(sourceMap.version, 3);
      assert.ok(mappings.length > 0);
      assertMapping(source, code, mappings, "= 1");
    });

    it("preserves column information for simple transformations", () => {
      const source = `const x: number = 1;`;
      const {mappings} = getSourceMap(source);
      
      const firstMapping = mappings.find((m: any) => m.originalColumn === 0);
      assert.ok(firstMapping);
    });
  });
});
