export function MarketSkeleton({ label }: { label: string }) {
  return (
    <div className="market-grid" role="status" aria-label={label}>
      {[1, 2, 3, 4, 5, 6].map((item) => (
        <div className="surface market-skeleton" key={item} aria-hidden="true">
          <div />
          <div />
          <div />
          <div />
        </div>
      ))}
    </div>
  );
}
