import type { Locator, Page } from "@playwright/test";

const GEOMETRY = /getBoundingClientRect|getClientRects|offset(Width|Height|Left|Top)|client(Width|Height)|scroll(Width|Height)/;

const openingFinished = (target: Node | null) =>
  Promise.allSettled(
    document
      .getAnimations()
      .filter(
        (animation) =>
          ((animation instanceof CSSAnimation && /^(context-drop|context-bud|chat-drop|phone-sheet-rise)$/.test(animation.animationName)) ||
            (animation instanceof CSSTransition && (animation.effect as KeyframeEffect).target!.matches(".tip-drop"))) &&
          animation.playState === "running" &&
          (!(target instanceof Node) || (animation.effect as KeyframeEffect).target!.contains(target)),
      )
      .map((animation) => animation.finished),
  ).then(() => undefined);

type Measure<Owner> = (this: Owner, ...args: unknown[]) => Promise<unknown>;

let installed = false;

export function measureAfterOpen(page: Page): void {
  if (installed) return;
  installed = true;
  const locator = Object.getPrototypeOf(page.locator("html")) as Record<"boundingBox" | "evaluate" | "evaluateAll", Measure<Locator>>;
  const pages = Object.getPrototypeOf(page) as Record<"evaluate", Measure<Page>>;
  const { boundingBox, evaluate, evaluateAll } = locator;
  const pageEvaluate = pages.evaluate;
  const measures = (script: unknown) => GEOMETRY.test(String(script));

  locator.boundingBox = async function (this: Locator, ...args) {
    await evaluate.call(this, openingFinished);
    return boundingBox.apply(this, args);
  };
  locator.evaluate = async function (this: Locator, ...args) {
    if (measures(args[0])) await evaluate.call(this, openingFinished);
    return evaluate.apply(this, args);
  };
  locator.evaluateAll = async function (this: Locator, ...args) {
    if (measures(args[0])) await pageEvaluate.call(this.page(), openingFinished, null);
    return evaluateAll.apply(this, args);
  };
  pages.evaluate = async function (this: Page, ...args) {
    if (measures(args[0])) await pageEvaluate.call(this, openingFinished, null);
    return pageEvaluate.apply(this, args);
  };
}
