import "./callMark.css";

export function CallMark() {
  return (
    <span className="call-mark" data-testid="chat-call-mark">
      <span aria-hidden="true">@</span>
      <span className="sr-only">나를 부른 말 있음</span>
    </span>
  );
}
