import { expect, type Locator } from "@playwright/test";

const typedText = (editor: Locator) => () =>
  editor.evaluate((element) =>
    Array.from(element.querySelectorAll(".cm-line"), (line) => {
      const typed = line.cloneNode(true) as Element;
      for (const widget of typed.querySelectorAll('.cm-placeholder, [contenteditable="false"]')) widget.remove();
      return typed.textContent ?? "";
    }).join("\n"),
  );

export async function fillCode(editor: Locator, text: string): Promise<void> {
  await editor.press("ControlOrMeta+a");
  if (text) {
    await editor.page().keyboard.insertText(text);
    return;
  }
  await editor.press("Delete");
  await expect.poll(typedText(editor)).toBe("");
}
