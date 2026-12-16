import { readAutocleanSettings } from "~~/server/autoclean/run";

export default defineEventHandler(() => readAutocleanSettings());
