import { cn } from "@/lib/utils";

/**
 * The Client Connect mark and wordmark. The mark is driven by /brand/logo.svg
 * (see branding/logo.svg), so rebranding is a file swap, not a code change.
 */
export function Logo({ className, wordmark = true, markClassName }: {
  className?: string;
  wordmark?: boolean;
  markClassName?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <span className={cn("brand-mark size-7 shrink-0", markClassName)} aria-hidden />
      {wordmark && <span className="font-label text-2xl font-bold tracking-tight">Client Connect</span>}
    </span>
  );
}
