// Server-generated, collision-safe identifiers: customer serial BZ-SP-000001 and receipt number BZ-RC-000001.
//
//  * Numbers come from one atomic "UPDATE ... SET value = value + 1 ... RETURNING value" statement, so two concurrent
//    callers can never receive the same number. UNIQUE constraints on the stored values are a second line of defence.
//  * A customer can never choose or overwrite a serial: it is minted here, from the counter, and nowhere else.
//  * Numbers are unique, not gapless. If two racing requests both mint a number and one loses the insert, that number is
//    simply never used. The receipt sequence therefore must not be described as gap-free.
import type { Env } from "../types";
import { HttpError } from "../types";

export type CounterName = "customer" | "receipt";
const COUNTERS: ReadonlySet<string> = new Set(["customer", "receipt"]);
type Db = Pick<Env, "DB">;

function format(prefix: string, n: number): string {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError("serial numbers start at 1");
  return prefix + String(n).padStart(6, "0");
}
export const formatCustomerSerial = (n: number): string => format("BZ-SP-", n);
export const formatReceiptNumber = (n: number): string => format("BZ-RC-", n);

export async function nextCounter(env: Db, name: CounterName): Promise<number> {
  if (!COUNTERS.has(name)) throw new Error("unknown_counter");
  const row = await env.DB.prepare("UPDATE spotlight_counters SET value = value + 1 WHERE name = ?1 RETURNING value").bind(name).first<{ value: number }>();
  if (!row) throw new Error("counter_missing");
  return Number(row.value);
}

const PROFILE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** One stable serial per profile owner. Idempotent and safe under concurrency: every racing caller gets the winner's value. */
export async function ensureCustomerSerial(env: Db, profileId: string, now: number = Math.floor(Date.now() / 1000)): Promise<string> {
  if (typeof profileId !== "string" || !PROFILE_ID.test(profileId)) throw new HttpError(400, "invalid_profile", "Invalid profile.");
  const read = () => env.DB.prepare("SELECT serial FROM spotlight_customers WHERE profile_id = ?1").bind(profileId).first<{ serial: string }>();
  const existing = await read();
  if (existing) return existing.serial;
  const serial = formatCustomerSerial(await nextCounter(env, "customer"));
  await env.DB.prepare("INSERT OR IGNORE INTO spotlight_customers (profile_id, serial, created_at) VALUES (?1, ?2, ?3)").bind(profileId, serial, now).run();
  const winner = await read();
  if (!winner) throw new Error("customer_serial_missing");
  return winner.serial;
}
