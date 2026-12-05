import type { HandoffField } from "../../../shared/contracts/index.js";

export type HandoffContent = {
  summary: string | undefined;
  artifactCount: number;
  decisions: readonly string[];
  openIssues: readonly string[];
  nextAction: string | undefined;
};

const blank = (value: string | undefined): boolean => value === undefined || value.trim() === "";

/**
 * Fields the sender did not provide (CE-005). Computed by the backend from the data it received: an absent field,
 * an empty or whitespace-only string and an empty list all count as "not provided". Nothing is inferred or filled in.
 */
export function missingHandoffFields(content: HandoffContent): HandoffField[] {
  const missing: HandoffField[] = [];
  if (blank(content.summary)) missing.push("summary");
  if (content.artifactCount === 0) missing.push("artifactRefs");
  if (content.decisions.length === 0) missing.push("decisions");
  if (content.openIssues.length === 0) missing.push("openIssues");
  if (blank(content.nextAction)) missing.push("nextAction");
  return missing;
}
