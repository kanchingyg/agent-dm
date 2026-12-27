import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { beforeAll } from "vitest";

// Files share one Worker, so wakes a previous file left waiting would ring in this one.
beforeAll(() =>
  runInDurableObject(env.DIRECTORY.getByName("directory"), async (_, state) => {
    state.storage.sql.exec("DELETE FROM wake_batch");
    await state.storage.deleteAlarm();
  }),
);
