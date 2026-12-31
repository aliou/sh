import { describe, expect, it } from "vitest";
import type { TestClause } from "../ast";
import { parse } from "../parse";

function testOf(src: string): TestClause {
  const { ast } = parse(src);
  const cmd = ast.body[0]?.command;
  if (cmd?.type !== "TestClause")
    throw new Error(`expected TestClause, got ${cmd?.type}`);
  return cmd;
}

const litWord = (value: string) => ({
  type: "Word",
  parts: [{ type: "Literal", value }],
});

describe("TestClause structured AST", () => {
  it("a single word leaf", () => {
    expect(testOf("[[ foo ]]").x).toMatchAst(litWord("foo"));
  });

  it("binary equality", () => {
    expect(testOf("[[ a == b ]]").x).toMatchAst({
      type: "BinaryTest",
      op: "==",
      x: litWord("a"),
      y: litWord("b"),
    });
  });

  it("binary !=", () => {
    expect(testOf("[[ a != b ]]").x).toMatchAst({
      type: "BinaryTest",
      op: "!=",
      x: litWord("a"),
      y: litWord("b"),
    });
  });

  it.each(["-eq", "-ne", "-lt", "-le", "-gt", "-ge"])(
    "binary numeric comparison %s",
    (op) => {
      expect(testOf(`[[ 2 ${op} 1 ]]`).x).toMatchAst({
        type: "BinaryTest",
        op,
        x: litWord("2"),
        y: litWord("1"),
      });
    },
  );

  it("keeps numeric comparisons in a compound loop condition", () => {
    const loop = parse('while [[ $# -gt 0 && -n "$1" ]]; do :; done').ast
      .body[0]?.command;
    if (loop?.type !== "WhileClause") throw new Error("expected WhileClause");
    expect(loop.cond[0]?.command).toMatchObject({
      type: "TestClause",
      x: {
        type: "BinaryTest",
        op: "&&",
        x: { type: "BinaryTest", op: "-gt" },
        y: { type: "UnaryTest", op: "-n" },
      },
    });
    expect(loop.body[0]?.command.type).toBe("SimpleCommand");
  });

  it.each(['"-gt"', "\\-gt"])(
    "rejects a quoted or escaped %s as a numeric operator",
    (op) => {
      expect(() => parse(`[[ 2 ${op} 1 ]]`)).toThrow();
    },
  );

  it("rejects a numeric comparison without a right operand", () => {
    expect(() => parse("[[ 2 -gt ]]")).toThrow();
  });

  it("binary regex =~", () => {
    expect(testOf("[[ foo =~ bar ]]").x).toMatchAst({
      type: "BinaryTest",
      op: "=~",
      x: litWord("foo"),
      y: litWord("bar"),
    });
  });

  it("unary file test -e", () => {
    expect(testOf("[[ -e file ]]").x).toMatchAst({
      type: "UnaryTest",
      op: "-e",
      x: litWord("file"),
    });
  });

  it("unary string -z", () => {
    expect(testOf("[[ -z $foo ]]").x).toMatchAst({
      type: "UnaryTest",
      op: "-z",
      x: {
        type: "Word",
        parts: [
          {
            type: "ParamExp",
            short: true,
            param: { type: "Literal", value: "foo" },
          },
        ],
      },
    });
  });

  it("negation !", () => {
    expect(testOf("[[ ! a ]]").x).toMatchAst({
      type: "UnaryTest",
      op: "!",
      x: litWord("a"),
    });
  });

  it("&& has higher precedence than ||", () => {
    expect(testOf("[[ a || b && c ]]").x).toMatchAst({
      type: "BinaryTest",
      op: "||",
      x: litWord("a"),
      y: {
        type: "BinaryTest",
        op: "&&",
        x: litWord("b"),
        y: litWord("c"),
      },
    });
  });

  it("parens override precedence", () => {
    expect(testOf("[[ (a || b) && c ]]").x).toMatchAst({
      type: "BinaryTest",
      op: "&&",
      x: {
        type: "ParenTest",
        x: {
          type: "BinaryTest",
          op: "||",
          x: litWord("a"),
          y: litWord("b"),
        },
      },
      y: litWord("c"),
    });
  });

  it("file comparison -ef", () => {
    expect(testOf("[[ a -ef b ]]").x).toMatchAst({
      type: "BinaryTest",
      op: "-ef",
      x: litWord("a"),
      y: litWord("b"),
    });
  });

  it("treats '#' as a literal inside [[ ]], not a comment", () => {
    expect(testOf("[[ a == #b ]]").x).toMatchAst({
      type: "BinaryTest",
      op: "==",
      x: litWord("a"),
      y: litWord("#b"),
    });
  });

  it("treats '#' as a word continuation inside [[ ]]", () => {
    expect(testOf("[[ -n $foo#bar ]]").x).toMatchAst({
      type: "UnaryTest",
      op: "-n",
      x: {
        type: "Word",
        parts: [
          {
            type: "ParamExp",
            short: true,
            param: { type: "Literal", value: "foo" },
          },
          { type: "Literal", value: "#bar" },
        ],
      },
    });
  });
});
