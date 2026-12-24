/**
 * Safety rules every request must pass before it reaches Meta: new things start paused, nothing gets switched on,
 * live budgets and targeting don't change, nothing gets deleted. They live in the client, not in tool descriptions,
 * so a model can't talk its way past them. Edits work from a list of what IS allowed, so a new Meta field is blocked by default.
 */
export class GuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GuardError";
  }
}

const CREATE_EDGES = ["campaigns", "adsets", "ads", "adcreatives", "adimages", "advideos"];
const STATUS_FIELDS = ["status", "status_option", "configured_status", "effective_status"];
const EDITABLE_FIELDS = ["status", "name", "creative"];
const COPY_FIELDS = ["deep_copy", "status_option", "rename_options", "adset_id", "campaign_id"];
/** Fields that change what the request does rather than what the object says. */
const CONTROL_FIELDS = ["method", "batch", "access_token", "ids", "include_headers", "relative_url"];
const ACCOUNT = /^act_[A-Za-z0-9]+$/;
const OBJECT = /^(?!act_)[A-Za-z0-9_]+$/;

export interface WriteRequest {
  path: string; // e.g. "act_123/campaigns" or "120211..." (an existing object)
  params: Record<string, unknown>;
}

/** Splits a path and rejects anything but plain IDs and edge names, so an "ID" can't smuggle in a query string. */
export function parsePath(path: string): string[] {
  const segments = path.replace(/^\//, "").split("/");
  if (segments.length > 2 || segments.some((s) => !/^[A-Za-z0-9_]+$/.test(s))) {
    throw new GuardError(`"${path}" isn't a plain Meta object ID.`);
  }
  return segments;
}

export function checkAccount(id: string, allowedAccounts: string[]): void {
  if (allowedAccounts.length > 0 && !allowedAccounts.includes(id)) throw new GuardError(`${id} is not in POUNCE_ALLOWED_ACCOUNTS.`);
}

export function checkWrite(req: WriteRequest, allowedAccounts: string[]): void {
  const [id, edge] = parsePath(req.path);
  const { params } = req;
  const given = Object.keys(params).filter((k) => params[k] !== undefined);

  const control = given.filter((k) => CONTROL_FIELDS.includes(k.toLowerCase()));
  if (control.length > 0) throw new GuardError(`The field ${control.join(", ")} is not allowed.`);

  for (const field of STATUS_FIELDS) {
    if (params[field] !== undefined && params[field] !== "PAUSED") {
      throw new GuardError(
        `${field} "${String(params[field])}" is blocked. Pounce only creates or sets things to PAUSED; turn ads on yourself in Ads Manager.`,
      );
    }
  }

  if (ACCOUNT.test(id)) {
    checkAccount(id, allowedAccounts);
    if (!edge || !CREATE_EDGES.includes(edge)) throw new GuardError(`Writes to "${req.path}" are not allowed.`);
    if (["campaigns", "adsets", "ads"].includes(edge) && params.status !== "PAUSED") {
      throw new GuardError(`New ${edge} must be created with status PAUSED.`);
    }
    return;
  }
  if (!OBJECT.test(id)) throw new GuardError(`Writes to "${req.path}" are not allowed.`);

  if (edge === "copies") {
    if (params.status_option !== "PAUSED") throw new GuardError("Copies must use status_option PAUSED.");
    const extra = given.filter((k) => !COPY_FIELDS.includes(k));
    if (extra.length > 0) throw new GuardError(`Copies can't set ${extra.join(", ")}.`);
    return;
  }
  if (edge) throw new GuardError(`Writes to "${req.path}" are not allowed.`);

  const extra = given.filter((k) => !EDITABLE_FIELDS.includes(k));
  if (extra.length > 0) throw new GuardError(`Changing ${extra.join(", ")} on an existing object is blocked. Do that in Ads Manager.`);
}
