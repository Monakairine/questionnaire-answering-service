import { cp } from "node:fs/promises";

await cp("src/database/migrations", "dist/database/migrations", {
  recursive: true,
});
