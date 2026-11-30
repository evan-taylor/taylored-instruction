import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { createElement, Fragment, type ReactNode } from "react";

const WEB_URL = /^https?:\/\//iu;
const SITE_PATH = /^\/(?!\/)/u;
const WHITESPACE = /\s+/gu;

function childrenOf(node: Nodes): ReactNode {
  return "children" in node
    ? node.children.map((child) => (
        <Fragment key={`${child.type}:${child.position?.start.offset}`}>
          {renderNode(child)}
        </Fragment>
      ))
    : null;
}

function renderLink(url: string, children: ReactNode) {
  if (SITE_PATH.test(url)) {
    return (
      <a
        className="font-medium text-primary underline underline-offset-2"
        href={url}
      >
        {children}
      </a>
    );
  }
  if (!WEB_URL.test(url)) {
    return children;
  }
  return (
    <a
      className="font-medium text-primary underline underline-offset-2"
      href={url}
      rel="noopener noreferrer nofollow"
      target="_blank"
    >
      {children}
    </a>
  );
}

function renderNode(node: Nodes): ReactNode {
  const children = childrenOf(node);
  switch (node.type) {
    case "text":
    case "html":
    case "inlineCode":
      return node.value;
    case "code":
      return <p className="whitespace-pre-wrap">{node.value}</p>;
    case "paragraph":
      return <p>{children}</p>;
    case "strong":
      return (
        <strong className="font-semibold text-slate-900">{children}</strong>
      );
    case "emphasis":
      return <em>{children}</em>;
    case "delete":
      return <del>{children}</del>;
    case "heading":
      return createElement(
        `h${Math.min(4, Math.max(2, node.depth + 1))}`,
        { className: "mt-6 mb-2 font-semibold text-lg text-slate-900" },
        children
      );
    case "list":
      return node.ordered ? (
        <ol
          className="my-3 list-decimal space-y-1 pl-6"
          start={node.start ?? 1}
        >
          {children}
        </ol>
      ) : (
        <ul className="my-3 list-disc space-y-1 pl-6">{children}</ul>
      );
    case "listItem":
      return <li className="[&>p]:mb-0">{children}</li>;
    case "blockquote":
      return (
        <blockquote className="my-4 border-slate-300 border-l-2 pl-4 text-slate-600">
          {children}
        </blockquote>
      );
    case "link":
      return renderLink(node.url, children);
    case "break":
      return <br />;
    case "thematicBreak":
      return <hr className="my-6 border-slate-200" />;
    case "image":
      return node.alt;
    default:
      return children;
  }
}

/** Product copy as allowlisted Markdown elements; raw HTML stays text. */
export function ShopMarkdown({ source }: { source: string }) {
  return (
    <div className="space-y-3 text-base text-slate-700 leading-relaxed [&_p]:mb-0">
      {renderNode(fromMarkdown(source))}
    </div>
  );
}

/** The description as one plain line, for meta descriptions and JSON-LD. */
export function markdownText(source: string) {
  const parts: string[] = [];
  const visit = (node: Nodes) => {
    if (node.type === "image") {
      parts.push(node.alt ?? "");
      return;
    }
    if ("value" in node && node.type !== "html") {
      parts.push(node.value);
      return;
    }
    if ("children" in node) {
      for (const child of node.children) {
        visit(child);
      }
      parts.push(" ");
    }
  };
  visit(fromMarkdown(source));
  return parts.join("").replaceAll(WHITESPACE, " ").trim();
}
