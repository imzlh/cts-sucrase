import type {SourceMapOptions} from "./Options";
import type {Token} from "./parser/tokenizer";

const algorithm = import.meta.use("algorithm");

export interface RawSourceMap {
  version: number;
  file: string;
  sources: Array<string>;
  sourceRoot?: string;
  sourcesContent?: Array<string>;
  mappings: string;
  names: Array<string>;
}

/** Generate token mappings after code movement and syntax removal. */
export default function computeSourceMap(
  {code: generatedCode, mappings: rawMappings}: {code: string; mappings: Int32Array},
  filePath: string,
  options: SourceMapOptions,
  source: string,
  tokens: Array<Token>,
): RawSourceMap {
  const mappedTokens = new Int32Array(rawMappings.length);
  const sourcePositions = new Int32Array(rawMappings.length * 2);
  let mappingCount = 0;
  let needsSorting = false;
  let previousOffset = -1;
  const generatedLength = generatedCode.length;
  let sourceIndex = 0;
  let sourceLineStart = 0;
  let sourceLine = 0;
  for (let tokenIndex = 0; tokenIndex < rawMappings.length; tokenIndex++) {
    const generatedOffset = rawMappings[tokenIndex] - 1;
    if (generatedOffset < 0 || generatedOffset >= generatedLength) {
      continue;
    }
    const tokenStart = tokens[tokenIndex].start;
    while (sourceIndex < tokenStart) {
      const char = source.charCodeAt(sourceIndex++);
      if (char === 13) {
        if (source.charCodeAt(sourceIndex) === 10) sourceIndex++;
        sourceLine++;
        sourceLineStart = sourceIndex;
      } else if (char === 10 || char === 0x2028 || char === 0x2029) {
        sourceLine++;
        sourceLineStart = sourceIndex;
      }
    }
    sourcePositions[tokenIndex * 2] = sourceLine;
    sourcePositions[tokenIndex * 2 + 1] = tokenStart - sourceLineStart;
    mappedTokens[mappingCount++] = tokenIndex;
    needsSorting ||= generatedOffset < previousOffset;
    previousOffset = generatedOffset;
  }
  const orderedTokens = mappedTokens.subarray(0, mappingCount);
  if (needsSorting) {
    orderedTokens.sort((left, right) => rawMappings[left] - rawMappings[right] || left - right);
  }

  const segments = new Int32Array(mappingCount * 4);
  let segmentValueCount = 0;
  let generatedIndex = 0;
  let generatedLine = 0;
  let generatedLineStart = 0;
  for (let index = 0; index < mappingCount; index++) {
    const tokenIndex = orderedTokens[index];
    const generatedOffset = rawMappings[tokenIndex] - 1;
    if (index + 1 < mappingCount && rawMappings[orderedTokens[index + 1]] - 1 === generatedOffset) {
      continue;
    }
    while (generatedIndex < generatedOffset) {
      const char = generatedCode.charCodeAt(generatedIndex++);
      if (char === 13) {
        if (generatedCode.charCodeAt(generatedIndex) === 10) generatedIndex++;
        generatedLine++;
        generatedLineStart = generatedIndex;
      } else if (char === 10 || char === 0x2028 || char === 0x2029) {
        generatedLine++;
        generatedLineStart = generatedIndex;
      }
    }
    segments[segmentValueCount++] = generatedLine;
    segments[segmentValueCount++] = generatedOffset - generatedLineStart;
    segments[segmentValueCount++] = sourcePositions[tokenIndex * 2];
    segments[segmentValueCount++] = sourcePositions[tokenIndex * 2 + 1];
  }
  return {
    version: 3,
    file: options.compiledFilename,
    sources: [filePath],
    names: [],
    mappings: algorithm.sourceMapMappingsEncode(segments, segmentValueCount),
  };
}
