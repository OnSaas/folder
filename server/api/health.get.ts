import { normalizeRelease } from "../../shared/release";

export default defineEventHandler((event) => ({
  ok: true,
  ...normalizeRelease(useRuntimeConfig(event).public),
}));
