import { Pool } from "pg";

let pool = null;
let user = null;

export function configureCustomerCancellationMocks({ connectionString, currentUser }) {
  if (pool) throw new Error("Customer cancellation test pool is already configured.");
  pool = new Pool({ connectionString, max: 6 });
  user = currentUser;
}

export function getCustomerCancellationPool() {
  if (!pool) throw new Error("Customer cancellation test pool has not been configured.");
  return pool;
}

export function getCustomerCancellationUser() {
  return user;
}

export async function closeCustomerCancellationMocks() {
  if (pool) await pool.end();
  pool = null;
  user = null;
}
