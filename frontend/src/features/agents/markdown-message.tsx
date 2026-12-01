/**
 * markdown-message.tsx
 * Renders Markdown (GFM tables, code blocks, lists) and LaTeX math equations via KaTeX.
 *
 * Normalizes \( ... \) and \[ ... \] delimiters outside code spans into $ / $$ before
 * passing text through remark-math + rehype-katex so LLM math output renders cleanly.
 */

"use client";

import React from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

// ---- Constants -----------------------------------------------------------

const FENCED_CODE_SPLIT_REGEX = /(```[\s\S]*?```|`[^`\n]+`)/g;

const MARKDOWN_COMPONENTS: Components = {
  h1: ({ children }) => (
    <h1 className="mt-4 mb-2 text-lg font-semibold text-slate-900 first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-4 mb-2 text-base font-semibold text-slate-900 first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-3 mb-1.5 text-sm font-semibold text-slate-900 first:mt-0">
      {children}
    </h3>
  ),
  p: ({ children }) => (
    <p className="my-2 leading-relaxed text-slate-800 first:mt-0 last:mb-0">
      {children}
    </p>
  ),
  ul: ({ children }) => (
    <ul className="my-2 list-disc space-y-1 pl-5 text-slate-800 first:mt-0 last:mb-0">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2 list-decimal space-y-1 pl-5 text-slate-800 first:mt-0 last:mb-0">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="leading-relaxed">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-3 border-indigo-300 bg-white/70 py-1 pl-3 text-slate-700 italic">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-3 border-slate-200" />,
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto rounded-md border border-slate-200 bg-white">
      <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
        {children}
      </table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-slate-100 font-semibold text-slate-700">{children}</thead>
  ),
  th: ({ children }) => (
    <th className="px-3 py-2 whitespace-nowrap border-b border-slate-200">{children}</th>
  ),
  td: ({ children }) => (
    <td className="px-3 py-2 align-top border-b border-slate-100 text-slate-800">
      {children}
    </td>
  ),
  pre: ({ children }) => (
    <pre className="my-2.5 overflow-x-auto rounded-md border border-slate-200 bg-slate-900 p-3 font-mono text-xs leading-relaxed text-slate-100">
      {children}
    </pre>
  ),
  code: ({ className, children, ...props }) => {
    const isBlock = Boolean(className?.includes("language-")) || String(children).includes("\n");
    if (isBlock) {
      return (
        <code className={`${className ?? ""} font-mono`} {...props}>
          {children}
        </code>
      );
    }
    return (
      <code
        className="rounded border border-slate-200 bg-white px-1 py-0.5 font-mono text-[0.85em] text-slate-800"
        {...props}
      >
        {children}
      </code>
    );
  },
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="font-medium text-indigo-600 underline hover:text-indigo-700"
    >
      {children}
    </a>
  ),
};

// ---- Types ---------------------------------------------------------------

export interface MarkdownMessageProps {
  content: string;
}

// ---- Public API ----------------------------------------------------------

/**
 * Renders assistant Markdown with GFM tables and KaTeX mathematical equations.
 */
export function MarkdownMessage({ content }: MarkdownMessageProps) {
  const normalized = normalizeLatexDelimiters(content);

  return (
    <div className="markdown-message min-w-0 break-words text-sm text-slate-900 [&_.katex-display]:my-2.5 [&_.katex-display]:overflow-x-auto [&_.katex-display]:py-1">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={MARKDOWN_COMPONENTS}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  );
}

// ---- Internal helpers ----------------------------------------------------

/**
 * Converts \[ ... \] and \( ... \) delimiters to $$ ... $$ and $ ... $ outside code blocks.
 */
export function normalizeLatexDelimiters(markdown: string): string {
  if (!markdown) {
    return "";
  }

  return markdown
    .split(FENCED_CODE_SPLIT_REGEX)
    .map((segment, index) => {
      // Odd captures match inline/fenced code spans and must remain untouched.
      if (index % 2 === 1) {
        return segment;
      }

      return segment
        .replace(/\\\[([\s\S]*?)\\\]/g, (_match, expr: string) => `\n$$\n${expr.trim()}\n$$\n`)
        .replace(/\\\(([\s\S]*?)\\\)/g, (_match, expr: string) => `$${expr.trim()}$`);
    })
    .join("");
}
