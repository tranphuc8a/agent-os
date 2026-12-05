/** A filesystem path in a wrapping, selectable box: long paths break inside the container instead of widening the page. */
export function PathText({ path, compact = false }: { path: string; compact?: boolean }) {
  return <code className={compact ? "projects-path projects-path--cell" : "projects-path"}>{path}</code>;
}
