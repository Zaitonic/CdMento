import { Fragment, type ReactNode } from "react";
import "./markdown.css";

export type InlineNode =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong"; children: InlineNode[] }
  | { type: "em"; children: InlineNode[] }
  | { type: "strike"; children: InlineNode[] }
  | { type: "link"; href: string; children: InlineNode[] };

export type TableAlign = "left" | "center" | "right" | null;

export type ListItem = {
  blocks: BlockNode[];
  checked?: boolean;
  number?: number;
};

export type BlockNode =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; inlines: InlineNode[] }
  | { type: "paragraph"; lines: InlineNode[][] }
  | { type: "code"; language: string; code: string }
  | { type: "blockquote"; blocks: BlockNode[] }
  | { type: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { type: "hr" }
  | {
      type: "table";
      alignments: TableAlign[];
      headers: InlineNode[][];
      rows: InlineNode[][][];
    };

const ESCAPABLE = new Set([
  "\\",
  "`",
  "*",
  "_",
  "{",
  "}",
  "[",
  "]",
  "(",
  ")",
  "#",
  "+",
  "-",
  ".",
  "!",
  "~",
  "|",
  ">",
]);

const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`~]*).*$/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.+?)\s*$/;
const HR_RE = /^\s{0,3}(?:(\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/;
const BLOCKQUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const UL_RE = /^(\s*)([-*+])\s+(.*)$/;
const OL_RE = /^(\s*)(\d{1,9})([.)])\s+(.*)$/;
const TASK_RE = /^\[([ xX])\]\s+(.*)$/;
const TABLE_SEP_RE =
  /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$|^\s*\|\s*:?-{3,}:?\s*\|\s*$/;

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9]/.test(ch));
}

function isWhitespace(ch: string | undefined): boolean {
  return Boolean(ch && /\s/.test(ch));
}

export function safeHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "mailto:"
    ) {
      return parsed.href;
    }
  } catch {
    return null;
  }
  return null;
}

function pushText(nodes: InlineNode[], value: string) {
  if (!value) return;
  const last = nodes[nodes.length - 1];
  if (last && last.type === "text") {
    last.text += value;
  } else {
    nodes.push({ type: "text", text: value });
  }
}

function findInlineCodeEnd(input: string, start: number, fenceLen: number): number {
  let i = start;
  while (i < input.length) {
    if (input[i] === "`") {
      let run = 0;
      while (i + run < input.length && input[i + run] === "`") run += 1;
      if (run === fenceLen) return i;
      i += run;
      continue;
    }
    i += 1;
  }
  return -1;
}

function findEmphasisClose(
  input: string,
  start: number,
  marker: string,
  requireWordBoundary: boolean,
): number {
  const ch = marker[0];
  const len = marker.length;
  let i = start;
  while (i <= input.length - len) {
    if (input[i] === "\\" && i + 1 < input.length) {
      i += 2;
      continue;
    }
    if (input[i] === "`") {
      let run = 0;
      while (i + run < input.length && input[i + run] === "`") run += 1;
      const close = findInlineCodeEnd(input, i + run, run);
      i = close !== -1 ? close + run : i + run;
      continue;
    }
    if (input.startsWith(marker, i)) {
      const prev = i > 0 ? input[i - 1] : undefined;
      const next = i + len < input.length ? input[i + len] : undefined;
      // Skip longer runs like `**` when scanning for single `*` inside `**bold *em***`?
      // Require exact run length unless paired cleanly at end of triple marker.
      if (len === 1 && input[i + 1] === ch && input[i + 2] !== ch) {
        i += 2;
        continue;
      }
      const isExactRun = input[i + len] !== ch;
      const validEnd =
        !isWhitespace(prev) && (!requireWordBoundary || !isWordChar(next));
      if (isExactRun && validEnd && i > start) {
        return i;
      }
      if (!isExactRun && len === 2 && input[i + 2] === ch && input[i + 3] !== ch && validEnd) {
        return i + 1;
      }
    }
    i += 1;
  }
  return -1;
}

function parseLink(
  input: string,
  start: number,
): { label: string; href: string; end: number } | null {
  if (input[start] !== "[") return null;
  let i = start + 1;
  let depth = 1;
  while (i < input.length && depth > 0) {
    if (input[i] === "\\" && i + 1 < input.length) {
      i += 2;
      continue;
    }
    if (input[i] === "`") {
      let run = 0;
      while (i + run < input.length && input[i + run] === "`") run += 1;
      const close = findInlineCodeEnd(input, i + run, run);
      i = close !== -1 ? close + run : i + run;
      continue;
    }
    if (input[i] === "[") depth += 1;
    else if (input[i] === "]") depth -= 1;
    i += 1;
  }
  if (depth !== 0 || input[i] !== "(") return null;
  const label = input.slice(start + 1, i - 1);
  let urlPos = i + 1;
  let parenDepth = 1;
  while (urlPos < input.length && parenDepth > 0) {
    if (input[urlPos] === "\\" && urlPos + 1 < input.length) {
      urlPos += 2;
      continue;
    }
    if (input[urlPos] === "(") parenDepth += 1;
    else if (input[urlPos] === ")") parenDepth -= 1;
    urlPos += 1;
  }
  if (parenDepth !== 0) return null;
  const rawDest = input.slice(i + 1, urlPos - 1).trim();
  const titleMatch = rawDest.match(/^(\S+)(?:\s+["'(].*["')])?$/);
  const href = safeHref((titleMatch ? titleMatch[1] : rawDest).replace(/^<|>$/g, ""));
  if (!href) return null;
  return { label, href, end: urlPos };
}

export function parseInline(input: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];

    if (ch === "\\" && i + 1 < input.length && ESCAPABLE.has(input[i + 1])) {
      pushText(nodes, input[i + 1]);
      i += 2;
      continue;
    }

    if (ch === "`") {
      let fenceLen = 0;
      while (i + fenceLen < input.length && input[i + fenceLen] === "`") {
        fenceLen += 1;
      }
      const close = findInlineCodeEnd(input, i + fenceLen, fenceLen);
      if (close !== -1) {
        let code = input.slice(i + fenceLen, close);
        if (
          code.length >= 2 &&
          code.startsWith(" ") &&
          code.endsWith(" ") &&
          code.trim().length > 0
        ) {
          code = code.slice(1, -1);
        }
        nodes.push({ type: "code", text: code });
        i = close + fenceLen;
        continue;
      }
      pushText(nodes, "`".repeat(fenceLen));
      i += fenceLen;
      continue;
    }

    if (ch === "[") {
      const link = parseLink(input, i);
      if (link) {
        nodes.push({
          type: "link",
          href: link.href,
          children: parseInline(link.label),
        });
        i = link.end;
        continue;
      }
    }

    if (ch === "~" && input[i + 1] === "~" && !isWhitespace(input[i + 2])) {
      const close = findEmphasisClose(input, i + 2, "~~", false);
      if (close !== -1) {
        nodes.push({
          type: "strike",
          children: parseInline(input.slice(i + 2, close)),
        });
        i = close + 2;
        continue;
      }
    }

    if (ch === "*" || ch === "_") {
      const requireBoundary = ch === "_";
      const prev = i > 0 ? input[i - 1] : undefined;
      if (!requireBoundary || !isWordChar(prev)) {
        let matched = false;
        for (const len of [3, 2, 1]) {
          const marker = ch.repeat(len);
          if (
            input.startsWith(marker, i) &&
            input[i + len] !== ch &&
            !isWhitespace(input[i + len])
          ) {
            const close = findEmphasisClose(
              input,
              i + len,
              marker,
              requireBoundary,
            );
            if (close !== -1) {
              const inner = parseInline(input.slice(i + len, close));
              if (len === 3) {
                nodes.push({
                  type: "strong",
                  children: [{ type: "em", children: inner }],
                });
              } else if (len === 2) {
                nodes.push({ type: "strong", children: inner });
              } else {
                nodes.push({ type: "em", children: inner });
              }
              i = close + len;
              matched = true;
              break;
            }
          }
        }
        if (matched) continue;
      }
    }

    if (
      (ch === "h" && (input.startsWith("https://", i) || input.startsWith("http://", i))) &&
      (i === 0 || isWhitespace(input[i - 1]) || input[i - 1] === "(")
    ) {
      const match = input.slice(i).match(/^https?:\/\/[^\s<>"'`]+/);
      if (match) {
        let url = match[0];
        while (/[.,;:!?]$/.test(url)) url = url.slice(0, -1);
        while (url.endsWith(")") && (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0)) {
          url = url.slice(0, -1);
        }
        const href = safeHref(url);
        if (href) {
          nodes.push({ type: "link", href, children: [{ type: "text", text: url }] });
          i += url.length;
          continue;
        }
      }
    }

    pushText(nodes, ch);
    i += 1;
  }
  return nodes;
}

function cleanHeadingText(raw: string): string {
  return raw.replace(/\s+#+\s*$/, "").trim();
}

function splitTableCells(line: string): string[] {
  const trimmed = line.trim();
  const inner = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < inner.length; i += 1) {
    if (inner[i] === "\\" && inner[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (inner[i] === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += inner[i];
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAlignments(line: string): TableAlign[] {
  return splitTableCells(line).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return null;
  });
}

function matchListLine(
  line: string,
): { indent: number; markerLen: number; ordered: boolean; number?: number; text: string } | null {
  const ol = line.match(OL_RE);
  if (ol) {
    return {
      indent: ol[1].length,
      markerLen: ol[1].length + ol[2].length + ol[3].length + 1,
      ordered: true,
      number: Number.parseInt(ol[2], 10),
      text: ol[4],
    };
  }
  const ul = line.match(UL_RE);
  if (ul) {
    return {
      indent: ul[1].length,
      markerLen: ul[1].length + ul[2].length + 1,
      ordered: false,
      text: ul[3],
    };
  }
  return null;
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index];
  if (FENCE_RE.test(line) || HEADING_RE.test(line) || HR_RE.test(line) || BLOCKQUOTE_RE.test(line)) {
    return true;
  }
  if (line.includes("|") && index + 1 < lines.length && TABLE_SEP_RE.test(lines[index + 1])) {
    return true;
  }
  const list = matchListLine(line);
  return Boolean(list && list.indent <= 3);
}

export function parseBlocks(source: string): BlockNode[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*$/.test(line)) {
      i += 1;
      continue;
    }

    const fence = line.match(FENCE_RE);
    if (fence) {
      const marker = fence[1];
      const fenceChar = marker[0];
      const language = fence[2] || "";
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${marker.length},}\\s*$`);
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && closeRe.test(lines[i])) i += 1;
      blocks.push({ type: "code", language, code: codeLines.join("\n") });
      continue;
    }

    const hr = HR_RE.test(line);
    if (hr) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    const heading = line.match(HEADING_RE);
    if (heading) {
      const level = heading[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({
        type: "heading",
        level,
        inlines: parseInline(cleanHeadingText(heading[2])),
      });
      i += 1;
      continue;
    }

    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const q = lines[i].match(BLOCKQUOTE_RE);
        if (q) {
          quoteLines.push(q[1]);
          i += 1;
          continue;
        }
        if (/^\s*$/.test(lines[i]) || isBlockStart(lines, i)) break;
        quoteLines.push(lines[i]);
        i += 1;
      }
      blocks.push({ type: "blockquote", blocks: parseBlocks(quoteLines.join("\n")) });
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      const rawHeaders = splitTableCells(line);
      const alignments = parseTableAlignments(lines[i + 1]);
      const colCount = Math.max(rawHeaders.length, alignments.length);
      const headers = Array.from({ length: colCount }, (_, idx) =>
        parseInline(rawHeaders[idx] ?? ""),
      );
      const rows: InlineNode[][][] = [];
      i += 2;
      while (
        i < lines.length &&
        !/^\s*$/.test(lines[i]) &&
        lines[i].includes("|") &&
        !FENCE_RE.test(lines[i])
      ) {
        const rawRow = splitTableCells(lines[i]);
        rows.push(
          Array.from({ length: colCount }, (_, idx) => parseInline(rawRow[idx] ?? "")),
        );
        i += 1;
      }
      blocks.push({
        type: "table",
        alignments: Array.from({ length: colCount }, (_, idx) => alignments[idx] ?? null),
        headers,
        rows,
      });
      continue;
    }

    const firstList = matchListLine(line);
    if (firstList && firstList.indent <= 3) {
      const ordered = firstList.ordered;
      const start = firstList.number ?? 1;
      const items: ListItem[] = [];

      while (i < lines.length) {
        const itemHead = matchListLine(lines[i]);
        if (!itemHead || itemHead.indent > 3 || itemHead.ordered !== ordered) break;

        let initialText = itemHead.text;
        let checked: boolean | undefined;
        if (!ordered) {
          const task = initialText.match(TASK_RE);
          if (task) {
            checked = task[1].toLowerCase() === "x";
            initialText = task[2];
          }
        }

        const itemIndent = Math.max(2, itemHead.markerLen);
        const itemLines: string[] = [initialText];
        i += 1;

        while (i < lines.length) {
          const next = lines[i];
          if (/^\s*$/.test(next)) {
            let lookahead = i + 1;
            while (lookahead < lines.length && /^\s*$/.test(lines[lookahead])) {
              lookahead += 1;
            }
            if (lookahead >= lines.length) {
              i = lookahead;
              break;
            }
            const nextNonBlank = lines[lookahead];
            const leadingSpaces = nextNonBlank.match(/^(\s*)/)?.[1].length ?? 0;
            const nestedChild =
              leadingSpaces >= itemIndent ||
              (leadingSpaces >= itemHead.indent + 2 && Boolean(matchListLine(nextNonBlank)));
            if (nestedChild) {
              itemLines.push("");
              i += 1;
              continue;
            }
            i = lookahead;
            break;
          }

          const leading = next.match(/^(\s*)/)?.[1].length ?? 0;
          if (leading >= itemIndent) {
            itemLines.push(next.slice(itemIndent));
            i += 1;
            continue;
          }
          const nestedIndent = itemHead.indent + 2;
          if (leading >= nestedIndent && matchListLine(next)) {
            itemLines.push(next.slice(nestedIndent));
            i += 1;
            continue;
          }
          if (isBlockStart(lines, i)) break;
          itemLines.push(next.trimStart());
          i += 1;
        }

        items.push({
          blocks: parseBlocks(itemLines.join("\n")),
          checked,
          number: itemHead.number,
        });
      }

      blocks.push({ type: "list", ordered, start, items });
      continue;
    }

    const paragraphLines: string[] = [];
    while (i < lines.length && !/^\s*$/.test(lines[i])) {
      if (paragraphLines.length > 0 && isBlockStart(lines, i)) break;
      paragraphLines.push(lines[i]);
      i += 1;
    }
    if (paragraphLines.length) {
      blocks.push({
        type: "paragraph",
        lines: paragraphLines.map(parseInline),
      });
    }
  }

  return blocks;
}

function renderInline(nodes: InlineNode[], keyPrefix: string): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (node.type) {
      case "text":
        return <Fragment key={key}>{node.text}</Fragment>;
      case "code":
        return <code key={key}>{node.text}</code>;
      case "strong":
        return <strong key={key}>{renderInline(node.children, key)}</strong>;
      case "em":
        return <em key={key}>{renderInline(node.children, key)}</em>;
      case "strike":
        return <del key={key}>{renderInline(node.children, key)}</del>;
      case "link": {
        const external = node.href.startsWith("http://") || node.href.startsWith("https://");
        return (
          <a
            key={key}
            href={node.href}
            target={external ? "_blank" : undefined}
            rel={external ? "noopener noreferrer" : undefined}
          >
            {renderInline(node.children, key)}
          </a>
        );
      }
    }
  });
}

function renderLines(lines: InlineNode[][], keyPrefix: string): ReactNode[] {
  return lines.map((line, index) => (
    <Fragment key={`${keyPrefix}-l-${index}`}>
      {index > 0 ? <br /> : null}
      {renderInline(line, `${keyPrefix}-l-${index}`)}
    </Fragment>
  ));
}

function renderHeading(
  level: 1 | 2 | 3 | 4 | 5 | 6,
  children: ReactNode[],
  key: string,
) {
  switch (level) {
    case 1:
      return <h1 key={key}>{children}</h1>;
    case 2:
      return <h2 key={key}>{children}</h2>;
    case 3:
      return <h3 key={key}>{children}</h3>;
    case 4:
      return <h4 key={key}>{children}</h4>;
    case 5:
      return <h5 key={key}>{children}</h5>;
    case 6:
      return <h6 key={key}>{children}</h6>;
  }
}

function renderBlocks(blocks: BlockNode[], keyPrefix: string): ReactNode[] {
  return blocks.map((block, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (block.type) {
      case "heading":
        return renderHeading(block.level, renderInline(block.inlines, key), key);
      case "paragraph":
        return <p key={key}>{renderLines(block.lines, key)}</p>;
      case "hr":
        return <hr key={key} />;
      case "blockquote":
        return <blockquote key={key}>{renderBlocks(block.blocks, key)}</blockquote>;
      case "code":
        return (
          <div className="md-code-block" key={key}>
            {block.language ? <div className="md-code-lang">{block.language}</div> : null}
            <pre>
              <code>{block.code}</code>
            </pre>
          </div>
        );
      case "table":
        return (
          <div className="md-table-wrap" key={key}>
            <table>
              <thead>
                <tr>
                  {block.headers.map((cell, ci) => (
                    <th
                      key={`${key}-h-${ci}`}
                      style={block.alignments[ci] ? { textAlign: block.alignments[ci]! } : undefined}
                    >
                      {renderInline(cell, `${key}-h-${ci}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, ri) => (
                  <tr key={`${key}-r-${ri}`}>
                    {row.map((cell, ci) => (
                      <td
                        key={`${key}-r-${ri}-c-${ci}`}
                        style={block.alignments[ci] ? { textAlign: block.alignments[ci]! } : undefined}
                      >
                        {renderInline(cell, `${key}-r-${ri}-c-${ci}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "list": {
        const ListTag = block.ordered ? "ol" : "ul";
        return (
          <ListTag key={key} start={block.ordered && block.start !== 1 ? block.start : undefined}>
            {block.items.map((item, ii) => {
              const simpleParagraph =
                item.blocks.length === 1 && item.blocks[0].type === "paragraph"
                  ? item.blocks[0]
                  : null;
              return (
                <li
                  key={`${key}-i-${ii}`}
                  className={item.checked !== undefined ? "md-task-item" : undefined}
                  value={block.ordered && item.number !== undefined ? item.number : undefined}
                >
                  {item.checked !== undefined ? (
                    <>
                      <input type="checkbox" checked={item.checked} readOnly aria-label="Task item" />{" "}
                    </>
                  ) : null}
                  {simpleParagraph
                    ? renderLines(simpleParagraph.lines, `${key}-i-${ii}`)
                    : renderBlocks(item.blocks, `${key}-i-${ii}`)}
                </li>
              );
            })}
          </ListTag>
        );
      }
    }
  });
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inlineToHtml(nodes: InlineNode[]): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case "text":
          return escapeHtml(node.text);
        case "code":
          return `<code>${escapeHtml(node.text)}</code>`;
        case "strong":
          return `<strong>${inlineToHtml(node.children)}</strong>`;
        case "em":
          return `<em>${inlineToHtml(node.children)}</em>`;
        case "strike":
          return `<s>${inlineToHtml(node.children)}</s>`;
        case "link":
          return `<a href="${escapeHtml(node.href)}">${inlineToHtml(node.children)}</a>`;
      }
    })
    .join("");
}

function blocksToHtml(blocks: BlockNode[]): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case "heading":
          return `<h${block.level}>${inlineToHtml(block.inlines)}</h${block.level}>`;
        case "paragraph":
          return `<p>${block.lines.map(inlineToHtml).join("<br>")}</p>`;
        case "hr":
          return "<hr>";
        case "blockquote":
          return `<blockquote>${blocksToHtml(block.blocks)}</blockquote>`;
        case "code":
          return `<pre><code>${escapeHtml(block.code)}</code></pre>`;
        case "table": {
          const head = `<tr>${block.headers.map((h) => `<th>${inlineToHtml(h)}</th>`).join("")}</tr>`;
          const body = block.rows
            .map((r) => `<tr>${r.map((c) => `<td>${inlineToHtml(c)}</td>`).join("")}</tr>`)
            .join("");
          return `<table><thead>${head}</thead><tbody>${body}</tbody></table>`;
        }
        case "list": {
          const tag = block.ordered ? "ol" : "ul";
          const items = block.items
            .map((item) => {
              const simple =
                item.blocks.length === 1 && item.blocks[0].type === "paragraph"
                  ? `<p>${item.blocks[0].lines.map(inlineToHtml).join("<br>")}</p>`
                  : blocksToHtml(item.blocks);
              return `<li>${simple}</li>`;
            })
            .join("");
          return `<${tag}>${items}</${tag}>`;
        }
      }
    })
    .join("");
}

export function markdownToHtml(text: string): string {
  return blocksToHtml(parseBlocks(text));
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks = parseBlocks(text);
  return <div className={className ? `md-content ${className}` : "md-content"}>{renderBlocks(blocks, "md")}</div>;
}
