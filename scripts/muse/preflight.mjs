#!/usr/bin/env node
/**
 * Stable CLI entrypoint. The implementation lives in the sibling TypeScript
 * module; Node runs it directly with type stripping, and importing it here is
 * side-effect free so tests can call the same functions.
 */
import { main } from "./preflight.ts";

process.exitCode = await main(process.argv.slice(2));
