#!/usr/bin/env node
import { main } from "./dev.ts";

process.exitCode = await main(process.argv.slice(2));
