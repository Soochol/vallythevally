import { type ReactNode, useState } from "react";
import { ChevronIcon } from "../../ui/icons";

export function PhoneJournalFold({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="phone-jrn-fold">
      <button type="button" className="phone-jrn-fold-btn" aria-expanded={open} onClick={() => setOpen((prev) => !prev)}>
        <span>{label}</span>
        <ChevronIcon size={16} />
      </button>
      {open && children}
    </section>
  );
}
