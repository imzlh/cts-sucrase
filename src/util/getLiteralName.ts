interface SourceToken {
  start: number;
  end: number;
}

export function getIdentifierName(code: string, token: SourceToken): string {
  return code.slice(token.start, token.end).replace(
    /\\u(?:\{([\da-f]+)\}|([\da-f]{4}))/gi,
    (_escape, braced, fixed) => String.fromCodePoint(Number.parseInt(braced ?? fixed, 16)),
  );
}

export function getStringValue(code: string, token: SourceToken): string {
  return code.slice(token.start + 1, token.end - 1).replace(
    /\\(?:u\{([\da-fA-F]+)\}|u([\da-fA-F]{4})|x([\da-fA-F]{2})|([0-3][0-7]{0,2}|[4-7][0-7]?)|\r\n|[\s\S])/g,
    (escape, braced, fixed, hexadecimal, octal) => {
      if (braced !== undefined || fixed !== undefined) {
        return String.fromCodePoint(Number.parseInt(braced ?? fixed, 16));
      }
      if (hexadecimal !== undefined || octal !== undefined) {
        return String.fromCharCode(Number.parseInt(hexadecimal ?? octal, hexadecimal === undefined ? 8 : 16));
      }
      switch (escape[1]) {
        case "b": return "\b";
        case "f": return "\f";
        case "n": return "\n";
        case "r": return "\r";
        case "t": return "\t";
        case "v": return "\v";
        case "\r":
        case "\n":
        case "\u2028":
        case "\u2029": return "";
        default: return escape[1];
      }
    },
  );
}
