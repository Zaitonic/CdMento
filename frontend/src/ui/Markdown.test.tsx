import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Markdown, markdownToHtml } from "./Markdown";

describe("Markdown renderer", () => {
  it("renders headings, bold, italic, strikethrough, inline code, and links", () => {
    const { container } = render(
      <Markdown
        text={[
          "## Chapter Overview",
          "",
          "This uses **bold text**, *italic text*, ***both styles***, ~~old~~, `code_fn()`, and [CdMento](https://cdmento-study-7.vercel.app/).",
        ].join("\n")}
      />,
    );

    expect(screen.getByRole("heading", { level: 2, name: "Chapter Overview" })).toBeTruthy();
    expect(container.querySelector("strong")?.textContent).toBe("bold text");
    expect(container.querySelectorAll("em").length).toBeGreaterThanOrEqual(2);
    expect(container.querySelector("del")?.textContent).toBe("old");
    expect(container.querySelector("code")?.textContent).toBe("code_fn()");
    const link = screen.getByRole("link", { name: "CdMento" });
    expect(link.getAttribute("href")).toBe("https://cdmento-study-7.vercel.app/");
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("does not italicize underscores inside filenames or snake_case identifiers", () => {
    const { container } = render(
      <Markdown text="Check chapter_1-to-3_technical_documentation_version12.docx and source_ids now." />,
    );

    expect(container.querySelector("em")).toBeNull();
    expect(
      screen.getByText(
        "Check chapter_1-to-3_technical_documentation_version12.docx and source_ids now.",
      ),
    ).toBeTruthy();
  });

  it("keeps loose ordered lists contiguous and supports nested bullets", () => {
    const { container } = render(
      <Markdown
        text={[
          "The main topics are:",
          "",
          "1. **Project objectives and requirements** — workflows across courses.",
          "",
          "2. **Development methodology** — Agile sprints:",
          "  - Architecture planning",
          "  - Security hardening",
          "",
          "3. **Interface design (Human-Computer Interaction)** — responsive workspace.",
        ].join("\n")}
      />,
    );

    const orderedLists = container.querySelectorAll("ol");
    expect(orderedLists.length).toBe(1);
    const items = orderedLists[0].querySelectorAll(":scope > li");
    expect(items.length).toBe(3);
    expect(items[0].getAttribute("value")).toBe("1");
    expect(items[1].getAttribute("value")).toBe("2");
    expect(items[2].getAttribute("value")).toBe("3");
    expect(items[1].querySelectorAll("ul > li").length).toBe(2);
    expect(container.textContent).not.toContain("**");
  });

  it("renders fenced code blocks, blockquotes, horizontal rules, and GFM tables", () => {
    const { container } = render(
      <Markdown
        text={[
          "> Key source insight about spacing.",
          "",
          "---",
          "",
          "```python",
          "def study_step(x):",
          "    return x * 2",
          "```",
          "",
          "| Tool | Purpose |",
          "| :--- | ---: |",
          "| **Flashcards** | Spaced recall |",
          "| `Quiz` | Active check |",
        ].join("\n")}
      />,
    );

    expect(container.querySelector("blockquote")?.textContent).toContain("Key source insight");
    expect(container.querySelector("hr")).toBeTruthy();
    expect(container.querySelector(".md-code-lang")?.textContent).toBe("python");
    expect(container.querySelector("pre code")?.textContent).toContain("def study_step(x):");
    expect(container.querySelector("table")).toBeTruthy();
    expect(container.querySelectorAll("tbody tr").length).toBe(2);
    expect(container.querySelectorAll("th")[1].getAttribute("style")).toContain("text-align: right");
  });

  it("blocks dangerous javascript and data links while escaping html in markdownToHtml", () => {
    const { container } = render(
      <Markdown text="Click [bad](javascript:alert(1)) or [data](data:text/html,hi) or <script>alert(1)</script>." />,
    );

    expect(container.querySelector("a")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");

    const html = markdownToHtml("1. **Topic A**\n\n2. `<script>`");
    expect(html).toContain("<ol>");
    expect(html).toContain("<strong>Topic A</strong>");
    expect(html).toContain("<code>&lt;script&gt;</code>");
  });
});
