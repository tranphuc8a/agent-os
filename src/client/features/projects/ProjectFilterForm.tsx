import { useEffect, useState, type FormEvent } from "react";
import { PROJECT_SEARCH_MAX_LENGTH, projectLifecycleSchema } from "../../../shared/contracts/index.js";
import { EMPTY_FILTERS, type ProjectFilters } from "./projectsApi.js";
import { LIFECYCLE_FILTER_OPTIONS } from "./projectModel.js";

export function isFiltering(filters: ProjectFilters): boolean {
  return filters.q.trim() !== "" || filters.lifecycle !== "all";
}

export function ProjectFilterForm({
  applied,
  onApply,
}: {
  applied: ProjectFilters;
  onApply: (filters: ProjectFilters) => void;
}) {
  const [draft, setDraft] = useState<ProjectFilters>(applied);

  useEffect(() => {
    setDraft(applied);
  }, [applied]);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    onApply({ q: draft.q.trim(), lifecycle: draft.lifecycle });
  }

  return (
    <form role="search" aria-label="Tìm và lọc project" className="projects-filter" onSubmit={submit}>
      <div className="projects-field">
        <label htmlFor="project-search">Tìm theo tên hoặc metadata</label>
        <input
          id="project-search"
          type="search"
          autoComplete="off"
          maxLength={PROJECT_SEARCH_MAX_LENGTH}
          value={draft.q}
          onChange={(event) => {
            setDraft({ ...draft, q: event.target.value });
          }}
        />
      </div>
      <div className="projects-field">
        <label htmlFor="project-lifecycle">Vòng đời</label>
        <select
          id="project-lifecycle"
          value={draft.lifecycle}
          onChange={(event) => {
            const parsed = projectLifecycleSchema.safeParse(event.target.value);
            setDraft({ ...draft, lifecycle: parsed.success ? parsed.data : "all" });
          }}
        >
          {LIFECYCLE_FILTER_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </div>
      <div className="btn-row">
        <button type="submit" className="btn">Tìm kiếm</button>
        <button
          type="button"
          className="btn btn--secondary"
          disabled={!isFiltering(applied) && !isFiltering(draft)}
          onClick={() => {
            setDraft(EMPTY_FILTERS);
            onApply(EMPTY_FILTERS);
          }}
        >
          Xóa bộ lọc
        </button>
      </div>
    </form>
  );
}
