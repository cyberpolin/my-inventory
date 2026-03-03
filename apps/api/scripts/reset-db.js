const fs = require("node:fs/promises");
const path = require("node:path");

const dbPath = path.join(__dirname, "..", "data", "db.json");

const emptyDb = {
  users: [],
  sessions: [],
  oauthStates: [],
  pendingPayments: [],
  logs: [],
};

async function main() {
  await fs.mkdir(path.dirname(dbPath), { recursive: true });
  await fs.writeFile(dbPath, `${JSON.stringify(emptyDb, null, 2)}\n`);
  process.stdout.write(`Reset ${dbPath}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
