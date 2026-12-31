export function SectionHead({ name, headline }: { readonly name: string; readonly headline: string | null }) {
  return (
    <header className="stock-head">
      {headline !== null && <p className="stock-note">{name}</p>}
      <h2 className="page-section-title">{headline ?? name}</h2>
    </header>
  );
}
