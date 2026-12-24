import { keyCapsLabel, searchTitle } from "../../lib/hotkeys";
import { useActionKeys } from "../../stores/ui";
import { SearchIcon } from "../../ui/icons";

export function FindButton({ label, name = label, onClick }: { readonly label: string; readonly name?: string; readonly onClick: () => void }) {
  const keys = useActionKeys();
  const key = keys.search?.[0];
  return (
    <button type="button" className="shell-search" aria-haspopup="dialog" aria-label={name} title={searchTitle(keys)} onClick={onClick}>
      {key === undefined ? <span className="shell-search-key"><SearchIcon size={14} /></span> : <kbd className="shell-search-key">{keyCapsLabel(key)}</kbd>}
      <span className="shell-search-label">{label}</span>
    </button>
  );
}
