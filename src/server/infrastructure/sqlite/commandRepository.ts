import type { Db } from "./database.js";

export type CommandStatus = "completed" | "failed";

/** Idempotency record for a side-effecting command (`ApiRequest.commandId`). */
export type CommandRecord = {
  commandId: string;
  operation: string;
  correlationId: string;
  status: CommandStatus;
  /** JSON-serializable outcome returned verbatim on replay. */
  result: unknown;
  createdAt: string;
};

type CommandRow = {
  command_id: string;
  operation: string;
  correlation_id: string;
  status: CommandStatus;
  result_json: string;
  created_at: string;
};

export function findCommand(db: Db, commandId: string): CommandRecord | undefined {
  const row = db.prepare("SELECT * FROM commands WHERE command_id = ?").get(commandId) as
    | CommandRow
    | undefined;
  if (row === undefined) return undefined;
  return {
    commandId: row.command_id,
    operation: row.operation,
    correlationId: row.correlation_id,
    status: row.status,
    result: JSON.parse(row.result_json) as unknown,
    createdAt: row.created_at,
  };
}

/** Inserts a record; a second save for the same commandId throws (PRIMARY KEY), it never overwrites. */
export function saveCommand(db: Db, record: CommandRecord): void {
  const resultJson = JSON.stringify(record.result);
  if (resultJson === undefined) throw new TypeError("command result must be JSON-serializable");
  db.prepare(
    `INSERT INTO commands (command_id, operation, correlation_id, status, result_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    record.commandId,
    record.operation,
    record.correlationId,
    record.status,
    resultJson,
    record.createdAt,
  );
}
