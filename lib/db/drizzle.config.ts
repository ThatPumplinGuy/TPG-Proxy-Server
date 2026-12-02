import { defineConfig } from "drizzle-kit";
import path from "path";

const connectionString =
  process.env.NETLIFY_DB_URL || process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error(
    "NETLIFY_DB_URL or DATABASE_URL must be set. Ensure the database is provisioned.",
  );
}

export default defineConfig({
  schema: path.join(__dirname, "./src/schema/index.ts"),
  dialect: "postgresql",
  dbCredentials: {
    url: connectionString,
  },
});
