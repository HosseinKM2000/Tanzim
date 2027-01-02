import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const packagePath = join(root, "package.json");
const lockPath = join(root, "package-lock.json");
const releasePath = join(root, "public", "app-release.json");
const pkg = JSON.parse(readFileSync(packagePath, "utf8"));
const requested = process.argv[2];

function bump(current, kind) {
  const parts = String(current).split(".").map((part) => Number.parseInt(part, 10) || 0);
  while (parts.length < 3) parts.push(0);
  if (kind === "major") return `${parts[0] + 1}.0.0`;
  if (kind === "minor") return `${parts[0]}.${parts[1] + 1}.0`;
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

const next = !requested || requested === "patch" || requested === "minor" || requested === "major"
  ? bump(pkg.version, requested || "patch")
  : requested;
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(next)) {
  console.error("Usage: npm run release:web -- [patch|minor|major|x.y.z]");
  process.exit(1);
}

const currentParts = pkg.version.split(".").map(BigInt);
const nextParts = next.split(".").map(BigInt);
const firstChange = nextParts.findIndex((part, index) => part !== currentParts[index]);
if (firstChange < 0 || nextParts[firstChange] < currentParts[firstChange]) {
  console.error(`Release version must be newer than ${pkg.version}.`);
  process.exit(1);
}

const lock = JSON.parse(readFileSync(lockPath, "utf8"));
const release = JSON.parse(readFileSync(releasePath, "utf8"));
pkg.version = next;
lock.version = next;
lock.packages[""].version = next;
writeFileSync(packagePath, `${JSON.stringify(pkg, null, 2)}\n`);
writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);

release.version = next;
release.released_at = new Date().toISOString();
writeFileSync(releasePath, `${JSON.stringify(release, null, 2)}\n`);
console.log(`Web release version is now ${next}. Update the Persian changelog in public/app-release.json, then build. The build stamps dist/app-release.json with this version and VITE_BUILD_ID.`);
