#!/usr/bin/env node
/** Stable CLI entrypoint; the implementation lives in the sibling TypeScript module. */
import { main } from "./verify-distribution.ts";

process.exitCode = await main(process.argv.slice(2));
