import { describe, expect, it } from "vite-plus/test";

import { rehypeTextDirection } from "./markdownTextDirection";

const text = (value: string) => ({ type: "text", value });
const element = (tagName: string, children: object[]) => ({
  type: "element",
  tagName,
  properties: {} as Record<string, unknown>,
  children,
});

function directed(...blocks: ReturnType<typeof element>[]) {
  rehypeTextDirection()({ type: "root", children: blocks });
  return blocks;
}

describe("rehypeTextDirection", () => {
  it("keeps raw HTML list items apart when counting words", () => {
    const [list] = directed(
      element("ul", [element("li", [text("مرحبا")]), element("li", [text("hello world")])]),
    );
    expect(list!.properties.dir).toBe("ltr");
  });

  it("leaves inline code out of the count and isolates it", () => {
    const code = element("code", [text("useEffect useLayoutEffect React")]);
    const [paragraph] = directed(element("p", [text("استخدم "), code, text(" هنا")]));
    expect(paragraph!.properties.dir).toBe("rtl");
    expect(code.properties.dir).toBe("ltr");
  });

  it("keeps a phone number in an Arabic line in its own order and on one line", () => {
    const [paragraph, english] = directed(
      element("p", [text("اتصل على +966 55 010 0142 اليوم")]),
      element("p", [text("Call +966 55 010 0142 today")]),
    );
    expect(paragraph!.children).toEqual([
      text("اتصل على "),
      {
        type: "element",
        tagName: "bdi",
        properties: { dir: "ltr", dataLtrRun: "", className: ["whitespace-nowrap"] },
        children: [text("+966 55 010 0142")],
      },
      text(" اليوم"),
    ]);
    expect(english!.children).toEqual([text("Call +966 55 010 0142 today")]);
  });

  it("leaves code blocks to their own left-to-right frame", () => {
    const code = element("code", [text("// احسب المجموع هنا")]);
    const [pre] = directed(element("pre", [code]));
    expect(pre!.properties.dir).toBeUndefined();
    expect(code.properties.dir).toBeUndefined();
  });
});
