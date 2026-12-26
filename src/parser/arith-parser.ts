import type {
  ArithExpr,
  BinaryArithm,
  BinaryArithmOp,
  CmdSubst,
  ParamExp,
  ParseOptions,
  Pos,
  UnaryArithm,
  UnaryArithmOp,
  Word,
} from "../ast";
import {
  isDigit,
  isHexDigit,
  isNameChar,
  isNameStart,
  specialParams,
} from "../tokenizer/charsets";
import { SourceMap } from "../tokenizer/cursor";
import { scanBacktick } from "../tokenizer/scan-backtick";
import { scanExpansion } from "../tokenizer/scan-expansion";
import type { TokenWordPart } from "../tokenizer/types";
import { convertWordPart } from "./words";

function arithDigitValue(c: string): number {
  if (c >= "0" && c <= "9") return c.charCodeAt(0) - "0".charCodeAt(0);
  if (c >= "A" && c <= "Z") return 10 + c.charCodeAt(0) - "A".charCodeAt(0);
  if (c >= "a" && c <= "z") return 36 + c.charCodeAt(0) - "a".charCodeAt(0);
  if (c === "@") return 62;
  if (c === "_") return 63;
  return -1;
}

function isArithBaseDigit(c: string, base: number): boolean {
  const raw = arithDigitValue(c);
  if (base <= 36) {
    const normalized =
      c >= "a" && c <= "z" ? 10 + c.charCodeAt(0) - "a".charCodeAt(0) : raw;
    return normalized >= 0 && normalized < base;
  }
  return raw >= 0 && raw < base;
}

/**
 * Anchor describing where `source` lives in the original input, so the
 * positions we attach to nodes are absolute.
 */
export type ArithBase = {
  /** Absolute offset of `source[0]` in the original input. */
  offset: number;
  /** 1-indexed line of `source[0]` in the original input. */
  line: number;
  /** 1-indexed column of `source[0]` in the original input. */
  col: number;
};

/**
 * Parse a Bash arithmetic expression (the inside of `(( ... ))`,
 * `$(( ... ))`, or one clause of a C-style for loop) into an `ArithExpr`
 * tree. Returns `undefined` for empty/whitespace-only input.
 */
export function parseArithmetic(
  source: string,
  base: ArithBase,
  options?: ParseOptions,
  foldFragment?: (
    raw: string,
    options: ParseOptions | undefined,
    base: Pos,
  ) => Word,
): ArithExpr | undefined {
  const map = new SourceMap(source);
  const tokens = tokenizeArith(source, map, options);
  if (tokens.length === 0) return undefined;
  const ctx: Ctx = {
    tokens,
    index: 0,
    base,
    map,
    source,
    options,
    foldFragment,
  };
  const expr = parseExpr(ctx, 0);
  if (ctx.index < ctx.tokens.length) {
    const tok = ctx.tokens[ctx.index];
    throw new Error(`Unexpected token in arithmetic: ${tokDisplay(tok)}`);
  }
  return expr;
}

function tokDisplay(t: ArithTok | undefined): string {
  if (!t) return "?";
  if (t.type === "lparen") return "(";
  if (t.type === "rparen") return ")";
  if (t.type === "expansion") return t.part.type;
  return t.value;
}

/** ===== arithmetic mini-tokenizer ===== */

type ArithTok =
  | { type: "num"; value: string; offset: number }
  | {
      type: "name";
      value: string;
      offset: number;
      nameOffset?: number;
      indexRaw?: string;
      indexOffset?: number;
    }
  | {
      type: "expansion";
      part: TokenWordPart;
      offset: number;
    }
  | { type: "op"; value: string; offset: number }
  | { type: "lparen"; offset: number }
  | { type: "rparen"; offset: number };

/** Find the `]` closing a `[` at `open`, honoring nested brackets, or -1. */
function findBracketEnd(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const c = s.charAt(i);
    if (c === "'" || c === '"') {
      const close = s.indexOf(c, i + 1);
      if (close === -1) return -1;
      i = close;
      continue;
    }
    if (c === "[") depth++;
    else if (c === "]") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Operators tried longest-first. */
const OPS = [
  "<<=",
  ">>=",
  "**=",
  "&&",
  "||",
  "==",
  "!=",
  "<=",
  ">=",
  "<<",
  ">>",
  "**",
  "++",
  "--",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "<",
  ">",
  "&",
  "|",
  "^",
  "~",
  "!",
  "=",
  ",",
  "?",
  ":",
];

function tokenizeArith(
  s: string,
  map: SourceMap,
  options?: ParseOptions,
): ArithTok[] {
  const toks: ArithTok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s.charAt(i);
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
      continue;
    }
    if (c === "`") {
      const bt = scanBacktick(s, i, map);
      toks.push({ type: "expansion", part: bt.part, offset: i });
      i = bt.end;
      continue;
    }
    if (c === "$") {
      const exp = scanExpansion(s, i, map, options);
      if (exp) {
        toks.push({ type: "expansion", part: exp.part, offset: i });
        i = exp.end;
        continue;
      }
    }
    if (c === "(") {
      toks.push({ type: "lparen", offset: i });
      i++;
      continue;
    }
    if (c === ")") {
      toks.push({ type: "rparen", offset: i });
      i++;
      continue;
    }
    if (c === "$") {
      // `$name` in arithmetic context is folded into a ParamExp later; the
      // leading `$` is dropped here since the name token suffices.
      let j = i + 1;
      const next = s.charAt(j);
      if (j < s.length && isNameStart(next)) {
        while (j < s.length && isNameChar(s.charAt(j))) j++;
        toks.push({
          type: "name",
          value: s.slice(i + 1, j),
          offset: i,
          nameOffset: i + 1,
        });
        i = j;
        continue;
      }
      if (j < s.length && (isDigit(next) || specialParams.has(next))) {
        toks.push({
          type: "name",
          value: next,
          offset: i,
          nameOffset: i + 1,
        });
        i += 2;
        continue;
      }
    }
    if (isDigit(c)) {
      let j = i + 1;
      if (c === "0" && (s.charAt(j) === "x" || s.charAt(j) === "X")) {
        j++;
        while (j < s.length && isHexDigit(s.charAt(j))) j++;
      } else {
        while (j < s.length && isDigit(s.charAt(j))) j++;
        // Bash integer base syntax: [base#]n, where base is 2..64.
        if (s.charAt(j) === "#") {
          const base = Number.parseInt(s.slice(i, j), 10);
          if (base >= 2 && base <= 64) {
            const digitsStart = j + 1;
            let k = digitsStart;
            while (k < s.length && isArithBaseDigit(s.charAt(k), base)) k++;
            if (k > digitsStart) {
              toks.push({ type: "num", value: s.slice(i, k), offset: i });
              i = k;
              continue;
            }
          }
        }
      }
      toks.push({ type: "num", value: s.slice(i, j), offset: i });
      i = j;
      continue;
    }
    if (isNameStart(c)) {
      let j = i + 1;
      while (j < s.length && isNameChar(s.charAt(j))) j++;
      const tok: Extract<ArithTok, { type: "name" }> = {
        type: "name",
        value: s.slice(i, j),
        offset: i,
      };
      if (s.charAt(j) === "[") {
        const close = findBracketEnd(s, j);
        if (close !== -1) {
          tok.indexRaw = s.slice(j + 1, close);
          tok.indexOffset = j + 1;
          j = close + 1;
        }
      }
      toks.push(tok);
      i = j;
      continue;
    }
    let matched = false;
    for (const op of OPS) {
      if (s.startsWith(op, i)) {
        toks.push({ type: "op", value: op, offset: i });
        i += op.length;
        matched = true;
        break;
      }
    }
    if (!matched) {
      throw new Error(
        `Unexpected character ${JSON.stringify(c)} in arithmetic at offset ${i}`,
      );
    }
  }
  return toks;
}

/** ===== precedence table (Bash, low number = lower precedence) ===== */

interface BinInfo {
  prec: number;
  rightAssoc?: boolean;
}

const BIN_INFO: Record<string, BinInfo> = {
  ",": { prec: 1 },
  "=": { prec: 2, rightAssoc: true },
  "+=": { prec: 2, rightAssoc: true },
  "-=": { prec: 2, rightAssoc: true },
  "*=": { prec: 2, rightAssoc: true },
  "/=": { prec: 2, rightAssoc: true },
  "%=": { prec: 2, rightAssoc: true },
  "**=": { prec: 2, rightAssoc: true },
  "&=": { prec: 2, rightAssoc: true },
  "|=": { prec: 2, rightAssoc: true },
  "^=": { prec: 2, rightAssoc: true },
  "<<=": { prec: 2, rightAssoc: true },
  ">>=": { prec: 2, rightAssoc: true },
  "?": { prec: 3, rightAssoc: true },
  ":": { prec: 3, rightAssoc: true },
  "||": { prec: 4 },
  "&&": { prec: 5 },
  "|": { prec: 6 },
  "^": { prec: 7 },
  "&": { prec: 8 },
  "==": { prec: 9 },
  "!=": { prec: 9 },
  "<": { prec: 10 },
  "<=": { prec: 10 },
  ">": { prec: 10 },
  ">=": { prec: 10 },
  "<<": { prec: 11 },
  ">>": { prec: 11 },
  "+": { prec: 12 },
  "-": { prec: 12 },
  "*": { prec: 13 },
  "/": { prec: 13 },
  "%": { prec: 13 },
  "**": { prec: 14, rightAssoc: true },
};

const UNARY_PREFIX = new Set(["+", "-", "!", "~", "++", "--"]);

/** ===== parser ===== */

interface Ctx {
  tokens: ArithTok[];
  index: number;
  base: ArithBase;
  map: SourceMap;
  source: string;
  options?: ParseOptions | undefined;
  foldFragment?:
    | ((raw: string, options: ParseOptions | undefined, base: Pos) => Word)
    | undefined;
}

const peek = (ctx: Ctx) => ctx.tokens[ctx.index];
const advance = (ctx: Ctx) => ctx.tokens[ctx.index++];

/**
 * Compute the absolute (pos, end) for a span of arithmetic source.
 * Uses the SourceMap's binary-search `posAt` and translates by the base
 * anchor. The first line of the inner source is on the same line as the
 * containing `(( `, so its column needs the base offset added.
 */
function posOf(ctx: Ctx, offset: number, length = 1): { pos: Pos; end: Pos } {
  return {
    pos: translate(ctx, offset),
    end: translate(ctx, offset + length),
  };
}

function translate(ctx: Ctx, offset: number): Pos {
  const inner = ctx.map.posAt(offset);
  const onFirstLine = inner.line === 1;
  return {
    offset: ctx.base.offset + offset,
    line: ctx.base.line + (inner.line - 1),
    col: onFirstLine ? ctx.base.col + (inner.col - 1) : inner.col,
  };
}

function parseExpr(ctx: Ctx, minPrec: number): ArithExpr {
  let left = parseUnary(ctx);
  while (true) {
    const tok = peek(ctx);
    if (tok?.type !== "op") break;
    const info = BIN_INFO[tok.value];
    if (!info || info.prec < minPrec) break;

    advance(ctx);
    const nextMin = info.rightAssoc ? info.prec : info.prec + 1;
    // Special handling for postfix `++`/`--` is done at primary level.
    const right = parseExpr(ctx, nextMin);
    const node: BinaryArithm = {
      type: "BinaryArithm",
      op: tok.value as BinaryArithmOp,
      x: left,
      y: right,
      pos: left.pos ?? posOf(ctx, tok.offset, tok.value.length).pos,
      end: right.end ?? posOf(ctx, tok.offset, tok.value.length).end,
    };
    left = node;
  }
  return left;
}

function parseUnary(ctx: Ctx): ArithExpr {
  const tok = peek(ctx);
  if (tok && tok.type === "op" && UNARY_PREFIX.has(tok.value)) {
    advance(ctx);
    const operand = parseUnary(ctx);
    const node: UnaryArithm = {
      type: "UnaryArithm",
      op: tok.value as UnaryArithmOp,
      x: operand,
      ...posOf(ctx, tok.offset, tok.value.length),
    };
    return node;
  }
  return parsePostfix(ctx);
}

function parsePostfix(ctx: Ctx): ArithExpr {
  const expr = parsePrimary(ctx);
  const tok = peek(ctx);
  if (tok && tok.type === "op" && (tok.value === "++" || tok.value === "--")) {
    advance(ctx);
    const node: UnaryArithm = {
      type: "UnaryArithm",
      op: tok.value as UnaryArithmOp,
      post: true,
      x: expr,
      pos: expr.pos ?? posOf(ctx, tok.offset, tok.value.length).pos,
      end: posOf(ctx, tok.offset, tok.value.length).end,
    };
    return node;
  }
  return expr;
}

function parsePrimary(ctx: Ctx): ArithExpr {
  const tok = advance(ctx);
  if (!tok) throw new Error("Unexpected end of arithmetic expression");
  if (tok.type === "expansion") {
    const node = convertWordPart(tok.part, ctx.options, ctx.base);
    if (node.type === "ArithExp") {
      const x = node.x;
      if (!x) throw new Error("Empty arithmetic expansion");
      return x;
    }
    if (node.type === "CmdSubst" || node.type === "ParamExp") {
      return node as unknown as ArithExpr;
    }
    throw new Error(
      `Unsupported expansion ${node.type} in arithmetic at offset ${tok.offset}`,
    );
  }
  if (tok.type === "num") {
    return {
      type: "ArithLit",
      value: tok.value,
      ...posOf(ctx, tok.offset, tok.value.length),
    };
  }
  if (tok.type === "name") {
    const nameOffset = tok.nameOffset ?? tok.offset;
    const indexBase =
      tok.indexRaw !== undefined
        ? translate(ctx, tok.indexOffset ?? 0)
        : undefined;
    const param: ParamExp = {
      type: "ParamExp",
      short: true,
      param: {
        type: "Literal",
        value: tok.value,
        ...posOf(ctx, nameOffset, tok.value.length),
      },
      ...posOf(ctx, tok.offset, nameOffset - tok.offset + tok.value.length),
      ...(tok.indexRaw !== undefined && indexBase && ctx.foldFragment
        ? { index: ctx.foldFragment(tok.indexRaw, ctx.options, indexBase) }
        : {}),
    };
    return param;
  }
  if (tok.type === "lparen") {
    const inner = parseExpr(ctx, 0);
    const next = advance(ctx);
    if (next?.type !== "rparen") {
      throw new Error("Expected closing paren in arithmetic");
    }
    return {
      type: "ParenArithm",
      x: inner,
      ...posOf(ctx, tok.offset, next.offset - tok.offset + 1),
    };
  }
  throw new Error(`Unexpected token in arithmetic: ${JSON.stringify(tok)}`);
}
