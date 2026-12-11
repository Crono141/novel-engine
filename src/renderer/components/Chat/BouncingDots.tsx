/** Three bouncing dots, staggered for a gentle wave: the chat's "working on it" sign. */
export function BouncingDots(): React.ReactElement {
  return (
    <span className="flex items-center gap-0.5" aria-hidden="true">
      <span
        className="inline-block h-1.5 w-1.5 rounded-full bg-blue-500 animate-bounce"
        style={{ animationDelay: '0ms', animationDuration: '900ms' }}
      />
      <span
        className="inline-block h-1.5 w-1.5 rounded-full bg-blue-400 animate-bounce"
        style={{ animationDelay: '150ms', animationDuration: '900ms' }}
      />
      <span
        className="inline-block h-1.5 w-1.5 rounded-full bg-blue-300 animate-bounce"
        style={{ animationDelay: '300ms', animationDuration: '900ms' }}
      />
    </span>
  );
}
