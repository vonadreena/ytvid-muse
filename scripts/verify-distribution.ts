import { readdir, readFile, lstat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

// Generated or local-only directories are never part of the reviewed file set.
const GENERATED = new Set(["node_modules", ".pnpm-store", ".test-home", ".runtime-home", ".wrangler", ".git", ".DS_Store"]);
const PRIVATE_FILE = /(^|\/)(\.env(\..*)?|secrets\.env|\.dev\.vars|.*\.pem|.*\.key|id_rsa|\.DS_Store)$/;
const SECRET_PATTERN = /(?:gh[pousr]_[A-Za-z0-9]{20,}|[0-9]{8,10}:AA[A-Za-z0-9_-]{30,}|AIza[0-9A-Za-z_-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;

/** Verify the candidate directory contains exactly the reviewed public file set. */
export async function verifyDistribution(root: string): Promise<{ ok: boolean; checkedFiles: number; errors: string[] }> {
    const allowlist = JSON.parse(await readFile(join(root, "docs/public-file-allowlist.json"), "utf8")) as { files: string[]; excludedPaths: string[] };
    const allowed = new Set(allowlist.files);
    const excluded = new Set(allowlist.excludedPaths);
    const errors: string[] = [];
    const isAllowed = (path: string) => allowed.has(path) || [...allowed].some((entry) => entry.endsWith("/**") && path.startsWith(entry.slice(0, -2)));

    async function walk(directory: string): Promise<void> {
        for (const entry of await readdir(directory, { withFileTypes: true })) {
            const absolute = join(directory, entry.name);
            const path = relative(root, absolute).split(sep).join("/");
            if (GENERATED.has(entry.name)) continue;
            if (excluded.has(entry.name) || excluded.has(path)) {
                errors.push(`Excluded path present: ${path}`);
                continue;
            }
            if (entry.isDirectory()) {
                await walk(absolute);
                continue;
            }
            if (!entry.isFile()) {
                errors.push(`Unsupported filesystem entry: ${path}`);
                continue;
            }
            if (!isAllowed(path)) {
                errors.push(`File is not allowlisted: ${path}`);
                continue;
            }
            if (PRIVATE_FILE.test(path)) {
                errors.push(`Private file type must not be published: ${path}`);
                continue;
            }
            const text = await readFile(absolute, "utf8");
            const match = text.match(SECRET_PATTERN);
            if (match) errors.push(`Credential-like value in ${path}: ${match[0].slice(0, 12)}…`);
        }
    }

    await walk(root);
    for (const path of allowed) {
        if (path.endsWith("/**")) continue;
        try {
            if (!(await lstat(join(root, path))).isFile()) errors.push(`Allowlisted path is not a file: ${path}`);
        } catch {
            errors.push(`Allowlisted file is missing: ${path}`);
        }
    }
    return { ok: errors.length === 0, checkedFiles: allowed.size, errors };
}

/** CLI: verify this candidate and report the exact failures. */
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
    const root = argv.includes("--root") ? argv[argv.indexOf("--root") + 1] : fileURLToPath(new URL("..", import.meta.url));
    const result = await verifyDistribution(root);
    console.log(JSON.stringify(result));
    return result.ok ? 0 : 1;
}
