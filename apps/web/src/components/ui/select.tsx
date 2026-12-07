import { ChevronDown } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from './cn';

export function Select({
  className,
  children,
  ...props
}: ComponentProps<'select'>) {
  return (
    <span className="relative inline-flex min-w-0">
      <select
        className={cn(
          'min-h-10 w-full appearance-none rounded-lg border border-line bg-panel py-2 pl-3 pr-8 text-sm font-medium text-foreground',
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-muted"
      />
    </span>
  );
}
