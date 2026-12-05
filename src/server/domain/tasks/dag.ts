export type Edge = { predecessorTaskId: string; successorTaskId: string };

/**
 * Cycle that adding `predecessor -> successor` to `edges` would create, as the ordered task IDs
 * `successor, ..., predecessor` (the new edge closes the loop back to `successor`); undefined when
 * the graph stays acyclic. `edges` is the COMPLETE dependency graph of the project. The shortest
 * cycle is reported, deterministically (neighbours are visited in sorted order).
 */
export function findCycleThroughNewEdge(
  edges: readonly Edge[],
  predecessorTaskId: string,
  successorTaskId: string,
): string[] | undefined {
  const next = new Map<string, string[]>();
  for (const edge of edges) {
    const list = next.get(edge.predecessorTaskId) ?? [];
    list.push(edge.successorTaskId);
    next.set(edge.predecessorTaskId, list);
  }
  for (const list of next.values()) list.sort();

  const parent = new Map<string, string | null>([[successorTaskId, null]]);
  const queue: string[] = [successorTaskId];
  for (let head = 0; head < queue.length; head += 1) {
    const node = queue[head] as string;
    if (node === predecessorTaskId) {
      const path: string[] = [];
      for (let cursor: string | null | undefined = node; cursor !== null && cursor !== undefined; ) {
        path.push(cursor);
        cursor = parent.get(cursor);
      }
      return path.reverse();
    }
    for (const neighbour of next.get(node) ?? []) {
      if (!parent.has(neighbour)) {
        parent.set(neighbour, node);
        queue.push(neighbour);
      }
    }
  }
  return undefined;
}

/** True when the whole graph has a cycle (used by tests/invariant checks, not by the write path). */
export function hasCycle(edges: readonly Edge[]): boolean {
  const next = new Map<string, string[]>();
  const nodes = new Set<string>();
  for (const edge of edges) {
    nodes.add(edge.predecessorTaskId);
    nodes.add(edge.successorTaskId);
    next.set(edge.predecessorTaskId, [...(next.get(edge.predecessorTaskId) ?? []), edge.successorTaskId]);
  }
  const state = new Map<string, 1 | 2>();
  const visit = (node: string): boolean => {
    const seen = state.get(node);
    if (seen === 1) return true;
    if (seen === 2) return false;
    state.set(node, 1);
    for (const neighbour of next.get(node) ?? []) if (visit(neighbour)) return true;
    state.set(node, 2);
    return false;
  };
  for (const node of nodes) if (visit(node)) return true;
  return false;
}
