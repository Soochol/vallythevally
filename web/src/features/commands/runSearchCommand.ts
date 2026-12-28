import { currentActionKeys } from "../../stores/ui";
import { loadScreenPart } from "../shell/screenPart";
import type { CommandContext } from "./registry";

export async function runSearchCommand(id: string, context: CommandContext): Promise<void> {
  const commands = await loadScreenPart(() => import("../search/commands")).catch(() => null);
  await commands?.defaultSearchCommands(currentActionKeys()).find((command) => command.id === id)?.run(context);
}
