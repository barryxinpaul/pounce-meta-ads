/**
 * Safety rules every write must pass before it reaches Meta. These mirror Lena's promise:
 * new things start paused, nothing gets switched on, budgets never go up, nothing gets deleted.
 * The rules live in the client, not in tool descriptions, so a model can't talk its way past them.
 */

export class GuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GuardError";
  }
}

const CREATE_EDGES = ["campaigns", "adsets", "ads", "adcreatives", "adimages", "advideos", "customaudiences", "copies"];
const BUDGET_FIELDS = ["daily_budget", "lifetime_budget", "spend_cap", "bid_amount"];

export interface WriteRequest {
  path: string; // e.g. "act_123/campaigns" or "120211..." (an existing object)
  params: Record<string, unknown>;
}

export function checkWrite(req: WriteRequest, allowedAccounts: string[]): void {
  const segments = req.path.replace(/^\//, "").split("/");
  const isCreate = segments.length === 2 && CREATE_EDGES.includes(segments[1]);
  const isUpdate = segments.length === 1;

  if (!isCreate && !isUpdate) {
    throw new GuardError(`Writes to "${req.path}" are not allowed.`);
  }

  if (segments[0].startsWith("act_") && allowedAccounts.length > 0 && !allowedAccounts.includes(segments[0])) {
    throw new GuardError(`${segments[0]} is not in POUNCE_ALLOWED_ACCOUNTS.`);
  }

  const status = req.params.status ?? req.params.status_option;
  if (status !== undefined && status !== "PAUSED") {
    throw new GuardError(
      `Status "${String(status)}" is blocked. Pounce only creates or sets things to PAUSED; turn ads on yourself in Ads Manager.`,
    );
  }

  if (isCreate && ["campaigns", "adsets", "ads"].includes(segments[1]) && status !== "PAUSED") {
    throw new GuardError(`New ${segments[1]} must be created with status PAUSED.`);
  }
  if (isCreate && segments[1] === "copies" && req.params.status_option !== "PAUSED") {
    throw new GuardError("Copies must use status_option PAUSED.");
  }

  if (isUpdate) {
    const touched = BUDGET_FIELDS.filter((f) => f in req.params);
    if (touched.length > 0) {
      throw new GuardError(`Changing ${touched.join(", ")} on a live object is blocked. Edit budgets in Ads Manager.`);
    }
    if ("effective_status" in req.params || "configured_status" in req.params) {
      throw new GuardError("Only the status field may change an object's delivery, and only to PAUSED.");
    }
  }
}
