import { describe, expect, it } from "vitest";
import type { StopCoverage, StopEvidence } from "../../../src/server/infrastructure/process/index.js";
import { stopEvidenceRef, stopLifecycleOf } from "../../../src/server/infrastructure/runtime-adapters/stopEvidence.js";

function evidence(overrides: {
  coverage: StopCoverage;
  confirmedDead?: boolean;
  platform?: "posix" | "win32";
  scanSupported?: boolean;
  descendants?: { tracked: number; survivors: number; unreadable: number };
  failedSignal?: boolean;
}): StopEvidence {
  return {
    pid: 4242,
    platform: overrides.platform ?? "posix",
    reason: "user",
    requestedAt: "2026-12-06T10:00:00.000Z",
    completedAt: "2026-12-06T10:00:01.000Z",
    alreadyGone: false,
    signals: overrides.failedSignal === true ? [{ signal: "SIGTERM", sentAt: "2026-12-06T10:00:00.500Z", outcome: "failed" }] : [],
    verification: {
      method: "process_group_probe",
      coverage: overrides.coverage,
      scanSupported: overrides.scanSupported ?? true,
      treeAlive: overrides.confirmedDead === false,
      ...(overrides.descendants === undefined ? {} : { descendants: overrides.descendants }),
      checkedAt: "2026-12-06T10:00:01.000Z",
    },
    confirmedDead: overrides.confirmedDead ?? true,
  };
}

describe("stop evidence", () => {
  it("full coverage on a platform that can scan is verified and carries coverage and counts", () => {
    const stop = evidence({ coverage: "process_group_and_descendants", descendants: { tracked: 2, survivors: 0, unreadable: 1 } });
    expect(stopEvidenceRef(stop)).toEqual({
      source: "runtime.claude-code.stop",
      occurredAt: stop.completedAt,
      status: "verified",
      detail: "coverage=process_group_and_descendants;tracked=2;survivors=0;unreadable=1",
    });
    expect(stopLifecycleOf(stop, stopEvidenceRef(stop))).toBe("stopped");
  });

  it("a Linux stop whose scan was partial or impossible is NOT verified even though the group is dead", () => {
    for (const coverage of ["process_group_and_process_table", "process_group"] as const) {
      const stop = evidence({ coverage, scanSupported: true });
      const ref = stopEvidenceRef(stop);
      expect(ref.status, coverage).toBe("unknown");
      expect(ref.source, coverage).not.toBe("runtime.claude-code.stop");
      expect(stopLifecycleOf(stop, ref), coverage).toBe("unknown");
    }
  });

  it("where the platform cannot scan, the best scope is verified for that scope and the scope is named in the source", () => {
    const mac = evidence({ coverage: "process_group", scanSupported: false });
    expect(stopEvidenceRef(mac)).toMatchObject({ source: "runtime.claude-code.stop.process_group", status: "verified", detail: "coverage=process_group" });
    const win = evidence({ coverage: "pid", platform: "win32", scanSupported: false });
    expect(stopEvidenceRef(win)).toMatchObject({ source: "runtime.claude-code.stop.pid", status: "verified" });
    expect(stopLifecycleOf(win, stopEvidenceRef(win))).toBe("stopped");
  });

  it("never verified while something survives, whatever the coverage", () => {
    for (const coverage of ["pid", "process_group", "process_group_and_process_table", "process_group_and_descendants"] as const) {
      const stop = evidence({ coverage, confirmedDead: false, descendants: { tracked: 1, survivors: 1, unreadable: 0 } });
      const ref = stopEvidenceRef(stop);
      expect(ref.status, coverage).toBe("unknown");
      expect(stopLifecycleOf(stop, ref), coverage).toBe("unknown");
    }
    const failed = evidence({ coverage: "process_group_and_descendants", confirmedDead: false, failedSignal: true });
    expect(stopLifecycleOf(failed, stopEvidenceRef(failed))).toBe("failed");
  });

  it("the detail holds only labels and counts", () => {
    const ref = stopEvidenceRef(evidence({ coverage: "process_group_and_descendants", descendants: { tracked: 3, survivors: 0, unreadable: 0 } }));
    expect(ref.detail).toMatch(/^[a-z_]+=[a-z_]+(;[a-z]+=\d+)*$/);
  });
});
