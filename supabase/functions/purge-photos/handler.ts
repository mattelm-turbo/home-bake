// Deletes report photos that are past their keep time. Called once a day by the database
// (run_photo_purge); the database decides what is due, so the caller can't choose anything.
export interface Db {
  due(key: string): Promise<string[] | null>; // null: wrong key
  remove(paths: string[]): Promise<void>;
  done(): Promise<number>;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const createHandler = (db: Db) => async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return json(405, { error: "method not allowed" });
  const key = req.headers.get("x-job-key");
  if (!key) return json(403, { error: "not allowed" });
  try {
    const paths = await db.due(key);
    if (!paths) return json(403, { error: "not allowed" });
    for (let i = 0; i < paths.length; i += 100) await db.remove(paths.slice(i, i + 100));
    return json(200, { removed: paths.length, reports_cleared: await db.done() });
  } catch (e) {
    console.error("purge-photos failed; the next run tries again:", e);
    return json(500, { error: "clean-up failed" });
  }
};
