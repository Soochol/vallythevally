import { SparkIcon } from "../../ui/icons";

export function ReleaseNews({ text }: { readonly text: string }) {
  return (
    <span className="acct-problem" data-news="" aria-hidden="true">
      <SparkIcon size={14} />
      <span className="acct-problem-name num">{text}</span>
    </span>
  );
}

export function NewsDot() {
  return <span className="phone-news-dot"><span className="sr-only">새로워진 점 있음</span></span>;
}
