import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function checkVersion(root) {
  const packagePath = path.join(root, "package.json");
  const servicePath = path.join(root, "src", "service.js");
  const pkg = JSON.parse(fs.readFileSync(packagePath, "utf8"));
  const service = fs.readFileSync(servicePath, "utf8");
  const match = service.match(/export const SERVICE_BUILD = "model-pricing@([^"]+)"/);

  if (!match) {
    throw new Error("SERVICE_BUILD is missing or is not a static model-pricing@<version> string");
  }
  if (match[1] !== pkg.version) {
    throw new Error(`version mismatch: package.json=${pkg.version}, SERVICE_BUILD=${match[1]}`);
  }
  return { name: pkg.name, version: pkg.version, serviceBuild: `model-pricing@${match[1]}` };
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const result = checkVersion(root);
  console.log(`version-ok ${result.name}@${result.version} (${result.serviceBuild})`);
}
