import { Fragment, type ReactNode } from "react";
import type { SafeNewsNode } from "./sanitizeNewsHtml";
import "./news.css";

function renderSafeNode(node: SafeNewsNode, key: number): ReactNode {
  switch (node.kind) {
    case "text":
      return <Fragment key={key}>{node.text}</Fragment>;
    case "br":
      return <br key={key} />;
    case "hr":
      return <hr key={key} />;
    case "p":
      return <p key={key}>{node.children.map(renderSafeNode)}</p>;
    case "strong":
      return <strong key={key}>{node.children.map(renderSafeNode)}</strong>;
    case "em":
      return <em key={key}>{node.children.map(renderSafeNode)}</em>;
    case "ul":
      return <ul key={key}>{node.children.map(renderSafeNode)}</ul>;
    case "ol":
      return <ol key={key}>{node.children.map(renderSafeNode)}</ol>;
    case "li":
      return <li key={key}>{node.children.map(renderSafeNode)}</li>;
    case "table":
      return (
        <div key={key} className="news-body-table-wrap">
          <table>{node.children.map(renderSafeNode)}</table>
        </div>
      );
    case "thead":
      return <thead key={key}>{node.children.map(renderSafeNode)}</thead>;
    case "tbody":
      return <tbody key={key}>{node.children.map(renderSafeNode)}</tbody>;
    case "tfoot":
      return <tfoot key={key}>{node.children.map(renderSafeNode)}</tfoot>;
    case "tr":
      return <tr key={key}>{node.children.map(renderSafeNode)}</tr>;
    case "th":
      return (
        <th key={key} className="ui-colhead" colSpan={node.colSpan} rowSpan={node.rowSpan}>
          {node.children.map(renderSafeNode)}
        </th>
      );
    case "td":
      return (
        <td key={key} colSpan={node.colSpan} rowSpan={node.rowSpan}>
          {node.children.map(renderSafeNode)}
        </td>
      );
    default: {
      const _exhaustive: never = node;
      return _exhaustive;
    }
  }
}

export function NewsBody({ nodes }: { readonly nodes: readonly SafeNewsNode[] }) {
  if (nodes.length === 0) return <p className="news-body-empty">본문이 없습니다.</p>;
  return <div className="news-body">{nodes.map(renderSafeNode)}</div>;
}
