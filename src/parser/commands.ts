import type {
  ArithCmd,
  ArrayElem,
  Assignment,
  Command,
  CoprocClause,
  FunctionDecl,
  Pos,
  Redirect,
  SimpleCommand,
  Statement,
  TimeClause,
  Word,
} from "../ast";
import { checkLang, isZsh } from "../dialect";
import type { Token, TokenWordPart } from "../tokenizer";
import { tokenPartsText } from "../tokenizer";
import { parseArithmetic } from "./arith-parser";
import { isCaseItemEnd, parseCaseClause } from "./case";
import {
  parseBlock,
  parseIfClause,
  parseSubshell,
  parseWhileClause,
} from "./clauses";
import { DECL_KEYWORDS } from "./constants";
import { parseDeclClause, parseLetClause } from "./decl-let";
import { PositionedError } from "./errors";
import { parseForOrCStyleLoop, parseSelectClause } from "./iterators";
import {
  parseRedirect,
  parseTrailingRedirects,
  withSuppressedTrailingRedirects,
} from "./redirects";
import { type ParserState, ZERO_POS } from "./state";
import { parseTestClause } from "./test-clause";
import {
  convertWordPart,
  sliceLitPart,
  splitIndexedArrayElem,
  wordFromShellSource,
  wordFromToken,
} from "./words";

export function wrapStatement(command: Command): Statement {
  return {
    type: "Statement",
    command,
    pos: command.pos ?? ZERO_POS,
    end: command.end ?? ZERO_POS,
  };
}

export function parseStatement(s: ParserState): Statement {
  const startTok = s.peek();
  const startPos = startTok?.pos ?? ZERO_POS;
  let negated = false;
  if (s.matchOp("!")) {
    s.consume();
    s.skipSeparators();
    negated = true;
  }
  const command = parseLogical(s);
  let background = false;
  if (s.matchOp("&")) {
    s.consume();
    background = true;
    if (s.matchOp(";") && !isCaseItemEnd(s) && !isZsh(s.options.dialect)) {
      throw new Error("`&` cannot be followed by `;`");
    }
  }
  const endPos = s.lastEnd() ?? startPos;
  const statement: Statement = {
    type: "Statement",
    command,
    pos: startPos,
    end: endPos,
  };
  if (background) {
    statement.background = true;
  }
  if (negated) {
    statement.negated = true;
  }
  return statement;
}

export function parseLogical(s: ParserState): Command {
  let leftCommand = parsePipeline(s);
  while (s.matchOp("&&") || s.matchOp("||")) {
    const opToken = s.consume();
    if (opToken.type !== "op") {
      throw new Error("Expected logical operator");
    }
    const rightCommand = parseContinuationCommand(s, opToken, () =>
      parsePipeline(s),
    );
    const left = wrapStatement(leftCommand);
    const right = wrapStatement(rightCommand);
    leftCommand = {
      type: "Logical",
      op: opToken.value === "&&" ? "and" : "or",
      left,
      right,
      pos: left.pos ?? ZERO_POS,
      end: right.end ?? ZERO_POS,
    };
  }
  return leftCommand;
}

export function parsePipeline(s: ParserState): Command {
  const first = parseCommandAtom(s);
  if (!s.matchOp("|") && !s.matchOp("|&")) {
    return first;
  }
  const firstStmt = wrapStatement(first);
  const commands: Statement[] = [firstStmt];
  while (s.matchOp("|") || s.matchOp("|&")) {
    const opToken = s.consume();
    if (opToken.type !== "op") {
      throw new Error("Expected pipe operator");
    }
    const next = parseContinuationCommand(s, opToken, () =>
      parseCommandAtom(s),
    );
    commands.push(wrapStatement(next));
  }
  const last = commands[commands.length - 1];
  return {
    type: "Pipeline",
    commands,
    pos: firstStmt.pos ?? ZERO_POS,
    end: last?.end ?? firstStmt.end ?? ZERO_POS,
  };
}

function parseContinuationCommand(
  s: ParserState,
  opToken: Token & { type: "op" },
  parse: () => Command,
): Command {
  s.skipSeparators({ semicolon: false });
  const afterSkip = s.index;
  try {
    return parse();
  } catch (e) {
    if (e instanceof Error && s.index === afterSkip) {
      throw new PositionedError(
        `\`${opToken.value}\` must be followed by a statement`,
        opToken.pos,
      );
    }
    throw e;
  }
}

const KEYWORD_PARSERS = new Map<string, (s: ParserState) => Command>([
  ["if", parseIfClause],
  ["while", (s) => parseWhileClause(s, false)],
  ["until", (s) => parseWhileClause(s, true)],
  ["for", parseForOrCStyleLoop],
  ["select", parseSelectClause],
  ["case", parseCaseClause],
  ["time", parseTimeClause],
  ["coproc", parseCoprocClause],
  ["[[", parseTestClause],
  ["function", parseFunctionDecl],
  ["let", parseLetClause],
  ...[...DECL_KEYWORDS].map((keyword) => [keyword, parseDeclClause] as const),
]);

const FUNC_DECL_FIRST = new Set([...DECL_KEYWORDS, "let"]);

function keywordValue(token: Token | undefined): string | undefined {
  if (token?.type !== "word" || token.parts.length !== 1) return undefined;
  const part = token.parts[0];
  return part?.type === "lit" ? part.value : undefined;
}

export function parseCommandAtom(s: ParserState): Command {
  const keyword = keywordValue(s.peek());
  if (keyword !== undefined && !FUNC_DECL_FIRST.has(keyword)) {
    const parser = KEYWORD_PARSERS.get(keyword);
    if (parser) return parser(s);
  }
  if (looksLikeFuncDecl(s)) {
    return parseFunctionDecl(s);
  }
  if (s.peek()?.type === "arith-cmd") {
    return consumeArithCmd(s);
  }
  if (s.matchSymbol("(")) {
    return parseSubshell(s);
  }
  if (s.matchSymbol("{")) {
    return parseBlock(s);
  }
  if (keyword !== undefined) {
    const parser = KEYWORD_PARSERS.get(keyword);
    if (parser) return parser(s);
  }
  return parseSimpleCommand(s);
}

function consumeArithCmd(s: ParserState): ArithCmd {
  const token = s.consume();
  if (token.type !== "arith-cmd")
    throw new Error("Expected arithmetic command");
  checkLang(s.options.dialect, token.pos, "(( ))", ["bash", "mksh", "zsh"]);
  const x = parseArithmetic(
    token.expr,
    {
      offset: token.innerOffset,
      line: token.pos.line,
      col: token.pos.col + 2,
    },
    s.options,
    wordFromShellSource,
  );
  const cmd: ArithCmd = {
    type: "ArithCmd",
    pos: token.pos,
    end: token.end,
  };
  if (x) cmd.x = x;
  return cmd;
}

function parseTimeClause(s: ParserState): TimeClause {
  const head = s.consumeKeyword("time");
  const command = parseStatement(s);
  return {
    type: "TimeClause",
    command,
    pos: head.pos,
    end: command.end ?? head.end,
  };
}

function parseCoprocClause(s: ParserState): CoprocClause {
  const head = s.consumeKeyword("coproc");
  checkLang(s.options.dialect, head.pos, "coproc", ["bash", "zsh"]);
  if (s.matchWord() && s.peekToken(1)?.type === "symbol") {
    const nameToken = s.peek();
    if (
      nameToken?.type === "word" &&
      s.peekToken(1)?.type === "symbol" &&
      (s.peekToken(1) as { value: string }).value === "{"
    ) {
      const name = tokenPartsText(nameToken.parts);
      s.consume();
      const body = withSuppressedTrailingRedirects(s, () => parseStatement(s));
      const node: CoprocClause = {
        type: "CoprocClause",
        name,
        body,
        pos: head.pos,
        end: body.end ?? head.end,
      };
      parseTrailingRedirects(s, node);
      return node;
    }
  }
  const body = withSuppressedTrailingRedirects(s, () => parseStatement(s));
  const node: CoprocClause = {
    type: "CoprocClause",
    body,
    pos: head.pos,
    end: body.end ?? head.end,
  };
  parseTrailingRedirects(s, node);
  return node;
}

function looksLikeFuncDecl(s: ParserState): boolean {
  const name = s.peek();
  const next = s.peekToken(1);
  const nextNext = s.peekToken(2);
  if (
    name?.type !== "word" ||
    next?.type !== "symbol" ||
    next.value !== "(" ||
    nextNext?.type !== "symbol" ||
    nextNext.value !== ")"
  ) {
    return false;
  }
  for (let i = 3; ; i++) {
    const tok = s.peekToken(i);
    if (!tok) return false;
    if (tok.type === "comment" || tok.type === "newline") continue;
    return tok.type === "symbol" && (tok.value === "{" || tok.value === "(");
  }
}

function parseFunctionDecl(s: ParserState): FunctionDecl {
  let startPos: Pos | undefined;
  if (s.matchKeyword("function")) {
    const fk = s.consumeKeyword("function");
    checkLang(s.options.dialect, fk.pos, "function", ["bash", "mksh", "zsh"]);
    startPos = fk.pos;
  }
  const nameToken = s.consume();
  if (nameToken.type !== "word") {
    throw new Error("Expected function name");
  }
  if (!startPos) startPos = nameToken.pos;
  const name = tokenPartsText(nameToken.parts);
  if (s.matchSymbol("(")) {
    s.consumeSymbol("(");
    s.consumeSymbol(")");
  }
  s.skipSeparators();
  if (s.matchSymbol("{")) {
    // Redirects after the body block belong to the FunctionDecl, not the
    // (inlined) Block, so capture them here.
    const block = withSuppressedTrailingRedirects(s, () => parseBlock(s));
    const node: FunctionDecl = {
      type: "FunctionDecl",
      name,
      body: block.body,
      pos: startPos,
      end: block.end ?? startPos,
    };
    parseTrailingRedirects(s, node);
    return node;
  }
  if (s.matchSymbol("(")) {
    const sub = parseSubshell(s);
    const node: FunctionDecl = {
      type: "FunctionDecl",
      name,
      body: [wrapStatement(sub)],
      pos: startPos,
      end: sub.end ?? startPos,
    };
    return node;
  }
  throw new Error("Expected function body block");
}

export function parseSimpleCommand(s: ParserState): SimpleCommand {
  const startPos = s.peek()?.pos ?? ZERO_POS;
  const words: Word[] = [];
  const assignments: Assignment[] = [];
  const redirects: Redirect[] = [];
  let sawWord = false;

  while (true) {
    if (s.matchWord()) {
      const token = s.peek();
      if (token?.type !== "word") {
        throw new Error("Expected word token");
      }

      if (!sawWord) {
        const assignment = tryParseAssignment(s, token);
        if (assignment) {
          assignments.push(assignment);
          continue;
        }
      }

      s.consume();
      sawWord = true;
      words.push(wordFromToken(token, s.options));
      continue;
    }

    if (s.matchRedir()) {
      redirects.push(parseRedirect(s));
      continue;
    }

    break;
  }

  if (
    words.length === 0 &&
    assignments.length === 0 &&
    redirects.length === 0
  ) {
    throw new Error("Expected a command word");
  }

  const endPos = s.lastEnd() ?? startPos;
  const command: SimpleCommand = {
    type: "SimpleCommand",
    pos: startPos,
    end: endPos,
  };
  if (words.length > 0) {
    command.words = words;
  }
  if (assignments.length > 0) {
    command.assignments = assignments;
  }
  if (redirects.length > 0) {
    command.redirects = redirects;
  }
  return command;
}

/**
 * Try to parse an assignment from a word token.
 * Consumes tokens itself if it matches; returns undefined otherwise.
 */
export function tryParseAssignment(
  s: ParserState,
  token: Token & { type: "word" },
): Assignment | undefined {
  const parts = token.parts;
  // The NAME must be built from plain unescaped literals; the delimiter
  // (`=` or `+=`) must be an unescaped literal character. Anything else
  // (quoted text, escapes, expansions) before the delimiter means the
  // word is not an assignment, matching bash.
  let name = "";
  let append = false;
  let delimPartIdx = -1;
  let delimCharIdx = -1;
  for (let p = 0; p < parts.length; p++) {
    const part = parts[p];
    if (part?.type !== "lit" || part.escaped === true) {
      return undefined;
    }
    const eq = part.value.indexOf("=");
    if (eq === -1) {
      name += part.value;
      continue;
    }
    if (eq > 0 && part.value.charAt(eq - 1) === "+") {
      append = true;
      name += part.value.slice(0, eq - 1);
    } else {
      name += part.value.slice(0, eq);
    }
    delimPartIdx = p;
    delimCharIdx = eq;
    break;
  }
  if (delimPartIdx === -1) return undefined;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return undefined;

  const delimPart = parts[delimPartIdx] as TokenWordPart & { type: "lit" };
  const valueParts: TokenWordPart[] = [];
  const head = sliceLitPart(
    delimPart,
    delimCharIdx + 1,
    delimPart.value.length,
  );
  if (head) valueParts.push(head);
  valueParts.push(...parts.slice(delimPartIdx + 1));

  const nextToken = s.peekToken(1);
  if (
    valueParts.length === 0 &&
    nextToken?.type === "symbol" &&
    (nextToken as { value: string }).value === "("
  ) {
    checkLang(s.options.dialect, token.pos, "array assignment", [
      "bash",
      "mksh",
      "zsh",
    ]);
    s.consume(); // consume the NAME= word
    return parseArrayAssignment(s, name, append, token.pos);
  }

  if (append) {
    checkLang(s.options.dialect, token.pos, "+=", ["bash", "mksh", "zsh"]);
  }

  s.consume();

  const assignment: Assignment = {
    type: "Assignment",
    name,
    pos: token.pos,
    end: token.end,
  };
  if (append) assignment.append = true;
  if (valueParts.length > 0) {
    assignment.value = {
      type: "Word",
      parts: valueParts.map((p) => convertWordPart(p, s.options)),
      pos: valueParts[0]?.pos ?? token.pos,
      end: token.end,
    };
  }
  return assignment;
}

function parseArrayAssignment(
  s: ParserState,
  name: string,
  append: boolean,
  startPos: Pos,
): Assignment {
  const open = s.consumeSymbol("(");
  const elems: ArrayElem[] = [];

  while (!s.matchSymbol(")")) {
    if (s.isEof()) {
      throw new Error("Unclosed array expression");
    }
    if (s.matchOp(";") && isZsh(s.options.dialect)) {
      s.consume();
      continue;
    }
    if (s.matchNewline()) {
      s.consume();
      continue;
    }
    if (s.matchComment()) {
      s.consumeComment();
      continue;
    }

    const token = s.consume();
    if (token.type !== "word") {
      throw new Error("Expected word in array expression");
    }

    // Indexed element `[index]=value`: match the boundary on literal
    // text only, keeping structured index/value parts so expansions
    // like `[0$(cmd)]=$(cmd2)` stay visible (do not flatten with
    // tokenPartsText, which erases substitution parts).
    const split = splitIndexedArrayElem(token.parts);
    if (split) {
      const indexParts = split.index.map((p) => convertWordPart(p, s.options));
      const elem: ArrayElem = {
        type: "ArrayElem",
        index: {
          type: "Word",
          parts: indexParts,
          pos: indexParts[0]?.pos ?? token.pos,
          end: indexParts[indexParts.length - 1]?.end ?? token.end,
        },
        pos: token.pos,
        end: token.end,
      };
      if (split.value.length > 0) {
        const valueParts = split.value.map((p) =>
          convertWordPart(p, s.options),
        );
        elem.value = {
          type: "Word",
          parts: valueParts,
          pos: valueParts[0]?.pos ?? token.pos,
          end: valueParts[valueParts.length - 1]?.end ?? token.end,
        };
      }
      elems.push(elem);
    } else {
      elems.push({
        type: "ArrayElem",
        value: wordFromToken(token, s.options),
        pos: token.pos,
        end: token.end,
      });
    }
  }

  const close = s.consumeSymbol(")");

  const assignment: Assignment = {
    type: "Assignment",
    name,
    array: {
      type: "ArrayExpr",
      elems,
      pos: open.pos,
      end: close.end,
    },
    pos: startPos,
    end: close.end,
  };
  if (append) assignment.append = true;
  return assignment;
}
