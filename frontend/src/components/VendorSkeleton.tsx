/** Shimmering placeholder cards while a vendor page loads for the first time. */
export default function VendorSkeleton({ rows = 4, tiles = false }: { rows?: number; tiles?: boolean }) {
  return (
    <div className={tiles ? "grid grid-cols-2 gap-2" : "flex flex-col gap-2"} aria-label="Loading" role="status">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="vp-shimmer rounded-[14px] border border-[#1F2636] px-4 py-3" style={{ animationDelay: `${i * 0.08}s` }}>
          <div className="h-3 w-2/5 rounded bg-[#1F2636]" />
          <div className="mt-2.5 h-2.5 w-3/5 rounded bg-[#1A2030]" />
        </div>
      ))}
    </div>
  );
}
