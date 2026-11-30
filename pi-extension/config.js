import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_MODE = "off";
export const ACTIVE_LEVELS = ["mild", "full", "hoa"];
export const RUNTIME_MODES = ["off", ...ACTIVE_LEVELS];

export function normalizeMode(mode) {
  if (typeof mode !== "string") return null;
  const normalized = mode.trim().toLowerCase();
  if (normalized === "on") return "full";
  return RUNTIME_MODES.includes(normalized) ? normalized : null;
}

// Standalone command only, so prompts like "add a stop karen toggle" never trigger deactivation.
export function isDeactivationCommand(text) {
  const cleaned = String(text || "").trim().toLowerCase().replace(/[.!?\s]+$/, "");
  return cleaned === "stop karen";
}

export function getConfigDir() {
  if (process.env.XDG_CONFIG_HOME) {
    return path.join(process.env.XDG_CONFIG_HOME, "karen");
  }
  if (process.platform === "win32") {
    return path.join(
      process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
      "karen",
    );
  }
  return path.join(os.homedir(), ".config", "karen");
}

export function getConfigPath() {
  return path.join(getConfigDir(), "config.json");
}

function readConfigObject() {
  try {
    const raw = fs.readFileSync(getConfigPath(), "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function getDefaultMode() {
  const envMode = normalizeMode(process.env.KAREN_DEFAULT_MODE);
  if (envMode) return envMode;

  const configMode = normalizeMode(readConfigObject().defaultMode);
  if (configMode) return configMode;

  return DEFAULT_MODE;
}

function parseBoolEnv(value) {
  if (value === undefined) return null;
  const v = String(value).trim().toLowerCase();
  return v !== "" && v !== "0" && v !== "false" && v !== "no";
}

export function getHideStatus() {
  const envVal = parseBoolEnv(process.env.KAREN_HIDE_STATUS);
  if (envVal !== null) return envVal;
  return readConfigObject().hideStatus === true;
}

export function getQuietStartup() {
  const envVal = parseBoolEnv(process.env.KAREN_QUIET_STARTUP);
  if (envVal !== null) return envVal;
  return readConfigObject().quietStartup === true;
}

export function writeDefaultMode(mode) {
  const normalized = normalizeMode(mode);
  if (!normalized) return null;

  const configPath = getConfigPath();
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const config = readConfigObject();
  config.defaultMode = normalized;
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  return normalized;
}
