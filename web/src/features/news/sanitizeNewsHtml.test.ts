// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { type SafeNewsNode, sanitizeNewsHtml } from "./sanitizeNewsHtml";

function collectKinds(nodes: readonly SafeNewsNode[]): string[] {
  const kinds: string[] = [];
  for (const node of nodes) {
    kinds.push(node.kind);
    if ("children" in node) kinds.push(...collectKinds(node.children));
  }
  return kinds;
}

function collectText(nodes: readonly SafeNewsNode[]): string {
  return nodes
    .map((node) => {
      if (node.kind === "text") return node.text;
      if ("children" in node) return collectText(node.children);
      return "";
    })
    .join("");
}

describe("sanitizeNewsHtml", () => {
  test("drops scripts, styles, comments, media, and embedded elements with their subtrees", () => {
    const html = [
      "<p>합성 본문 시작</p>",
      "<script>window.pwned = true;</script>",
      "<style>.bad { color: red; }</style>",
      "<!-- 숨겨진 주석 -->",
      "<img src=\"https://cdn.example/banner.png\" onerror=\"alert(1)\" alt=\"광고\">",
      "<iframe src=\"https://evil.example\">내부 텍스트</iframe>",
      "<svg><text>벡터</text></svg>",
      "<form><input value=\"secret\"><button>전송</button></form>",
      "<p>합성 본문 끝</p>",
    ].join("");

    const nodes = sanitizeNewsHtml(html);
    expect(nodes).toEqual([
      { kind: "p", children: [{ kind: "text", text: "합성 본문 시작" }] },
      { kind: "p", children: [{ kind: "text", text: "합성 본문 끝" }] },
    ]);
    expect(collectText(nodes)).not.toContain("pwned");
    expect(collectText(nodes)).not.toContain("주석");
    expect(collectText(nodes)).not.toContain("내부 텍스트");
    expect(collectText(nodes)).not.toContain("벡터");
    expect(sanitizeNewsHtml("<svg><script>alert(2)</script></svg>")).toEqual([]);
  });

  test("unwraps anchor tags and malformed tags into plain text without href", () => {
    const html = [
      "<p class=\"lead\" style=\"color:red\" onclick=\"bad()\">",
      "자세한 내용은 <a href=\"https://ad.example/promo\" target=\"_blank\">예시 링크</a>와 ",
      "<ahref=\"http://ad.example/broken\">깨진 태그</ahref>를 확인하세요.",
      "</p>",
    ].join("");

    const nodes = sanitizeNewsHtml(html);
    const kinds = collectKinds(nodes);
    expect(kinds).not.toContain("a");
    expect(JSON.stringify(nodes)).not.toContain("href");
    expect(JSON.stringify(nodes)).not.toContain("ad.example");
    expect(JSON.stringify(nodes)).not.toContain("onclick");
    expect(collectText(nodes)).toContain("예시 링크");
    expect(collectText(nodes)).toContain("깨진 태그");
  });

  test("preserves valid paragraphs, headings, emphasis, lists, and tables with clamped spans", () => {
    const html = [
      "<h2>합성 소제목</h2>",
      "<p>첫째 줄<br><strong>강조</strong>와 <i>기울임</i></p>",
      "<ul><li>항목 하나</li><li>항목 둘</li></ul>",
      "<hr>",
      "<table><thead><tr><th colspan=\"2\">구분</th></tr></thead>",
      "<tbody><tr><td rowspan=\"99\">A</td><td colspan=\"0\">100</td></tr></tbody></table>",
    ].join("");

    const nodes = sanitizeNewsHtml(html);
    expect(nodes).toEqual([
      { kind: "p", children: [{ kind: "strong", children: [{ kind: "text", text: "합성 소제목" }] }] },
      {
        kind: "p",
        children: [
          { kind: "text", text: "첫째 줄" },
          { kind: "br" },
          { kind: "strong", children: [{ kind: "text", text: "강조" }] },
          { kind: "text", text: "와 " },
          { kind: "em", children: [{ kind: "text", text: "기울임" }] },
        ],
      },
      {
        kind: "ul",
        children: [
          { kind: "li", children: [{ kind: "text", text: "항목 하나" }] },
          { kind: "li", children: [{ kind: "text", text: "항목 둘" }] },
        ],
      },
      { kind: "hr" },
      {
        kind: "table",
        children: [
          {
            kind: "thead",
            children: [
              { kind: "tr", children: [{ kind: "th", colSpan: 2, children: [{ kind: "text", text: "구분" }] }] },
            ],
          },
          {
            kind: "tbody",
            children: [
              {
                kind: "tr",
                children: [
                  { kind: "td", rowSpan: 20, children: [{ kind: "text", text: "A" }] },
                  { kind: "td", children: [{ kind: "text", text: "100" }] },
                ],
              },
            ],
          },
        ],
      },
    ]);
  });

  test("handles unclosed tags and collapses empty whitespace paragraphs", () => {
    const html = "<p>   </p><div>\n\t</div><p>닫히지 않은 문단<table><tr><td>셀 값";
    const nodes = sanitizeNewsHtml(html);
    expect(collectKinds(nodes)).toContain("p");
    expect(collectKinds(nodes)).toContain("table");
    expect(collectText(nodes)).toContain("닫히지 않은 문단");
    expect(collectText(nodes)).toContain("셀 값");
  });

  test("통신사가 줄바꿈 글자로 보낸 본문은 문단으로 나누고, 겹친 줄바꿈은 하나로 줄인다", () => {
    const br = String.fromCharCode(7);
    expect(sanitizeNewsHtml(`제목${br} ${br} ${br}    첫 문단이다.${br}<br>    둘째 문단이다.${br}`)).toEqual([
      { kind: "text", text: "제목" },
      { kind: "br" },
      { kind: "br" },
      { kind: "text", text: "첫 문단이다." },
      { kind: "br" },
      { kind: "br" },
      { kind: "text", text: "둘째 문단이다." },
    ]);
  });
});
