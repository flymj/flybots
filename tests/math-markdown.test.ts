// Which text in a reply is a formula. Desktop and iOS share the rules (renderer/state/math.ts).
import { describe, expect, test } from "bun:test"
import { renderMarkdown } from "../src/renderer/state/markdown.ts"

const unescape = (text: string): string => text.replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, "\"").replace(/&amp;/gu, "&")
/** Each formula found, display ones marked with a leading "D ". */
const found = (text: string): string[] => [...renderMarkdown(text).matchAll(/class="math( math-display)?" data-math="([^"]*)"/gu)]
  .map((match) => `${match[1] === undefined ? "" : "D "}${unescape(match[2]!)}`)

describe("formulas in a reply", () => {
  test("every notation models use is read", () => {
    expect(found("由 $E=mc^2$ 与 \\(a_1*b_1*c\\) 得")).toEqual(["E=mc^2", "a_1*b_1*c"])
    expect(found("loose $ x^2 $, the $n$th, $k$-means, $速度=1$")).toEqual(["x^2", "n", "k", "速度=1"])
    expect(found("so $$x+1$$ here, and \\[y+1\\] too")).toEqual(["D x+1", "D y+1"])
    expect(found("$$\nx\n= y\n- z\n$$")).toEqual(["D x\n= y\n- z"])
    expect(found("\\[\nx_1 \\\\\n\n# y\n\\]")).toEqual(["D x_1 \\\\\n\n# y"])
    expect(found("\\begin{align*}\na &= b \\\\\nc &= d\n\\end{align*}")).toEqual(["D \\begin{align*}\na &= b \\\\\nc &= d\n\\end{align*}"])
    expect(found("```math\n\\frac{a}{b}\n```")).toEqual(["D \\frac{a}{b}"])
  })

  test("a display formula may open at the end of a sentence and close before one", () => {
    const html = renderMarkdown("损失函数如下：$$\nL\n= -\\sum y\n$$其中 $y$ 是标签")
    expect(found("损失函数如下：$$\nL\n= -\\sum y\n$$其中 $y$ 是标签")).toEqual(["D L\n= -\\sum y", "y"])
    expect(html).toContain("<p>损失函数如下：</p>")
    expect(html).not.toContain("<h1>")
  })

  test("formulas in lists, quotes and tables", () => {
    expect(found("1. 第一步：\n   $$\n   a+b\n   $$\n2. 第二步\n\n    \\[\n    c+d\n    \\]\n")).toEqual(["D a+b", "D c+d"])
    expect(found("- 公式\n  $$\na+b\n$$")).toEqual(["D a+b"]) // unindented inside the item
    expect(found("> $$\n> a+b\n> $$")).toEqual(["D a+b"])
    const table = renderMarkdown("| 名称 | 公式 |\n|---|---|\n| 条件概率 | $P(A|B)$ |\n| 范围 | \\(|x|<1\\) |")
    expect(table).toContain('data-math="P(A|B)"')
    expect(table).toContain('data-math="|x|&lt;1"')
    expect(table.match(/<td>/gu)).toHaveLength(4)
  })

  test("money, shell variables, code and escaped brackets stay text", () => {
    for (const text of [
      "It costs $5 and $10.", "从$100涨到$200", "$5/月，涨到$", "$5-$10", "a \\$5 fee and $", "$HOME 和 $PATH", "$HOME/bin:$PATH", "$MY_HOME=$OTHER",
      "`$x^2$` and `\\(y\\)`", "```sh\necho $$\n$x^2$\n```", "引用 \\[1\\] 与 \\[link\\](https://example.com)", "$$", "未完 $$x^2", "未完 \\(x^2",
      "| a | b |\n|---|---|\n| $5 | $6 |",
    ]) expect({ text, found: found(text) }).toEqual({ text, found: [] })
    expect(renderMarkdown("```\n| a | b |\n|---|---|\n| $P(A|B)$ |\n```")).toContain("| $P(A|B)$ |")
  })

  test("the markup carries the source escaped, so text cannot add elements", () => {
    const html = renderMarkdown('$\\text{"><img src=x onerror=alert(1)>}$')
    expect(html).not.toContain("<img")
    expect(found('$\\text{"><img src=x>}$')).toEqual(['\\text{"><img src=x>}'])
  })

  test("many unclosed openings stay fast", () => {
    const started = performance.now()
    renderMarkdown("$$\nx\n\n".repeat(3000) + "\\[ a ".repeat(3000) + "\\( a ".repeat(3000))
    expect(performance.now() - started).toBeLessThan(2000)
  })
})
