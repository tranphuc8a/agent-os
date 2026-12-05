import { foldForSearch } from "../../domain/projects/search.js";

/** Folded text stored next to a task for substring search over title and description. */
export function searchTextOf(title: string, description: string | undefined): string {
  return foldForSearch(description === undefined ? title : `${title}\n${description}`);
}
