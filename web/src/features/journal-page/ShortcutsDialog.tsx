import { useId } from "react";
import { trapTab } from "../../ui/DialogParts";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { Kbd } from "../ui/Kbd";
import { SHORTCUT_ROWS } from "./useStudioShortcuts";

export function ShortcutsDialog({ anchor, onClose }: { anchor: () => HTMLElement | null; onClose: () => void }) {
  const titleId = useId();
  return (
    <Popover
      solid
      anchorRect={() => anchor()?.getBoundingClientRect()}
      isInside={(target) => anchor()?.contains(target) === true}
      placement="top"
      onClose={onClose}
      className="jrn-keys"
      data-testid="journal-shortcuts-dialog"
      role="dialog"
      aria-labelledby={titleId}
      onKeyDown={trapTab}
    >
      <PopoverFrame head={{ title: <span id={titleId}>단축키</span>, onClose }}>
        <dl>
          {SHORTCUT_ROWS.map(([keys, label]) => (
            <div key={keys}>
              <dt><Kbd>{keys}</Kbd></dt>
              <dd>{label}</dd>
            </div>
          ))}
        </dl>
      </PopoverFrame>
    </Popover>
  );
}
