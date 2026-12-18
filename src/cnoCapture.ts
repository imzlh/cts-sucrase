import computeSourceMap, {type RawSourceMap} from "./computeSourceMap";
import {getSucraseContext} from "./context";
import type {Options} from "./Options";
import type {File} from "./parser";
import RootTransformer from "./transformers/RootTransformer";

export interface CnoCaptureResult {
  code: string;
  sourceMap: RawSourceMap;
}

export function transformCnoCapture(
  code: string,
  filePath: string,
  isTypeScriptEnabled: boolean,
  isJSXEnabled: boolean,
  jsxPragma: string,
  jsxFragmentPragma: string,
  compiledFilename: string,
  keepUnusedImports = false,
  preserveDecorators = false,
  parsedFile?: File,
  jsxRuntime: "classic" | "automatic" = "classic",
  production = false,
  jsxImportSource?: string,
): CnoCaptureResult {
  const flags = {isTypeScriptEnabled, isJSXEnabled, isFlowEnabled: false};
  const options: Options = {
    transforms: [],
    disableESTransforms: true,
    production,
    jsxRuntime,
    jsxImportSource,
    jsxPragma,
    jsxFragmentPragma,
    keepUnusedImports: keepUnusedImports ? true : undefined,
    preserveImportAttributes: true,
    sourceMapOptions: {compiledFilename},
    filePath,
  };

  try {
    const sucraseContext = getSucraseContext(code, options, flags, parsedFile);
    const transformerResult = new RootTransformer(
      sucraseContext,
      flags,
      options,
      preserveDecorators,
    ).transform();
    if (transformerResult.mappings === null) {
      throw new Error("Expected source map mappings to be enabled.");
    }
    return {
      code: transformerResult.code,
      sourceMap: computeSourceMap(
        {code: transformerResult.code, mappings: transformerResult.mappings},
        filePath,
        {compiledFilename},
        code,
        sucraseContext.tokenProcessor.tokens,
      ),
    };
  } catch (error: any) {
    error.message = `Error transforming ${filePath}: ${error.message}`;
    throw error;
  }
}
