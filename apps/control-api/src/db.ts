import { createDb } from "@stepwise/db";
import { config } from "./lib/config";

export const db = createDb(config.databaseUrl);
