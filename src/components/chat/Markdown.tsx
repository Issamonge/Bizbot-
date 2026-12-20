import { useMemo } from "react";
import { cn } from "@/lib/utils";

/**
 * Lightweight markdown renderer for chat messages. Handles headers, bold,
 * italic, inline code, code blocks, lists, tables, blockquotes, hr, and links
 * without pulling in a markdown dependency.
 */

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Ordered: code, bold, italic, link
  const pattern =
    /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(\[[^\]]+\]\((https?:\/\/[^\s)]+)\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = pattern.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const token = m[0];
    if (token.startsWith("`")) {
      nodes.push(
        <code
          key={key++}
          className="rounded bg-muted px-1.5 py-0.5 text-[0.85em] font-mono text-primary"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      nodes.push(
        <strong key={key++} className="font-semibold text-foreground">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("*")) {
      nodes.push(<em key={key++}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith("[")) {
      const label = token.slice(1, token.indexOf("]"));
      const href = m[4];
      nodes.push(
        <a
          key={key++}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline underline-offset-2"
        >
          {label}
        </a>
      );
    } else {
      nodes.push(token);
    }
    last = m.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  return (
    <pre className="my-2 overflow-x-auto rounded-lg border border-border/70 bg-muted/60 p-3 text-xs leading-relaxed">
      {lang && (
        <div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">
          {lang}
        </div>
      )}
      <code className="font-mono">{code}</code>
    </pre>
  );
}

export function Markdown({ content, className }: { content: string; className?: string }) {
  const blocks = useMemo(() => {
    const lines = content.split("\n");
    type Block =
      | { kind: "code"; code: string; lang?: string }
      | { kind: "heading"; level: number; text: string }
      | { kind: "ul"; items: string[] }
      | { kind: "ol"; items: string[] }
      | { kind: "quote"; text: string }
      | { kind: "hr" }
      | { kind: "table"; rows: string[][] }
      | { kind: "para"; text: string };
    const out: Block[] = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i]!;
      if (line.trimStart().startsWith("```")) {
        const lang = line.trim().slice(3).trim() || undefined;
        const body: string[] = [];
        i++;
        while (i < lines.length && !lines[i]!.trimStart().startsWith("```")) {
          body.push(lines[i]!);
          i++;
        }
        i++; // closing fence
        out.push({ kind: "code", code: body.join("\n"), lang });
        continue;
      }
      const hm = line.match(/^(#{1,4})\s+(.*)$/);
      if (hm) {
        out.push({ kind: "heading", level: hm[1]!.length, text: hm[2]! });
        i++;
        continue;
      }
      if (/^\s*([-*_])\s*\1\s*\1[\s\S]*$/.test(line)) {
        out.push({ kind: "hr" });
        i++;
        continue;
      }
      if (line.trimStart().startsWith("|") && line.trimEnd().endsWith("|")) {
        const rows: string[][] = [];
        while (i < lines.length && lines[i]!.trimStart().startsWith("|")) {
          const cells = lines[i]!
            .trim()
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((c) => c.trim());
          if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) {
            rows.push(cells);
          }
          i++;
        }
        out.push({ kind: "table", rows });
        continue;
      }
      if (/^\s*[-*]\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i]!)) {
          items.push(lines[i]!.replace(/^\s*[-*]\s+/, ""));
          i++;
          while (i < lines.length && /^\s{2,}\S/.test(lines[i]!)) {
            items[items.length - 1] += " " + lines[i]!.trim();
            i++;
          }
        }
        out.push({ kind: "ul", items });
        continue;
      }
      if (/^\s*\d+[.)]\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i]!)) {
          items.push(lines[i]!.replace(/^\s*\d+[.)]\s+/, ""));
          i++;
          while (i < lines.length && /^\s{2,}\S/.test(lines[i]!)) {
            items[items.length - 1] += " " + lines[i]!.trim();
            i++;
          }
        }
        out.push({ kind: "ol", items });
        continue;
      }
      if (/^\s*>\s?/.test(line)) {
        const text: string[] = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
          text.push(lines[i]!.replace(/^\s*>\s?/, ""));
          i++;
        }
        out.push({ kind: "quote", text: text.join(" ") });
        continue;
      }
      if (line.trim() === "") {
        i++;
        continue;
      }
      // paragraph: single line for chat rendering
      out.push({ kind: "para", text: line });
      i++;
    }
    return out;
  }, [content]);

  return (
    <div className={cn("text-sm leading-relaxed", className)}>
      {blocks.map((b, idx) => {
        switch (b.kind) {
          case "code":
            return <CodeBlock key={idx} code={b.code} lang={b.lang} />;
          case "heading": {
            const size =
              b.level <= 2
                ? "text-base font-bold tracking-tight mt-3 mb-1"
                : "text-sm font-semibold mt-2 mb-1";
            return (
              <div key={idx} className={size}>
                {renderInline(b.text)}
              </div>
            );
          }
          case "ul":
            return (
              <ul key={idx} className="my-1.5 space-y-1 pl-5 list-disc marker:text-primary/70">
                {b.items.map((it, j) => (
                  <li key={j}>{renderInline(it)}</li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={idx} className="my-1.5 space-y-1 pl-5 list-decimal marker:text-muted-foreground">
                {b.items.map((it, j) => (
                  <li key={j}>{renderInline(it)}</li>
                ))}
              </ol>
            );
          case "quote":
            return (
              <blockquote key={idx} className="my-2 border-l-2 border-primary/50 pl-3 text-muted-foreground italic">
                {renderInline(b.text)}
              </blockquote>
            );
          case "hr":
            return <hr key={idx} className="my-3 border-border/60" />;
          case "table":
            return (
              <div key={idx} className="my-2 overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <tbody>
                    {b.rows.map((row, r) => (
                      <tr key={r} className={r === 0 ? "bg-muted/70 font-medium" : ""}>
                        {row.map((cell, c) => (
                          <td
                            key={c}
                            className="border border-border/60 px-2 py-1 align-top"
                          >
                            {renderInline(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "para":
          default:
            return (
              <p key={idx} className="my-1.5 whitespace-pre-wrap">
                {renderInline(b.text)}
              </p>
            );
        }
      })}
    </div>
  );
}
