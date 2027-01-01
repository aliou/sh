import { describe, expect, it } from "vitest";
import type {
  ArithExpr,
  CmdSubst,
  ParamExp,
  Pos,
  SimpleCommand,
  WhileClause,
} from "../ast";
import { parse } from "../parse";

function substOf(src: string, index: number): CmdSubst {
  const cmd = expectDefined(parse(src).ast.body[0]).command as SimpleCommand;
  const part = expectDefined(
    expectDefined(expectDefined(cmd.words)[index]).parts[0],
  );
  if (part.type !== "CmdSubst") throw new Error("expected CmdSubst");
  return part;
}

function innerName(cmd: SimpleCommand): Pos {
  const part = expectDefined(
    expectDefined(expectDefined(cmd.words)[0]).parts[0],
  );
  if (part.type !== "Literal") throw new Error("expected Literal");
  return expectDefined(part.pos);
}

function expectDefined<T>(value: T | undefined): T {
  expect(value).toBeDefined();
  if (value === undefined) throw new Error("expected value to be defined");
  return value;
}

describe("position tracking", () => {
  it("attaches pos/end to the program", () => {
    const { ast } = parse("foo bar");
    expect(ast.pos).toEqual<Pos>({ offset: 0, line: 1, col: 1 });
    expect(ast.end).toEqual<Pos>({ offset: 7, line: 1, col: 8 });
  });

  it("attaches pos/end to simple commands and words", () => {
    const { ast } = parse("foo bar");
    const stmt = expectDefined(ast.body[0]);
    expect(stmt.pos).toEqual<Pos>({ offset: 0, line: 1, col: 1 });
    expect(stmt.end).toEqual<Pos>({ offset: 7, line: 1, col: 8 });
    const cmd = stmt.command as SimpleCommand;
    expect(cmd.pos).toEqual<Pos>({ offset: 0, line: 1, col: 1 });
    expect(cmd.end).toEqual<Pos>({ offset: 7, line: 1, col: 8 });
    const [foo, bar] = expectDefined(cmd.words);
    expect(expectDefined(foo).pos).toEqual<Pos>({ offset: 0, line: 1, col: 1 });
    expect(expectDefined(foo).end).toEqual<Pos>({ offset: 3, line: 1, col: 4 });
    expect(expectDefined(bar).pos).toEqual<Pos>({ offset: 4, line: 1, col: 5 });
    expect(expectDefined(bar).end).toEqual<Pos>({ offset: 7, line: 1, col: 8 });
  });

  it("tracks line and column across newlines", () => {
    const { ast } = parse("foo\nbar");
    const second = expectDefined(ast.body[1]);
    expect(second.pos).toEqual<Pos>({ offset: 4, line: 2, col: 1 });
    expect(second.end).toEqual<Pos>({ offset: 7, line: 2, col: 4 });
  });

  it("spans control flow statements from keyword to terminator", () => {
    const src = "while true; do echo hi; done";
    const { ast } = parse(src);
    const wh = expectDefined(ast.body[0]).command as WhileClause;
    expect(wh.pos).toEqual<Pos>({ offset: 0, line: 1, col: 1 });
    expect(wh.end).toEqual<Pos>({ offset: src.length, line: 1, col: 29 });
  });

  it("handles tabs as a single column", () => {
    const { ast } = parse("\tfoo");
    const stmt = expectDefined(ast.body[0]);
    expect(stmt.pos).toEqual<Pos>({ offset: 1, line: 1, col: 2 });
  });

  it("attaches pos/end to expansions inside words", () => {
    const { ast } = parse("echo $foo");
    const cmd = expectDefined(ast.body[0]).command as SimpleCommand;
    const word = expectDefined(expectDefined(cmd.words)[1]);
    const expansion = expectDefined(word.parts[0]);
    expect(expansion.type).toBe("ParamExp");
    expect(expansion.pos).toEqual<Pos>({ offset: 5, line: 1, col: 6 });
    expect(expansion.end).toEqual<Pos>({ offset: 9, line: 1, col: 10 });
  });

  it("anchors statements inside command substitution to the source", () => {
    const src = "echo $(rm -rf x)";
    const subst = substOf(src, 1);
    expect(subst.pos).toEqual<Pos>({ offset: 5, line: 1, col: 6 });
    const stmt = expectDefined(subst.stmts[0]);
    expect(stmt.pos).toEqual<Pos>({ offset: 7, line: 1, col: 8 });
    expect(stmt.end).toEqual<Pos>({ offset: 15, line: 1, col: 16 });
    const cmd = stmt.command as SimpleCommand;
    expect(cmd.pos).toEqual<Pos>({ offset: 7, line: 1, col: 8 });
    expect(innerName(cmd)).toEqual<Pos>({ offset: 7, line: 1, col: 8 });
  });

  it("anchors statements inside backticks to the source", () => {
    const src = "echo `rm -rf x`";
    const subst = substOf(src, 1);
    expect(subst.pos).toEqual<Pos>({ offset: 5, line: 1, col: 6 });
    const stmt = expectDefined(subst.stmts[0]);
    expect(stmt.pos).toEqual<Pos>({ offset: 6, line: 1, col: 7 });
    const cmd = stmt.command as SimpleCommand;
    expect(innerName(cmd)).toEqual<Pos>({ offset: 6, line: 1, col: 7 });
  });

  it("anchors statements inside process substitution to the source", () => {
    const src = "cat <(rm -rf x)";
    const cmd = expectDefined(parse(src).ast.body[0]).command as SimpleCommand;
    const part = expectDefined(
      expectDefined(expectDefined(cmd.words)[1]).parts[0],
    );
    if (part.type !== "ProcSubst") throw new Error("expected ProcSubst");
    expect(part.pos).toEqual<Pos>({ offset: 4, line: 1, col: 5 });
    const stmt = expectDefined(part.stmts[0]);
    expect(stmt.pos).toEqual<Pos>({ offset: 6, line: 1, col: 7 });
    const inner = stmt.command as SimpleCommand;
    expect(innerName(inner)).toEqual<Pos>({ offset: 6, line: 1, col: 7 });
  });

  it("anchors nested command substitution bodies to the source", () => {
    const src = "echo $(echo $(rm -rf x))";
    const outer = substOf(src, 1);
    const outerStmt = expectDefined(outer.stmts[0]);
    const outerCmd = outerStmt.command as SimpleCommand;
    const inner = expectDefined(
      expectDefined(expectDefined(outerCmd.words)[1]).parts[0],
    );
    if (inner.type !== "CmdSubst") throw new Error("expected CmdSubst");
    expect(inner.pos).toEqual<Pos>({ offset: 12, line: 1, col: 13 });
    expect(inner.end).toEqual<Pos>({ offset: 23, line: 1, col: 24 });
    const stmt = expectDefined(inner.stmts[0]);
    expect(stmt.pos).toEqual<Pos>({ offset: 14, line: 1, col: 15 });
    expect(innerName(stmt.command as SimpleCommand)).toEqual<Pos>({
      offset: 14,
      line: 1,
      col: 15,
    });
  });

  it("anchors backticks nested inside command substitution to the source", () => {
    const src = "echo $(echo `rm -rf x`)";
    const outer = substOf(src, 1);
    const outerStmt = expectDefined(outer.stmts[0]);
    const outerCmd = outerStmt.command as SimpleCommand;
    const inner = expectDefined(
      expectDefined(expectDefined(outerCmd.words)[1]).parts[0],
    );
    if (inner.type !== "CmdSubst") throw new Error("expected CmdSubst");
    expect(inner.pos).toEqual<Pos>({ offset: 12, line: 1, col: 13 });
    const stmt = expectDefined(inner.stmts[0]);
    expect(stmt.pos).toEqual<Pos>({ offset: 13, line: 1, col: 14 });
    expect(innerName(stmt.command as SimpleCommand)).toEqual<Pos>({
      offset: 13,
      line: 1,
      col: 14,
    });
  });

  it("anchors nested bodies inside process substitution to the source", () => {
    const src = "cat <(echo $(rm -rf x))";
    const cmd = expectDefined(parse(src).ast.body[0]).command as SimpleCommand;
    const proc = expectDefined(
      expectDefined(expectDefined(cmd.words)[1]).parts[0],
    );
    if (proc.type !== "ProcSubst") throw new Error("expected ProcSubst");
    const outerStmt = expectDefined(proc.stmts[0]);
    const outerCmd = outerStmt.command as SimpleCommand;
    const inner = expectDefined(
      expectDefined(expectDefined(outerCmd.words)[1]).parts[0],
    );
    if (inner.type !== "CmdSubst") throw new Error("expected CmdSubst");
    const stmt = expectDefined(inner.stmts[0]);
    expect(innerName(stmt.command as SimpleCommand)).toEqual<Pos>({
      offset: 13,
      line: 1,
      col: 14,
    });
  });

  it.each([
    { expansion: "$(echo x)", col: 5 },
    { expansion: "`echo x`", col: 4 },
  ])("anchors $expansion inside a nested heredoc", ({ expansion, col }) => {
    const src = `echo $(cat <<EOF\n  ${expansion}\nEOF\n)`;
    const outer = substOf(src, 1);
    const cat = outer.stmts[0]?.command;
    if (cat?.type !== "SimpleCommand") throw new Error("expected cat command");
    const heredoc = expectDefined(cat.redirects?.[0]?.heredoc);
    const subst = heredoc.parts.find((part) => part.type === "CmdSubst");
    const stmt = expectDefined(subst?.stmts[0]);
    const offset = src.indexOf("echo x");
    expect(stmt.pos).toEqual<Pos>({ offset, line: 2, col });
    expect(stmt.end).toEqual<Pos>({
      offset: offset + 6,
      line: 2,
      col: col + 6,
    });
    const cmd = stmt.command;
    if (cmd.type !== "SimpleCommand") throw new Error("expected echo command");
    const name = expectDefined(cmd.words?.[0]);
    expect(name.pos).toEqual(stmt.pos);
    expect(name.end).toEqual<Pos>({
      offset: offset + 4,
      line: 2,
      col: col + 4,
    });
    expect(expectDefined(name.parts[0]).pos).toEqual(name.pos);
    expect(expectDefined(name.parts[0]).end).toEqual(name.end);
  });

  it("excludes the closing quote from double-quoted literal positions", () => {
    const src = 'echo "hello"';
    const cmd = expectDefined(parse(src).ast.body[0]).command as SimpleCommand;
    const part = expectDefined(
      expectDefined(expectDefined(cmd.words)[1]).parts[0],
    );
    if (part.type !== "DblQuoted") throw new Error("expected DblQuoted");
    const lit = expectDefined(expectDefined(part.parts)[0]);
    if (lit.type !== "Literal") throw new Error("expected Literal");
    expect(
      src.slice(expectDefined(lit.pos).offset, expectDefined(lit.end).offset),
    ).toBe("hello");
  });

  it("attaches positions to parameter expansion names and operands", () => {
    const src = 'echo ${a:-"b c"}';
    const cmd = expectDefined(parse(src).ast.body[0]).command as SimpleCommand;
    const part = expectDefined(
      expectDefined(expectDefined(cmd.words)[1]).parts[0],
    );
    if (part.type !== "ParamExp") throw new Error("expected ParamExp");
    const name = expectDefined(part.param);
    expect(
      src.slice(expectDefined(name.pos).offset, expectDefined(name.end).offset),
    ).toBe("a");
    const word = expectDefined(expectDefined(part.exp).word);
    expect(
      src.slice(expectDefined(word.pos).offset, expectDefined(word.end).offset),
    ).toBe('"b c"');
  });

  it("attaches positions to arithmetic variables", () => {
    const src = "echo $((ab))";
    const cmd = expectDefined(parse(src).ast.body[0]).command as SimpleCommand;
    const part = expectDefined(
      expectDefined(expectDefined(cmd.words)[1]).parts[0],
    );
    if (part.type !== "ArithExp") throw new Error("expected ArithExp");
    const operand = expectDefined(part.x) as ArithExpr;
    if (operand.type !== "ParamExp") throw new Error("expected ParamExp");
    const name = expectDefined(operand.param);
    expect(
      src.slice(expectDefined(name.pos).offset, expectDefined(name.end).offset),
    ).toBe("ab");
  });

  it("ends a heredoc redirect at its delimiter", () => {
    const src = "cat <<EOF\nhi\nEOF";
    const cmd = expectDefined(parse(src).ast.body[0]).command as SimpleCommand;
    const redir = expectDefined(expectDefined(cmd.redirects)[0]);
    expect(
      src.slice(
        expectDefined(redir.pos).offset,
        expectDefined(redir.end).offset,
      ),
    ).toBe("<<EOF");
  });

  it("extends the program range over a leading comment", () => {
    const src = "# comment\necho hi";
    const { ast } = parse(src, { keepComments: true });
    expect(ast.pos).toEqual<Pos>({ offset: 0, line: 1, col: 1 });
  });

  it("parses expansions and indexing inside arithmetic", () => {
    const cases: [string, string][] = [
      ["echo $(( ${a} + 1 ))", "${a}"],
      ["echo $(( $(a) + 1 ))", "$(a)"],
      ["echo $(( `a` + 1 ))", "`a`"],
    ];
    for (const [src, expected] of cases) {
      const { ast } = parse(src);
      const cmd = expectDefined(ast.body[0]).command as SimpleCommand;
      const part = expectDefined(
        expectDefined(expectDefined(cmd.words)[1]).parts[0],
      );
      if (part.type !== "ArithExp") throw new Error("expected ArithExp");
      let node = expectDefined(part.x);
      while (node.type === "BinaryArithm" || node.type === "ParenArithm") {
        node = expectDefined(node.x);
      }
      expect(ast).toBeDefined();
      expect(
        src.slice(
          expectDefined(node.pos).offset,
          expectDefined(node.end).offset,
        ),
      ).toBe(expected);
    }
  });

  it("parses array indexing inside arithmetic", () => {
    const src = "echo $((a[i+1]+1))";
    const cmd = expectDefined(parse(src).ast.body[0]).command as SimpleCommand;
    const part = expectDefined(
      expectDefined(expectDefined(cmd.words)[1]).parts[0],
    );
    if (part.type !== "ArithExp") throw new Error("expected ArithExp");
    let node = expectDefined(part.x);
    while (node.type === "BinaryArithm") node = expectDefined(node.x);
    if (node.type !== "ParamExp") throw new Error("expected ParamExp");
    const index = expectDefined(node.index);
    expect(
      src.slice(
        expectDefined(index.pos).offset,
        expectDefined(index.end).offset,
      ),
    ).toBe("i+1");
  });

  it("tracks line and col for statements across newlines inside substitution", () => {
    const src = "echo $(echo a\necho b)";
    const subst = substOf(src, 1);
    const second = expectDefined(subst.stmts[1]);
    expect(second.pos).toEqual<Pos>({
      offset: src.indexOf("echo b"),
      line: 2,
      col: 1,
    });
  });

  it("keeps literal positions before escaped characters and continuations", () => {
    const { ast } = parse("echo a\\ \\" + "\nb");
    const cmd = expectDefined(ast.body[0]).command as SimpleCommand;
    const word = expectDefined(expectDefined(cmd.words)[1]);
    const [a, space, b] = word.parts;
    expect(a).toMatchObject({
      type: "Literal",
      value: "a",
      pos: { offset: 5, line: 1, col: 6 },
      end: { offset: 6, line: 1, col: 7 },
    });
    expect(space).toMatchObject({
      type: "Literal",
      value: " ",
      escaped: true,
      pos: { offset: 6, line: 1, col: 7 },
      end: { offset: 8, line: 1, col: 9 },
    });
    expect(b).toMatchObject({
      type: "Literal",
      value: "b",
      pos: { offset: 10, line: 2, col: 1 },
      end: { offset: 11, line: 2, col: 2 },
    });
  });
});
